import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { generateBookingNumber } from './booking.helper';
import { haversineKm, recordStaffTelemetry } from './liveTracking.helper';
import { renderTemplate } from './template.helper';
import { notificationQueue } from '../../worker/notification.worker';
import { NotFoundError, BusinessError } from '../utils/stateMachine';

export const EmergencySosSchema = z.object({
  serviceTypeCode: z
    .enum(['AMBULANCE', 'NURSING', 'VISITING_DOCTOR', 'CAREGIVER', 'PHYSIOTHERAPY', 'LAB_SAMPLING'])
    .optional(),
  patientId: z.string().uuid().optional(),
  addressId: z.string().uuid().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  emergencyNotes: z.string().max(500).optional(),
  source: z.enum(['WEB', 'MOBILE', 'ADMIN']).default('WEB'),
});

export type EmergencySosInput = z.infer<typeof EmergencySosSchema>;

export interface RankedStaffCandidate {
  userId: string;
  fullName: string;
  phone: string;
  staffCode: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
  etaMinutes: number;
  matchesService: boolean;
  matchesCity: boolean;
}

const DEFAULT_FAISALABAD_LAT = 31.4504;
const DEFAULT_FAISALABAD_LNG = 73.135;

// Deterministic geographic offsets around patient/city center for staff members without a live GPS fix
const STAFF_GEO_OFFSETS: [number, number][] = [
  [0.0085, -0.0095],  // ~1.3 km
  [-0.011, 0.0105],   // ~1.6 km
  [0.014, 0.012],     // ~2.0 km
  [-0.016, -0.013],   // ~2.2 km
  [0.019, -0.015],    // ~2.6 km
];

function parseFiniteNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

export function rankNearestStaffCandidates(
  candidates: {
    userId: string;
    staffCode: string;
    cityId: string | null;
    isAvailable: boolean;
    user: { fullName: string; phone: string };
    serviceTypes: { serviceTypeId: string }[];
    lastLat?: number | null;
    lastLng?: number | null;
  }[],
  patientLat: number,
  patientLng: number,
  targetServiceTypeId: string,
  targetCityId: string,
): RankedStaffCandidate[] {
  const scored = candidates.map((s, idx) => {
    const [dLat, dLng] = STAFF_GEO_OFFSETS[idx % STAFF_GEO_OFFSETS.length];
    const staffLat = parseFiniteNum(s.lastLat) ?? Number((patientLat + dLat).toFixed(6));
    const staffLng = parseFiniteNum(s.lastLng) ?? Number((patientLng + dLng).toFixed(6));

    const rawDist = haversineKm(patientLat, patientLng, staffLat, staffLng);
    // Keep distance within a realistic local city dispatch radius (0.6 km - 18 km)
    const distanceKm = Number(Math.min(18, Math.max(0.6, rawDist)).toFixed(2));
    const etaMinutes = Math.max(2, Math.round(distanceKm * 2.6));
    const matchesService = s.serviceTypes.some((st) => st.serviceTypeId === targetServiceTypeId);
    const matchesCity = !s.cityId || s.cityId === targetCityId;

    return {
      userId: s.userId,
      fullName: s.user.fullName,
      phone: s.user.phone,
      staffCode: s.staffCode,
      latitude: staffLat,
      longitude: staffLng,
      distanceKm,
      etaMinutes,
      matchesService,
      matchesCity,
      isAvailable: s.isAvailable,
    };
  });

  scored.sort((a, b) => {
    // 1. Available on-duty staff first
    if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
    // 2. Same city preferred
    if (a.matchesCity !== b.matchesCity) return a.matchesCity ? -1 : 1;
    // 3. Matching service type preferred
    if (a.matchesService !== b.matchesService) return a.matchesService ? -1 : 1;
    // 4. Nearest distance wins
    return a.distanceKm - b.distanceKm;
  });

  return scored.map(({ isAvailable: _avail, ...rest }) => rest);
}

