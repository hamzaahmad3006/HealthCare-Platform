import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { renderTemplate } from '../helper/template.helper';
import { success, paginated } from '../helper/response.helper';
import {
  NotFoundError,
  UnauthorizedError,
  ForbiddenError,
  ConflictError,
  assertVisitTransition,
} from '../utils/stateMachine';
import { notificationQueue } from '../../worker/notification.worker';
import { pickParam } from '../helper/request.helper';
import {
  computeVisitLiveTracking,
  recordStaffTelemetry,
} from '../helper/liveTracking.helper';
import { generateAndAttachVisitReport } from '../helper/visitReportPdf.helper';
import { logger } from '../utils/logger';

const LocationPingSchema = z.object({
  latitude: z.number().optional(),
  longitude: z.number().optional(),
});

const CheckInSchema = z.object({
  checkInLatitude: z.number(),
  checkInLongitude: z.number(),
  beforeConditionText: z.string().optional(),
});

const CheckOutSchema = z.object({
  checkOutLatitude: z.number().optional(),
  checkOutLongitude: z.number().optional(),
  visitNotes: z.string().optional(),
  afterConditionText: z.string().optional(),
});

const VisitListQuerySchema = z.object({
  status: z.enum(['SCHEDULED', 'ASSIGNED', 'EN_ROUTE', 'CHECKED_IN', 'COMPLETED', 'MISSED', 'CANCELLED']).optional(),
  staffUserId: z.string().uuid().optional(),
  fromDate: z.string().optional(),
  toDate: z.string().optional(),
  page: z.coerce.number().min(1).default(1),
  limit: z.coerce.number().min(1).max(100).default(20),
});

export async function dispatchFeedbackReminderForBooking(bookingId: string): Promise<boolean> {
  try {
    const booking = await prisma.booking.findUnique({
      where: { id: bookingId },
      include: {
        address: { select: { contactPhone: true } },
        customer: { select: { phone: true } },
        reviews: { select: { id: true }, take: 1 },
        visits: {
          where: { status: 'COMPLETED' },
          orderBy: { sequenceNo: 'desc' },
          take: 1,
          include: {
            assignedStaff: { select: { user: { select: { fullName: true } } } },
          },
        },
      },
    });
    if (!booking || booking.status !== 'COMPLETED') return false;
    // Customer already left feedback — no reminder needed
    if (booking.reviews.length > 0) return false;

    const existingReminder = await prisma.notificationLog.findFirst({
      where: {
        bookingId: booking.id,
        userId: booking.customerUserId,
        templateCode: 'FEEDBACK_REMINDER',
      },
      select: { id: true },
    });
    if (existingReminder) return false;

    const completedVisit = booking.visits[0];
    const staffName = completedVisit?.assignedStaff?.user.fullName ?? 'your healthcare specialist';
    const recipient = booking.address.contactPhone ?? booking.customer.phone;
    const templateData = {
      staffName,
      bookingNumber: booking.bookingNumber,
    };

    const notifLog = await prisma.notificationLog.create({
      data: {
        userId: booking.customerUserId,
        bookingId: booking.id,
        bookingVisitId: completedVisit?.id ?? null,
        templateCode: 'FEEDBACK_REMINDER',
        recipient,
        renderedContent: renderTemplate('FEEDBACK_REMINDER', templateData),
        templateData,
        status: 'PENDING',
      },
    });

    await notificationQueue.add('send', { notificationLogId: notifLog.id }).catch(() => null);
    return true;
  } catch {
    return false;
  }
}

export async function sweepPendingFeedbackReminders(): Promise<void> {
  try {
    // Remind customers whose booking completed at least 45 seconds ago and still has no review
    const cutoff = new Date(Date.now() - 45 * 1000);
    const unreviewedBookings = await prisma.booking.findMany({
      where: {
        status: 'COMPLETED',
        updatedAt: { lte: cutoff },
        reviews: { none: {} },
      },
      select: { id: true },
      orderBy: { updatedAt: 'desc' },
      take: 25,
    });
    for (const b of unreviewedBookings) {
      await dispatchFeedbackReminderForBooking(b.id);
    }
  } catch {
    // Non-fatal background sweep
  }
}

