import { bookingIdempotency, findBookingReplay } from '../helper/bookingIdempotency.helper';
import { IDEMPOTENCY_TTL } from '../utils/constants';
import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma, BookingStatus } from '@prisma/client';
import { prisma } from '../config/database';
import { generateBookingNumber, generateVisitSchedule } from '../helper/booking.helper';
import { renderTemplate } from '../helper/template.helper';
import { success, paginated } from '../helper/response.helper';
import {
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  BusinessError,
  ConflictError,
  assertBookingTransition,
} from '../utils/stateMachine';
import { notificationQueue } from '../../worker/notification.worker';
import { pickParam } from '../helper/request.helper';
import { computeVisitLiveTracking } from '../helper/liveTracking.helper';
import { bookingAccessWhere, doctorRequestWhere, assertBookingAccess, bookingVisitAccessWhere } from '../helper/bookingAccess.helper';
import { rescheduleBooking, canRescheduleBooking, cancelPlannedVisits } from '../helper/reschedule.helper';

import { assertEligibleDoctor, findEligibleDoctor } from '../helper/doctorEligibility.helper';
import { actOnDoctorBooking } from '../helper/doctorBooking.helper';
import { dispatchEmergencySos } from '../helper/emergencySos.helper';

const FutureStartSchema = z.string().datetime({ offset: true }).refine(value => new Date(value).getTime() > Date.now(), 'Choose a future date and time');

const CreateBookingSchema = z.object({
  patientId: z.string().uuid(),
  serviceTypeId: z.string().uuid(),
  packageId: z.string().uuid(),
  addressId: z.string().uuid(),
  cityId: z.string().uuid(),
  requestedStartAt: z.string().datetime(),
  preferredStaffGender: z.enum(['MALE', 'FEMALE', 'OTHER']).optional(),
  preferredDoctorUserId: z.string().uuid().optional(),
  urgencyLevel: z.enum(['NORMAL', 'URGENT', 'EMERGENCY']).default('NORMAL'),
  specialInstructions: z.string().optional(),
  whatsappNumber: z.string().optional(),
  source: z.enum(['WEB', 'MOBILE', 'ADMIN']).default('WEB'),
});