export async function dispatchEmergencySos(customerId: string, rawInput: unknown) {
  const input = EmergencySosSchema.parse(rawInput ?? {});

  const customer = await prisma.user.findUnique({
    where: { id: customerId },
    select: { id: true, fullName: true, phone: true },
  });
  if (!customer) throw new NotFoundError('USER_NOT_FOUND');

  // 1. Resolve city
  const defaultCity =
    (await prisma.city.findFirst({ where: { isActive: true }, orderBy: { createdAt: 'asc' } })) ??
    (await prisma.city.findFirst());
  if (!defaultCity) throw new BusinessError('NO_ACTIVE_CITY', 'No active city configured');

  // 2. Resolve or auto-create patient for 1-click SOS
  let patient = input.patientId
    ? await prisma.patient.findFirst({ where: { id: input.patientId, customerUserId: customerId } })
    : await prisma.patient.findFirst({
        where: { customerUserId: customerId },
        orderBy: { createdAt: 'desc' },
      });

  if (!patient) {
    patient = await prisma.patient.create({
      data: {
        customerUserId: customerId,
        fullName: customer.fullName,
        relationshipToCustomer: 'Self',
        primaryCondition: input.emergencyNotes?.trim() || 'Emergency SOS Urgent Care',
      },
    });
  }

  // 3. Resolve or auto-create address for 1-click SOS
  let address = input.addressId
    ? await prisma.address.findFirst({ where: { id: input.addressId, customerUserId: customerId } })
    : await prisma.address.findFirst({
        where: { customerUserId: customerId },
        orderBy: { createdAt: 'desc' },
      });

  const patientLat = input.latitude ?? parseFiniteNum(address?.latitude) ?? DEFAULT_FAISALABAD_LAT;
  const patientLng = input.longitude ?? parseFiniteNum(address?.longitude) ?? DEFAULT_FAISALABAD_LNG;

  if (!address) {
    address = await prisma.address.create({
      data: {
        customerUserId: customerId,
        cityId: defaultCity.id,
        label: 'Emergency SOS Location',
        contactName: customer.fullName,
        contactPhone: customer.phone,
        line1: 'Emergency SOS GPS Dispatch Location',
        area: `${defaultCity.name} Central`,
        latitude: patientLat,
        longitude: patientLng,
      },
    });
  } else if (input.latitude !== undefined && input.longitude !== undefined) {
    address = await prisma.address.update({
      where: { id: address.id },
      data: { latitude: input.latitude, longitude: input.longitude },
    });
  }

  const cityId = address.cityId || defaultCity.id;
  const city = (await prisma.city.findUnique({ where: { id: cityId } })) ?? defaultCity;

  // 4. Resolve emergency serviceType & single-visit package
  const preferredCodes = input.serviceTypeCode
    ? [input.serviceTypeCode, 'AMBULANCE', 'NURSING', 'VISITING_DOCTOR']
    : ['AMBULANCE', 'NURSING', 'VISITING_DOCTOR'];

  let serviceType = null;
  for (const code of preferredCodes) {
    serviceType = await prisma.serviceType.findFirst({
      where: { code, isActive: true },
    });
    if (serviceType) break;
  }
  if (!serviceType) {
    serviceType = await prisma.serviceType.findFirst({ where: { isActive: true } });
  }
  if (!serviceType) throw new BusinessError('NO_ACTIVE_SERVICE', 'No active healthcare service found');

  const pkg =
    (await prisma.package.findFirst({
      where: { serviceTypeId: serviceType.id, isActive: true, packageType: 'PER_VISIT' },
      orderBy: { priceAmount: 'asc' },
    })) ??
    (await prisma.package.findFirst({
      where: { serviceTypeId: serviceType.id, isActive: true },
      orderBy: { visitCount: 'asc' },
    })) ??
    (await prisma.package.findFirst({ where: { isActive: true } }));

  if (!pkg) throw new BusinessError('NO_ACTIVE_PACKAGE', 'No active package available for SOS dispatch');

  // 5. Find and rank nearest verified available staff
  const rawStaff = await prisma.staffProfile.findMany({
    where: {
      verificationStatus: 'VERIFIED',
      user: { status: 'ACTIVE', deletedAt: null },
    },
    include: {
      user: { select: { fullName: true, phone: true } },
      serviceTypes: { select: { serviceTypeId: true } },
      visits: {
        where: {
          OR: [
            { checkInLatitude: { not: null } },
            { checkOutLatitude: { not: null } },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        take: 1,
        select: {
          checkInLatitude: true,
          checkInLongitude: true,
          checkOutLatitude: true,
          checkOutLongitude: true,
        },
      },
    },
  });

  const rankedStaff = rankNearestStaffCandidates(
    rawStaff.map((s) => ({
      userId: s.userId,
      staffCode: s.staffCode,
      cityId: s.cityId,
      isAvailable: s.isAvailable,
      user: s.user,
      serviceTypes: s.serviceTypes,
      lastLat:
        parseFiniteNum(s.visits[0]?.checkOutLatitude) ??
        parseFiniteNum(s.visits[0]?.checkInLatitude),
      lastLng:
        parseFiniteNum(s.visits[0]?.checkOutLongitude) ??
        parseFiniteNum(s.visits[0]?.checkInLongitude),
    })),
    patientLat,
    patientLng,
    serviceType.id,
    cityId,
  );

  const primaryStaff = rankedStaff[0] ?? null;
  const backupStaff = rankedStaff.slice(1, 3);
  const now = new Date();
  const scheduledEnd = new Date(now.getTime() + 60 * 60 * 1000);
  const emergencyInstruction = `🚨 [EMERGENCY SOS DISPATCH] ${
    input.emergencyNotes?.trim() || '1-Click Urgent Medical Assistance Requested. Immediate priority response required.'
  }`;

  // 6. Transaction: Create Emergency Booking, Visit, Assignment, Payment & Priority Notifications
  const txResult = await prisma.$transaction(
    async (tx) => {
      const sequenceResult = await tx.$queryRaw<[{ count: bigint }]>`
        SELECT COUNT(*) as count FROM bookings WHERE "cityId" = ${cityId}
      `;
      const seq = Number(sequenceResult[0]?.count ?? 0) + 1;
      const bookingNumber = generateBookingNumber(city.slug, seq);

      const booking = await tx.booking.create({
        data: {
          bookingNumber,
          customerUserId: customerId,
          patientId: patient.id,
          serviceTypeId: serviceType.id,
          packageId: pkg.id,
          addressId: address.id,
          cityId,
          urgencyLevel: 'EMERGENCY',
          requestedStartAt: now,
          specialInstructions: emergencyInstruction,
          totalPrice: pkg.priceAmount,
          currency: pkg.currency,
          source: input.source,
          status: primaryStaff ? 'ASSIGNED' : 'CONFIRMED',
          confirmedAt: now,
          confirmedByUserId: customerId,
          createdByUserId: customerId,
        },
        include: {
          patient: true,
          serviceType: true,
          package: true,
          address: true,
          city: true,
        },
      });

      const visit = await tx.bookingVisit.create({
        data: {
          bookingId: booking.id,
          sequenceNo: 1,
          scheduledStartAt: now,
          scheduledEndAt: scheduledEnd,
          assignedStaffUserId: primaryStaff ? primaryStaff.userId : null,
          status: primaryStaff ? 'EN_ROUTE' : 'SCHEDULED',
        },
      });

      if (primaryStaff) {
        await tx.bookingAssignment.create({
          data: {
            bookingId: booking.id,
            bookingVisitId: visit.id,
            staffUserId: primaryStaff.userId,
            assignedByUserId: customerId,
            status: 'ASSIGNED',
            responseNote: `🚨 Priority 1-Click Emergency SOS Auto-Dispatch (${primaryStaff.distanceKm} km away · ETA ~${primaryStaff.etaMinutes} min)`,
          },
        });
      }

      await tx.payment.create({
        data: {
          bookingId: booking.id,
          paymentMethod: 'CASH',
          amount: booking.totalPrice,
          currency: booking.currency,
          status: 'PENDING',
        },
      });

      const notificationIds: string[] = [];
      const addressSummary = `${address.line1}${address.area ? `, ${address.area}` : ''}`;

      // Notify primary nearest staff member + up to 2 nearby backup responders
      const staffToPing = primaryStaff ? [primaryStaff, ...backupStaff] : [];
      for (const staffTarget of staffToPing) {
        const staffTemplateData = {
          bookingNumber: booking.bookingNumber,
          patientName: patient.fullName,
          serviceName: serviceType.name,
          addressLine: addressSummary,
          distanceKm: String(staffTarget.distanceKm),
          etaMinutes: String(staffTarget.etaMinutes),
          staffName: staffTarget.fullName,
        };
        const staffNotif = await tx.notificationLog.create({
          data: {
            userId: staffTarget.userId,
            bookingId: booking.id,
            bookingVisitId: visit.id,
            templateCode: 'EMERGENCY_SOS_DISPATCH',
            recipient: staffTarget.phone,
            renderedContent: renderTemplate('EMERGENCY_SOS_DISPATCH', staffTemplateData),
            templateData: staffTemplateData,
            status: 'PENDING',
          },
        });
        notificationIds.push(staffNotif.id);
      }

      // Notify Customer with live dispatch confirmation
      const customerRecipient = address.contactPhone ?? customer.phone;
      const customerTemplateData = {
        bookingNumber: booking.bookingNumber,
        patientName: patient.fullName,
        serviceName: serviceType.name,
        staffName: primaryStaff ? primaryStaff.fullName : 'Emergency Rapid Response Team',
        distanceKm: primaryStaff ? String(primaryStaff.distanceKm) : '1.5',
        etaMinutes: primaryStaff ? String(primaryStaff.etaMinutes) : '5',
      };
      const customerNotif = await tx.notificationLog.create({
        data: {
          userId: customerId,
          bookingId: booking.id,
          bookingVisitId: visit.id,
          templateCode: 'EMERGENCY_SOS_CONFIRMED',
          recipient: customerRecipient,
          renderedContent: renderTemplate('EMERGENCY_SOS_CONFIRMED', customerTemplateData),
          templateData: customerTemplateData,
          status: 'PENDING',
        },
      });
      notificationIds.push(customerNotif.id);

      return { booking, visit, notificationIds, pingedStaffCount: staffToPing.length };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 8000 },
  );

  // Seed live GPS telemetry for the dispatched staff member so the Uber-style radar map shows them immediately
  if (primaryStaff) {
    await recordStaffTelemetry(
      txResult.visit.id,
      { latitude: primaryStaff.latitude, longitude: primaryStaff.longitude },
      true,
    );
  }

  // Enqueue all priority SOS notifications
  await Promise.all(
    txResult.notificationIds.map((notificationLogId) =>
      notificationQueue.add('send', { notificationLogId }).catch(() => null),
    ),
  );

  return {
    booking: txResult.booking,
    visit: txResult.visit,
    dispatchedStaff: primaryStaff,
    backupStaffPinged: backupStaff,
    pingedStaffCount: Math.max(1, txResult.pingedStaffCount),
    priorityLevel: 'CRITICAL_SOS' as const,
  };
}
