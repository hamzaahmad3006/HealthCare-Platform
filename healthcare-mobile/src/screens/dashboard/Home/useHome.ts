import type { MaterialIconName } from '../../../types/icons.types';
import { useCallback, useEffect, useState } from 'react';
import { Alert } from 'react-native';
import { useFocusEffect, useNavigation } from '@react-navigation/native';
import { api, extractApiError } from '../../../api/client';
import { API } from '../../../api/endpoints';
import { useAppSelector } from '../../../store';
import { getCurrentCoords } from '../../../utils/location';
import type { CustomerTabNavigationProp } from '../../../navigation/types';
import type { Booking } from '../../../types/booking.types';
import type { ApiServiceType } from '../../../types/useNewBooking.types';

export type SosServiceCode = 'AMBULANCE' | 'NURSING' | 'VISITING_DOCTOR';

export interface MobileEmergencySosResult {
  booking: {
    id: string;
    bookingNumber: string;
    status: string;
    urgencyLevel: string;
    serviceType?: { code: string; name: string };
    patient?: { fullName: string };
    address?: { line1: string; area: string };
  };
  visit: {
    id: string;
    status: string;
    sequenceNo: number;
  };
  dispatchedStaff: {
    userId: string;
    fullName: string;
    phone: string;
    staffCode: string;
    distanceKm: number;
    etaMinutes: number;
  } | null;
  pingedStaffCount: number;
  priorityLevel: 'CRITICAL_SOS';
}

type HomeNavProp = CustomerTabNavigationProp<'Home'>;

const UPCOMING_STATUSES = ['PENDING', 'CONFIRMED', 'ASSIGNED', 'IN_PROGRESS', 'RESCHEDULED', 'TIME_PROPOSED', 'PENDING_DOCTOR'];

// Backend seeds these fixed codes (prisma/seed.ts) — map each to an icon since
// the ServiceType model itself has no icon field.
const SERVICE_ICON_BY_CODE: Record<string, MaterialIconName> = {
  NURSING: 'bandage',
  CAREGIVER: 'hand-heart',
  LAB_SAMPLING: 'flask',
  VISITING_DOCTOR: 'stethoscope',
  PHYSIOTHERAPY: 'human-wheelchair',
  AMBULANCE: 'ambulance',
};
const DEFAULT_SERVICE_ICON = 'medical-bag';

export interface ServiceOption {
  id: string;
  name: string;
  icon: MaterialIconName;
}

function greetingFor(hour: number): string {
  if (hour < 12) return 'Good morning,';
  if (hour < 17) return 'Good afternoon,';
  return 'Good evening,';
}

export function useHome() {
  const navigation = useNavigation<HomeNavProp>();
  const user = useAppSelector((s) => s.auth.user);

  const [nextBooking, setNextBooking] = useState<Booking | null>(null);
  const [loading, setLoading] = useState(true);
  const [services, setServices] = useState<ServiceOption[]>([]);
  const [servicesLoading, setServicesLoading] = useState(true);

  const [sosUnit, setSosUnit] = useState<SosServiceCode>('AMBULANCE');
  const [sosNotes, setSosNotes] = useState('');
  const [sosLoading, setSosLoading] = useState(false);
  const [sosResult, setSosResult] = useState<MobileEmergencySosResult | null>(null);

  const fetchNext = useCallback(async (): Promise<void> => {
    try {
      const { data } = await api.get<{ success: true; data: Booking[] }>(API.BOOKINGS.LIST);
      const now = Date.now();
      const upcoming = data.data
        .filter((b) => UPCOMING_STATUSES.includes(b.status) && new Date(b.requestedStartAt).getTime() >= now)
        .sort((a, b) => new Date(a.requestedStartAt).getTime() - new Date(b.requestedStartAt).getTime());
      setNextBooking(upcoming[0] ?? null);
    } catch {
      setNextBooking(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchServices = useCallback(async (): Promise<void> => {
    try {
      const { data } = await api.get<{ success: true; data: ApiServiceType[] }>(API.SERVICE_TYPES);
      setServices(
        data.data.map((s) => ({
          id: s.id,
          name: s.name,
          icon: SERVICE_ICON_BY_CODE[s.code] ?? DEFAULT_SERVICE_ICON,
        })),
      );
    } catch {
      setServices([]);
    } finally {
      setServicesLoading(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { void fetchNext(); }, [fetchNext]));
  useEffect(() => { fetchServices(); }, [fetchServices]);

  const firstName = user?.fullName?.trim().split(/\s+/)[0] ?? 'there';
  const greeting = greetingFor(new Date().getHours());

  const goToBooking = (id: string): void => navigation.navigate('BookingDetail', { id });
  const goToNewBooking = (serviceTypeId?: string): void => navigation.navigate('NewBooking', serviceTypeId ? { serviceTypeId } : undefined);
  const goToNotifications = (): void => navigation.navigate('Notifications');

  const triggerEmergencySos = async (): Promise<void> => {
    if (sosLoading) return;
    setSosLoading(true);
    try {
      const coords = await getCurrentCoords().catch(() => null);
      const { data } = await api.post<{ success: true; data: MobileEmergencySosResult }>(
        API.BOOKINGS.EMERGENCY_SOS,
        {
          serviceTypeCode: sosUnit,
          ...(sosNotes.trim() ? { emergencyNotes: sosNotes.trim() } : {}),
          ...(coords ? { latitude: coords.latitude, longitude: coords.longitude } : {}),
          source: 'MOBILE',
        },
      );
      setSosResult(data.data);
      setSosNotes('');
      void fetchNext();
    } catch (err) {
      Alert.alert('Emergency SOS Failed', extractApiError(err));
    } finally {
      setSosLoading(false);
    }
  };

  return {
    firstName,
    greeting,
    nextBooking,
    loading,
    services,
    servicesLoading,
    goToBooking,
    goToNewBooking,
    goToNotifications,
    sosUnit,
    setSosUnit,
    sosNotes,
    setSosNotes,
    sosLoading,
    sosResult,
    dismissSosResult: () => setSosResult(null),
    triggerEmergencySos,
  };
}