const BookingListQuerySchema = z.object({
  status: z.enum(['PENDING', 'CONFIRMED', 'ASSIGNED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'RESCHEDULED', 'PENDING_DOCTOR', 'TIME_PROPOSED']).optional(),
  cityId: z.string().uuid().optional(),
  serviceTypeId: z.string().uuid().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  doctorRequestsOnly: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
});

const AssignStaffSchema = z.object({
  visitId: z.string().uuid(),
  staffUserId: z.string().uuid(),
});

export const bookingController = {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      if (!['CUSTOMER', 'ADMIN'].includes(req.user.role)) throw new ForbiddenError('FORBIDDEN');
      const data = CreateBookingSchema.parse(req.body);
      const customerId = req.user.sub;
      const idempotency = bookingIdempotency(res.locals['bookingIdempotencyScope'], data);
      if (idempotency) {
        const replay = await findBookingReplay(idempotency);
        if (replay) { success(res, replay); return; }
      }

      const booking = await prisma.$transaction(async (tx) => {
        if (idempotency) {
          await tx.bookingCreationRequest.deleteMany({
            where: { id: idempotency.scope, expiresAt: { lte: new Date() } },
          });
        }
        // Serializable isolation guarantees the COUNT() → INSERT pair below is race-free.
        // Concurrent creators on the same city will retry or fail with a serialization error.
        const patient = await tx.patient.findUnique({ where: { id: data.patientId } });
        if (!patient || patient.customerUserId !== customerId) {
          throw new ForbiddenError('PATIENT_NOT_OWNED', 'Patient does not belong to this customer');
        }

        const address = await tx.address.findUnique({ where: { id: data.addressId } });
        if (!address || address.customerUserId !== customerId) {
          throw new ForbiddenError('ADDRESS_NOT_OWNED', 'Address does not belong to this customer');
        }

        if (address.cityId !== data.cityId) throw new BusinessError('ADDRESS_CITY_MISMATCH');

        const pkg = await tx.package.findUniqueOrThrow({ where: { id: data.packageId } });
        if (!pkg.isActive) throw new BusinessError('PACKAGE_INACTIVE', 'This package is no longer available');
        if (pkg.serviceTypeId !== data.serviceTypeId) {
          throw new BusinessError('PACKAGE_SERVICE_MISMATCH', 'Package does not match the selected service');
        }

        const city = await tx.city.findUnique({ where: { id: data.cityId } });
        if (!city) throw new NotFoundError('CITY_NOT_FOUND');

        const sequenceResult = await tx.$queryRaw<[{ count: bigint }]>`
          SELECT COUNT(*) as count FROM bookings WHERE "cityId" = ${data.cityId}
        `;
        const seq = Number(sequenceResult[0]?.count ?? 0) + 1;
        const bookingNumber = generateBookingNumber(city.slug, seq);

        // Determine status: if a specific doctor is requested, await their acceptance
        const serviceType = await tx.serviceType.findUnique({ where: { id: data.serviceTypeId }, select: { code: true } });
        const isDoctorService = serviceType?.code === 'VISITING_DOCTOR' && Boolean(data.preferredDoctorUserId);

        if (data.preferredDoctorUserId && !isDoctorService) throw new BusinessError('DOCTOR_SERVICE_REQUIRED');
        if (isDoctorService && new Date(data.requestedStartAt).getTime() <= Date.now()) throw new BusinessError('START_DATE_NOT_FUTURE');
        const selectedDoctor = isDoctorService ? await assertEligibleDoctor(tx, data.preferredDoctorUserId!, data.cityId, true) : null;

        const newBooking = await tx.booking.create({
          data: {
            bookingNumber,
            customerUserId: customerId,
            patientId: data.patientId,
            serviceTypeId: data.serviceTypeId,
            packageId: data.packageId,
            addressId: data.addressId,
            cityId: data.cityId,
            preferredStaffGender: data.preferredStaffGender,
            preferredDoctorUserId: isDoctorService ? data.preferredDoctorUserId : undefined,
            urgencyLevel: data.urgencyLevel,
            requestedStartAt: new Date(data.requestedStartAt),
            specialInstructions: data.specialInstructions,
            totalPrice: pkg.priceAmount,
            currency: pkg.currency,
            source: data.source,
            status: isDoctorService ? 'PENDING_DOCTOR' : 'PENDING',
            createdByUserId: customerId,
          },
        });

        const visits = generateVisitSchedule(newBooking.id, pkg, new Date(data.requestedStartAt));
        await tx.bookingVisit.createMany({ data: visits });

        const recipient = data.whatsappNumber ?? address.contactPhone;
        const templateData = {
          bookingNumber: newBooking.bookingNumber,
          serviceName: pkg.name,
        };
        const rendered = renderTemplate('BOOKING_RECEIVED', templateData);

        const notifLog = await tx.notificationLog.create({
          data: {
            userId: customerId,
            bookingId: newBooking.id,
            templateCode: 'BOOKING_RECEIVED',
            recipient,
            renderedContent: rendered,
            templateData,
            status: 'PENDING',
          },
        });

        let doctorNotifLogId: string | undefined;
        if (selectedDoctor) {
          const templateData = { bookingNumber: newBooking.bookingNumber };
          const doctorLog = await tx.notificationLog.create({ data: {
            userId: selectedDoctor.userId, bookingId: newBooking.id, templateCode: 'DOCTOR_BOOKING_REQUESTED',
            recipient: selectedDoctor.user.phone, renderedContent: renderTemplate('DOCTOR_BOOKING_REQUESTED', templateData), templateData, status: 'PENDING',
          } });
          doctorNotifLogId = doctorLog.id;
        }
        if (idempotency) {
          await tx.bookingCreationRequest.create({ data: {
            id: idempotency.scope, requestHash: idempotency.requestHash, bookingId: newBooking.id,
            expiresAt: new Date(Date.now() + IDEMPOTENCY_TTL * 1000),
          } });
        }
        return { booking: newBooking, notifLogId: notifLog.id, doctorNotifLogId };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 8000 }).catch(async (err: unknown) => {
        if (idempotency && err instanceof Prisma.PrismaClientKnownRequestError && ['P2002', 'P2034'].includes(err.code)) {
          // A competing transaction may have won. Its durable record is now the
          // source of truth; the losing transaction rolled back all side effects.
          const replay = await findBookingReplay(idempotency);
          if (replay) return { booking: replay, notifLogId: undefined, doctorNotifLogId: undefined };
          res.setHeader('Retry-After', '1');
          throw new ConflictError('BOOKING_RETRY', 'A concurrent booking changed. Retry with the same idempotency key.');
        }
        throw err;
      });

      if (booking.notifLogId) await notificationQueue
        .add('send', { notificationLogId: booking.notifLogId })
        .catch(() => null);

      if (booking.doctorNotifLogId) await notificationQueue.add('send', { notificationLogId: booking.doctorNotifLogId }).catch(() => null);
      success(res, booking.booking, booking.notifLogId ? 201 : 200);
    } catch (err) { next(err); }
  },

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const { status, cityId, serviceTypeId, fromDate, toDate, doctorRequestsOnly, page, limit } =
        BookingListQuerySchema.parse(req.query);

      const eligibleDoctor = req.user.role === 'STAFF' ? await findEligibleDoctor(prisma, req.user.sub) : null;
      const doctorEligible = Boolean(eligibleDoctor);
      if (doctorRequestsOnly && (!doctorEligible || req.user.role !== 'STAFF')) throw new ForbiddenError('DOCTOR_NOT_ELIGIBLE');
      const where: Prisma.BookingWhereInput = {
        AND: [bookingAccessWhere(req.user, doctorEligible, eligibleDoctor?.cityId ?? undefined), ...(doctorRequestsOnly && req.user.role === 'STAFF' ? [doctorRequestWhere(req.user.sub, eligibleDoctor?.cityId ?? undefined)] : [])],
        ...(status && !doctorRequestsOnly && { status }),
        ...(cityId && { cityId }),
        ...(serviceTypeId && { serviceTypeId }),
        ...(fromDate && { requestedStartAt: { gte: new Date(fromDate) } }),
        ...(toDate && { requestedStartAt: { lte: new Date(toDate) } }),
      };

      const [bookings, total] = await prisma.$transaction([
        prisma.booking.findMany({
          where,
          include: {
            patient: { select: { fullName: true, primaryCondition: true } },
            serviceType: { select: { code: true, name: true } },
            package: { select: { name: true, packageType: true } },
            city: { select: { name: true } },
          },
          orderBy: { createdAt: 'desc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.booking.count({ where }),
      ]);

      paginated(res, bookings, { total, page, limit, hasNext: page * limit < total });
    } catch (err) { next(err); }
  },

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      await assertBookingAccess(req.user, pickParam(req, 'id'));

      const doctor = req.user.role === 'STAFF' ? await findEligibleDoctor(prisma, req.user.sub) : null;
      const booking = await prisma.booking.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          _count: { select: { reports: true } },
          patient: true,
          serviceType: true,
          package: true,
          address: true,
          city: true,
          visits: {
            where: bookingVisitAccessWhere(req.user, Boolean(doctor), doctor?.cityId ?? undefined),
            orderBy: { sequenceNo: 'asc' },
            include: {
              _count: { select: { reports: true, reviews: true } },
              assignedStaff: {
                include: { user: { select: { fullName: true, phone: true } } },
              },
            },
          },
          reviews: { select: { id: true, rating: true, reviewText: true, createdAt: true } },
          payments: { select: { id: true, paymentMethod: true, amount: true, currency: true, status: true, paidAt: true }, take: 1 },
        },
      });

      if (!booking) throw new NotFoundError('BOOKING_NOT_FOUND');

      if (req.user.role === 'CUSTOMER' && booking.customerUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      const visitsWithTracking = await Promise.all(
        booking.visits.map(async (v) => ({
          ...v,
          liveTracking: await computeVisitLiveTracking(v, booking.address),
        })),
      );
      const activeLiveTracking =
        visitsWithTracking.find((v) => v.status === 'EN_ROUTE')?.liveTracking ??
        visitsWithTracking.find((v) => v.status === 'CHECKED_IN')?.liveTracking ??
        null;

      success(res, {
        ...booking,
        visits: visitsWithTracking,
        activeLiveTracking,
        canReschedule: req.user.role !== 'STAFF' && canRescheduleBooking(booking),
      });
    } catch (err) { next(err); }
  },

  async confirm(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const adminId = req.user.sub;

      const { updated, notifLogId } = await prisma.$transaction(async (tx) => {
        const booking = await tx.booking.findUnique({
          where: { id: pickParam(req, 'id') },
          include: { address: { select: { contactPhone: true } }, customer: { select: { phone: true } } },
        });
        if (!booking) throw new NotFoundError('BOOKING_NOT_FOUND');

        assertBookingTransition(booking.status, 'CONFIRMED');

        // NotificationLog.recipient is VarChar(20) — must be a phone number,
        // never a UUID. Prefer the address contact, fall back to the customer.
        const recipient = booking.address.contactPhone ?? booking.customer.phone;

        const updated = await tx.booking.update({
          where: { id: booking.id, status: booking.status },
          data: { status: 'CONFIRMED', confirmedAt: new Date(), confirmedByUserId: adminId },
        });

        const templateData = {
          bookingNumber: booking.bookingNumber,
          scheduledDate: booking.requestedStartAt.toISOString(),
        };
        const notifLog = await tx.notificationLog.create({
          data: {
            userId: booking.customerUserId,
            bookingId: booking.id,
            templateCode: 'BOOKING_CONFIRMED',
            recipient,
            renderedContent: renderTemplate('BOOKING_CONFIRMED', templateData),
            templateData,
            status: 'PENDING',
          },
        });

        // Create cash payment record (no existing payment = first time confirming)
        const existingPayment = await tx.payment.findFirst({ where: { bookingId: booking.id } });
        if (!existingPayment) {
          await tx.payment.create({
            data: {
              bookingId: booking.id,
              paymentMethod: 'CASH',
              amount: booking.totalPrice,
              currency: booking.currency,
              status: 'PENDING',
            },
          });
        }

        return { updated, notifLogId: notifLog.id };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      await notificationQueue.add('send', { notificationLogId: notifLogId }).catch(() => null);

      success(res, updated);
    } catch (err) { next(err); }
  },

  async cancel(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const user = req.user;
      const { reason } = z.object({ reason: z.string().min(1) }).parse(req.body);
      const bookingId = pickParam(req, 'id');
      if (!bookingId) throw new NotFoundError('BOOKING_NOT_FOUND');

      if (req.user.role !== 'ADMIN' && req.user.role !== 'CUSTOMER') throw new ForbiddenError('FORBIDDEN');
      await assertBookingAccess(req.user, bookingId);

      const allowedStatuses: BookingStatus[] =
        req.user.role === 'CUSTOMER'
          ? [BookingStatus.PENDING, BookingStatus.CONFIRMED, BookingStatus.RESCHEDULED, 'PENDING_DOCTOR' as BookingStatus, 'TIME_PROPOSED' as BookingStatus]
          : [BookingStatus.PENDING, BookingStatus.CONFIRMED, BookingStatus.RESCHEDULED, BookingStatus.ASSIGNED, BookingStatus.IN_PROGRESS, 'PENDING_DOCTOR' as BookingStatus, 'TIME_PROPOSED' as BookingStatus];

      // Atomic UPDATE with WHERE guard — Prisma compiles to a single SQL statement.
      // If 0 rows match, another writer already changed the status.
      const updated = await prisma.$transaction(async tx => {
        const result = await tx.booking.updateMany({
          where: { id: bookingId, AND: [bookingAccessWhere(user)], status: { in: allowedStatuses } },
          data: {
            status: BookingStatus.CANCELLED,
            cancelledAt: new Date(),
            cancelledByUserId: user.sub,
            cancellationReason: reason,
          },
        });

        if (result.count === 0) {
          throw new ConflictError(
            'BOOKING_CANNOT_BE_CANCELLED',
            'Booking is already cancelled or cannot be cancelled in its current state',
          );
        }

        await cancelPlannedVisits(tx, bookingId);
        return tx.booking.findUniqueOrThrow({ where: { id: bookingId } });
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      success(res, updated);
    } catch (err) { next(err); }
  },

  async reschedule(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const { requestedStartAt } = z.object({ requestedStartAt: FutureStartSchema }).parse(req.body);
      const { updated, notifLogId } = await rescheduleBooking(req.user, pickParam(req, 'id'), new Date(requestedStartAt));
      await notificationQueue.add('send', { notificationLogId: notifLogId }).catch(() => null);
      success(res, updated);
    } catch (err) { next(err); }
  },

  async assignStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const { visitId, staffUserId } = AssignStaffSchema.parse(req.body);
      const adminUserId = req.user.sub;

      const result = await prisma.$transaction(
        async (tx) => {
          const booking = await tx.booking.findUnique({ where: { id: pickParam(req, 'id') } });
          if (!booking) throw new NotFoundError('BOOKING_NOT_FOUND');
          if (!['CONFIRMED', 'ASSIGNED', 'IN_PROGRESS'].includes(booking.status)) throw new ConflictError('BOOKING_NOT_CONFIRMED');
          const visits = await tx.$queryRaw<{ id: string; bookingId: string; status: string; scheduledStartAt: Date; scheduledEndAt: Date | null }[]>`
            SELECT id, "bookingId", status, "scheduledStartAt", "scheduledEndAt"
            FROM booking_visits
            WHERE id = ${visitId}
            FOR UPDATE NOWAIT
          `;

          const visit = visits[0];
          if (!visit || visit.bookingId !== booking.id) throw new NotFoundError('VISIT_NOT_FOUND');
          if (!['SCHEDULED', 'ASSIGNED'].includes(visit.status)) {
            throw new ConflictError('VISIT_ALREADY_IN_PROGRESS');
          }

          const staffRows = await tx.$queryRaw<{ userId: string; verificationStatus: string; isAvailable: boolean }[]>`
            SELECT "userId", "verificationStatus", "isAvailable"
            FROM staff_profiles
            WHERE "userId" = ${staffUserId}
            FOR UPDATE NOWAIT
          `;

          const staff = staffRows[0];
          if (!staff) throw new NotFoundError('STAFF_NOT_FOUND');
          if (staff.verificationStatus !== 'VERIFIED') {
            throw new BusinessError('STAFF_NOT_VERIFIED', 'Staff must be verified before assignment');
          }
          if (!staff.isAvailable) {
            throw new ConflictError('STAFF_NOT_AVAILABLE', 'Staff is currently unavailable');
          }

          const assignedService = await tx.serviceType.findUnique({ where: { id: booking.serviceTypeId }, select: { code: true } });
          if (assignedService?.code === 'VISITING_DOCTOR') await assertEligibleDoctor(tx, staffUserId, booking.cityId, true);

          const endAt = visit.scheduledEndAt ?? visit.scheduledStartAt;
          const collision = await tx.bookingVisit.findFirst({
            where: {
              assignedStaffUserId: staffUserId,
              status: { in: ['ASSIGNED', 'EN_ROUTE', 'CHECKED_IN'] },
              scheduledStartAt: { lte: endAt },
              scheduledEndAt: { gte: visit.scheduledStartAt },
            },
          });

          if (collision) throw new ConflictError('STAFF_SCHEDULE_CONFLICT', 'Staff has an overlapping visit');

          await tx.bookingVisit.update({
            where: { id: visitId },
            data: { assignedStaffUserId: staffUserId, status: 'ASSIGNED' },
          });

          await tx.booking.updateMany({ where: { id: booking.id, status: 'CONFIRMED' }, data: { status: 'ASSIGNED' } });

          await tx.bookingAssignment.create({
            data: {
              bookingId: visit.bookingId,
              bookingVisitId: visitId,
              staffUserId,
              assignedByUserId: adminUserId,
              status: 'ASSIGNED',
            },
          });

          // recipient is VarChar(20); we send to a phone number, not a UUID.
          const staffUser = await tx.user.findUniqueOrThrow({
            where: { id: staffUserId },
            select: { phone: true, fullName: true },
          });
          const bookingRow = await tx.booking.findUniqueOrThrow({
            where: { id: visit.bookingId },
            select: { bookingNumber: true },
          });

          // NotificationLog created inside the same transaction — atomic with the assignment write.
          const templateData = {
            staffName: staffUser.fullName,
            bookingNumber: bookingRow.bookingNumber,
            scheduledDate: visit.scheduledStartAt.toISOString(),
          };
          const notifLog = await tx.notificationLog.create({
            data: {
              userId: staffUserId,
              bookingId: visit.bookingId,
              bookingVisitId: visitId,
              templateCode: 'STAFF_ASSIGNED',
              recipient: staffUser.phone,
              renderedContent: renderTemplate('STAFF_ASSIGNED', templateData),
              templateData,
              status: 'PENDING',
            },
          });

          return { visitId, staffUserId, bookingId: visit.bookingId, notifLogId: notifLog.id };
        },
        { timeout: 5000, isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      );

      await notificationQueue.add('send', { notificationLogId: result.notifLogId }).catch(() => null);

      success(res, result);
    } catch (err) { next(err); }
  },

  async getVisits(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      await assertBookingAccess(req.user, pickParam(req, 'id'));
      const booking = await prisma.booking.findUnique({ where: { id: pickParam(req, 'id') } });
      if (!booking) throw new NotFoundError('BOOKING_NOT_FOUND');

      if (req.user.role === 'CUSTOMER' && booking.customerUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      const doctor = req.user.role === 'STAFF' ? await findEligibleDoctor(prisma, req.user.sub) : null;
      const visits = await prisma.bookingVisit.findMany({
        where: { bookingId: pickParam(req, 'id'), AND: [bookingVisitAccessWhere(req.user, Boolean(doctor), doctor?.cityId ?? undefined)] },
        orderBy: { sequenceNo: 'asc' },
      });

      success(res, visits);
    } catch (err) { next(err); }
  },

  // Doctor accepts the booking → moves to PENDING (admin queue)
  async doctorAccept(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const result = await actOnDoctorBooking(req.user, pickParam(req, 'id'), 'doctor-accept');
      await Promise.all(result.notificationIds.map(id => notificationQueue.add('send', { notificationLogId: id }).catch(() => null)));
      success(res, result.updated);
    } catch (err) { next(err); }
  },

  // Doctor proposes a different time → TIME_PROPOSED
  async doctorProposeTime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const { proposedStartAt } = z.object({ proposedStartAt: FutureStartSchema }).parse(req.body);
      const result = await actOnDoctorBooking(req.user, pickParam(req, 'id'), 'doctor-propose-time', new Date(proposedStartAt));
      await Promise.all(result.notificationIds.map(id => notificationQueue.add('send', { notificationLogId: id }).catch(() => null)));
      success(res, result.updated);
    } catch (err) { next(err); }
  },

  // Customer accepts the doctor's proposed time → PENDING (admin queue)
  async customerAcceptTime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const result = await actOnDoctorBooking(req.user, pickParam(req, 'id'), 'customer-accept-time');
      await Promise.all(result.notificationIds.map(id => notificationQueue.add('send', { notificationLogId: id }).catch(() => null)));
      success(res, result.updated);
    } catch (err) { next(err); }
  },

  // Customer declines the doctor's proposed time → CANCELLED
  async customerDeclineTime(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const result = await actOnDoctorBooking(req.user, pickParam(req, 'id'), 'customer-decline-time');
      await Promise.all(result.notificationIds.map(id => notificationQueue.add('send', { notificationLogId: id }).catch(() => null)));
      success(res, result.updated);
    } catch (err) { next(err); }
  },

  // 1-Click Emergency SOS Priority Dispatch — finds nearest available staff & sends priority ping
  async emergencySos(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      if (!['CUSTOMER', 'ADMIN'].includes(req.user.role)) throw new ForbiddenError('FORBIDDEN');

      const result = await dispatchEmergencySos(req.user.sub, req.body);
      success(res, result, 201);
    } catch (err) {
      next(err);
    }
  },
};