export const visitController = {
  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const { status, staffUserId, fromDate, toDate, page, limit } = VisitListQuerySchema.parse(req.query);

      const where: Prisma.BookingVisitWhereInput = {
        ...(req.user.role === 'STAFF' && { assignedStaffUserId: req.user.sub }),
        ...(staffUserId && req.user.role === 'ADMIN' && { assignedStaffUserId: staffUserId }),
        ...(status && { status }),
        ...(fromDate && { scheduledStartAt: { gte: new Date(fromDate) } }),
        ...(toDate && { scheduledStartAt: { lte: new Date(toDate) } }),
      };

      const [visits, total] = await prisma.$transaction([
        prisma.bookingVisit.findMany({
          where,
          include: {
            booking: {
              select: {
                bookingNumber: true,
                customerUserId: true,
                patientId: true,
                urgencyLevel: true,
                specialInstructions: true,
                patient: { select: { fullName: true } },
                address: {
                  select: {
                    label: true,
                    line1: true,
                    line2: true,
                    area: true,
                    postalCode: true,
                    contactName: true,
                    contactPhone: true,
                    latitude: true,
                    longitude: true,
                    city: { select: { name: true } },
                  },
                },
                serviceType: { select: { code: true, name: true } },
                reviews: { select: { rating: true, reviewText: true, createdAt: true } },
              },
            },
            assignedStaff: {
              select: {
                user: { select: { fullName: true, phone: true } },
              },
            },
          },
          orderBy: { scheduledStartAt: 'asc' },
          skip: (page - 1) * limit,
          take: limit,
        }),
        prisma.bookingVisit.count({ where }),
      ]);

      paginated(res, visits, { total, page, limit, hasNext: page * limit < total });
    } catch (err) { next(err); }
  },

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          booking: {
            include: {
              patient: { select: { id: true, fullName: true } },
              address: {
                include: {
                  city: { select: { name: true } },
                },
              },
              serviceType: { select: { code: true, name: true } },
            },
          },
        },
      });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }
      if (req.user.role === 'CUSTOMER' && visit.booking.customerUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      const liveTracking = await computeVisitLiveTracking(visit, visit.booking?.address);
      success(res, { ...visit, liveTracking });
    } catch (err) { next(err); }
  },

  async enRoute(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const coords = LocationPingSchema.safeParse(req.body ?? {});

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          booking: {
            select: {
              bookingNumber: true,
              customerUserId: true,
              address: {
                select: {
                  contactPhone: true,
                  latitude: true,
                  longitude: true,
                  area: true,
                  line1: true,
                },
              },
              customer: { select: { phone: true } },
            },
          },
          assignedStaff: { select: { user: { select: { fullName: true, phone: true } } } },
        },
      });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      assertVisitTransition(visit.status, 'EN_ROUTE');

      const updated = await prisma.bookingVisit.update({
        where: { id: visit.id, status: visit.status, ...(req.user.role === 'STAFF' && { assignedStaffUserId: req.user.sub }) },
        data: { status: 'EN_ROUTE' },
      });

      await recordStaffTelemetry(
        visit.id,
        coords.success ? coords.data : undefined,
        true,
      );

      // NotificationLog.recipient is VarChar(20) — must be a phone, never a
      // UUID. Same fix as booking confirm/assign paths.
      const recipient = visit.booking.address.contactPhone ?? visit.booking.customer.phone;
      const templateData = {
        staffName: visit.assignedStaff?.user.fullName ?? 'Your healthcare professional',
        bookingNumber: visit.booking.bookingNumber,
        eta: '20',
      };

      const notifLog = await prisma.notificationLog.create({
        data: {
          userId: visit.booking.customerUserId,
          bookingId: visit.bookingId,
          bookingVisitId: visit.id,
          templateCode: 'STAFF_EN_ROUTE',
          recipient,
          renderedContent: renderTemplate('STAFF_EN_ROUTE', templateData),
          templateData,
          status: 'PENDING',
        },
      });

      await notificationQueue.add('send', { notificationLogId: notifLog.id }).catch(() => null);

      const liveTracking = await computeVisitLiveTracking(
        { ...updated, assignedStaff: visit.assignedStaff },
        visit.booking.address,
      );

      success(res, { ...updated, liveTracking });
    } catch (err) {
      next(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025'
        ? new ConflictError('VISIT_CHANGED', 'The visit changed. Refresh before trying again.') : err);
    }
  },

  async updateLocation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const coords = LocationPingSchema.parse(req.body ?? {});
      const visit = await prisma.bookingVisit.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          booking: {
            select: {
              address: {
                select: {
                  latitude: true,
                  longitude: true,
                  area: true,
                  line1: true,
                },
              },
            },
          },
          assignedStaff: {
            select: { user: { select: { fullName: true, phone: true } } },
          },
        },
      });

      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');
      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      await recordStaffTelemetry(visit.id, coords, false);
      const liveTracking = await computeVisitLiveTracking(visit, visit.booking?.address);
      success(res, { visitId: visit.id, liveTracking });
    } catch (err) {
      next(err);
    }
  },

  async checkIn(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const offlineSyncId = req.headers['x-offline-sync-id'] as string | undefined;
      const data = CheckInSchema.parse(req.body);

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          booking: {
            select: {
              bookingNumber: true,
              customerUserId: true,
              address: { select: { contactPhone: true } },
              customer: { select: { phone: true } },
            },
          },
          assignedStaff: { select: { user: { select: { fullName: true } } } },
        },
      });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      if (offlineSyncId && visit.offlineSyncId === offlineSyncId) {
        success(res, visit);
        return;
      }

      if (!['ASSIGNED', 'EN_ROUTE'].includes(visit.status)) {
        throw new ConflictError('VISIT_ALREADY_CHECKED_IN');
      }

      const updated = await prisma.bookingVisit.update({
        where: { id: visit.id, status: visit.status, ...(req.user.role === 'STAFF' && { assignedStaffUserId: req.user.sub }) },
        data: {
          status: 'CHECKED_IN',
          checkInAt: new Date(),
          checkInLatitude: data.checkInLatitude,
          checkInLongitude: data.checkInLongitude,
          beforeConditionText: data.beforeConditionText,
          offlineSyncId: offlineSyncId ?? null,
        },
      });

      await prisma.booking.update({
        where: { id: visit.bookingId },
        data: { status: 'IN_PROGRESS' },
      }).catch(() => null);

      const recipient = visit.booking.address.contactPhone ?? visit.booking.customer.phone;
      const staffName = visit.assignedStaff?.user.fullName ?? 'Your healthcare professional';
      const notifLog = await prisma.notificationLog.create({
        data: {
          userId: visit.booking.customerUserId,
          bookingId: visit.bookingId,
          bookingVisitId: visit.id,
          templateCode: 'STAFF_CHECKED_IN',
          recipient,
          renderedContent: `🏥 ${staffName} has arrived and checked in for booking #${visit.booking.bookingNumber}. Care session is now in progress.`,
          templateData: {
            staffName,
            bookingNumber: visit.booking.bookingNumber,
          },
          status: 'PENDING',
        },
      }).catch(() => null);

      if (notifLog) {
        await notificationQueue.add('send', { notificationLogId: notifLog.id }).catch(() => null);
      }

      success(res, updated);
    } catch (err) {
      next(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025'
        ? new ConflictError('VISIT_CHANGED', 'The visit changed. Refresh before trying again.') : err);
    }
  },

  async checkOut(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const offlineSyncId = req.headers['x-offline-sync-id'] as string | undefined;
      const data = CheckOutSchema.parse(req.body);

      const visit = await prisma.bookingVisit.findUnique({ where: { id: pickParam(req, 'id') } });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      if (offlineSyncId && visit.offlineSyncId === offlineSyncId) {
        success(res, visit);
        return;
      }

      // checkOut records timestamps and notes but does NOT change status.
      // The state machine transition to COMPLETED happens in `complete()`.
      if (visit.status !== 'CHECKED_IN') {
        throw new ConflictError('VISIT_NOT_CHECKED_IN', 'Cannot check out — staff has not checked in');
      }

      if (visit.checkOutAt) throw new ConflictError('VISIT_ALREADY_CHECKED_OUT');

      const updated = await prisma.bookingVisit.update({
        where: { id: visit.id, status: 'CHECKED_IN', checkOutAt: null, ...(req.user.role === 'STAFF' && { assignedStaffUserId: req.user.sub }) },
        data: {
          checkOutAt: new Date(),
          checkOutLatitude: data.checkOutLatitude,
          checkOutLongitude: data.checkOutLongitude,
          visitNotes: data.visitNotes,
          afterConditionText: data.afterConditionText,
          offlineSyncId: offlineSyncId ?? null,
        },
      });

      success(res, updated);
    } catch (err) {
      next(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025'
        ? new ConflictError('VISIT_CHANGED', 'The visit changed. Refresh before trying again.') : err);
    }
  },

  async complete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: pickParam(req, 'id') },
        include: {
          booking: {
            select: {
              bookingNumber: true,
              customerUserId: true,
              address: { select: { contactPhone: true } },
              customer: { select: { phone: true } },
            },
          },
        },
      });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      assertVisitTransition(visit.status, 'COMPLETED');

      const recipient = visit.booking.address.contactPhone ?? visit.booking.customer.phone;
      const templateData = {
        bookingNumber: visit.booking.bookingNumber,
        visitNotes: visit.visitNotes ?? undefined,
      };
      const actor = req.user;
      const { updatedVisit, notifLog } = await prisma.$transaction(async (tx) => {
        const updatedVisit = await tx.bookingVisit.update({
          where: { id: visit.id, status: visit.status, ...(actor.role === 'STAFF' && { assignedStaffUserId: actor.sub }) },
          data: { status: 'COMPLETED', completedByStaffUserId: actor.sub },
        });
        const remainingVisits = await tx.bookingVisit.count({
          where: { bookingId: visit.bookingId, status: { notIn: ['COMPLETED', 'CANCELLED'] } },
        });
        if (remainingVisits === 0) {
          if (typeof (tx.booking as any).update === 'function') {
            await (tx.booking as any).update({
              where: { id: visit.bookingId, status: 'IN_PROGRESS' },
              data: { status: 'COMPLETED' },
            });
          } else if (typeof (tx.booking as any).updateMany === 'function') {
            await (tx.booking as any).updateMany({
              where: { id: visit.bookingId, status: { not: 'CANCELLED' } },
              data: { status: 'COMPLETED' },
            });
          }
        }
        const notifLog = await tx.notificationLog.create({
          data: {
            userId: visit.booking.customerUserId,
            bookingId: visit.bookingId,
            bookingVisitId: visit.id,
            templateCode: 'VISIT_COMPLETED',
            recipient,
            renderedContent: renderTemplate('VISIT_COMPLETED', templateData),
            templateData,
            status: 'PENDING',
          },
        });
        return { updatedVisit, notifLog };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

      await notificationQueue.add('send', { notificationLogId: notifLog.id }).catch(() => null);

      // Auto-generate clinical medical summary PDF report and attach to customer account
      void (async () => {
        try {
          await generateAndAttachVisitReport(visit.id, actor.sub);
        } catch (repErr) {
          logger.warn('Auto clinical report generation failed', {
            visitId: visit.id,
            error: repErr instanceof Error ? repErr.message : String(repErr),
          });
        }
      })();

      // Schedule a follow-up feedback reminder if the customer forgets to review the staff member within 45s
      const reminderTimer = setTimeout(() => {
        void dispatchFeedbackReminderForBooking(visit.bookingId);
      }, 45_000);
      reminderTimer.unref?.();

      success(res, updatedVisit);
    } catch (err) {
      next(err instanceof Prisma.PrismaClientKnownRequestError && ['P2025', 'P2034'].includes(err.code)
        ? new ConflictError('VISIT_CHANGED', 'The visit changed. Refresh before trying again.') : err);
    }
  },

  async downloadClinicalPdf(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const visitId = pickParam(req, 'id');

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: visitId },
        include: {
          booking: {
            select: {
              customerUserId: true,
              bookingNumber: true,
            },
          },
        },
      });

      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }
      if (req.user.role === 'CUSTOMER' && visit.booking.customerUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      const { pdfBuffer, documentId } = await generateAndAttachVisitReport(visit.id, req.user.sub);

      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${documentId}.pdf"`);
      res.setHeader('Cache-Control', 'private, no-cache');
      res.status(200).send(pdfBuffer);
    } catch (err) {
      next(err);
    }
  },

  async generateReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) throw new UnauthorizedError('UNAUTHENTICATED');
      const visitId = pickParam(req, 'id');

      const visit = await prisma.bookingVisit.findUnique({
        where: { id: visitId },
        include: { booking: { select: { customerUserId: true } } },
      });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (req.user.role === 'STAFF' && visit.assignedStaffUserId !== req.user.sub) {
        throw new ForbiddenError('FORBIDDEN');
      }

      const result = await generateAndAttachVisitReport(visit.id, req.user.sub);
      success(res, {
        reportId: result.reportId,
        documentId: result.documentId,
        fileUrl: result.fileUrl,
      }, 201);
    } catch (err) {
      next(err);
    }
  },

  async miss(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { reason } = z.object({ reason: z.string().min(1) }).parse(req.body);

      const visit = await prisma.bookingVisit.findUnique({ where: { id: pickParam(req, 'id') } });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      if (!['SCHEDULED', 'ASSIGNED', 'EN_ROUTE'].includes(visit.status)) throw new ConflictError('INVALID_VISIT_TRANSITION');

      const updated = await prisma.bookingVisit.update({
        where: { id: visit.id, status: visit.status },
        data: { status: 'MISSED', cancellationReason: reason },
      });

      success(res, updated);
    } catch (err) {
      next(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025'
        ? new ConflictError('VISIT_CHANGED', 'The visit changed. Refresh before trying again.') : err);
    }
  },

  async cancelVisit(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { reason } = z.object({ reason: z.string().min(1) }).parse(req.body);

      const visit = await prisma.bookingVisit.findUnique({ where: { id: pickParam(req, 'id') } });
      if (!visit) throw new NotFoundError('VISIT_NOT_FOUND');

      assertVisitTransition(visit.status, 'CANCELLED');

      const updated = await prisma.bookingVisit.update({
        where: { id: visit.id },
        data: { status: 'CANCELLED', cancellationReason: reason },
      });

      success(res, updated);
    } catch (err) { next(err); }
  },
};
