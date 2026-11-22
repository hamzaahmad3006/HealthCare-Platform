import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import toast from 'react-hot-toast';
import clsx from 'clsx';
import {
  Siren,
  Ambulance,
  HeartPulse,
  Stethoscope,
  Navigation,
  PhoneCall,
  ShieldAlert,
  Clock,
  MapPin,
  CheckCircle2,
  ArrowRight,
  Loader2,
  X,
  Radio,
} from 'lucide-react';
import { api, extractApiError } from '../../helper/axios';
import { API } from '../../constant/apiUrls';

export type SosServiceCode = 'AMBULANCE' | 'NURSING' | 'VISITING_DOCTOR';

export interface EmergencySosResponse {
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

const SOS_UNITS: { code: SosServiceCode; label: string; sub: string; icon: JSX.Element }[] = [
  {
    code: 'AMBULANCE',
    label: 'Ambulance / Paramedic',
    sub: 'Emergency response unit',
    icon: <Ambulance className="h-4 w-4" />,
  },
  {
    code: 'NURSING',
    label: 'Emergency Nurse',
    sub: 'IV, trauma, vitals & urgent care',
    icon: <HeartPulse className="h-4 w-4" />,
  },
  {
    code: 'VISITING_DOCTOR',
    label: 'Urgent Doctor',
    sub: 'Immediate home physician',
    icon: <Stethoscope className="h-4 w-4" />,
  },
];

function getBrowserCoords(timeoutMs = 1500): Promise<{ latitude?: number; longitude?: number }> {
  return new Promise((resolve) => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      resolve({});
      return;
    }
    const timer = window.setTimeout(() => resolve({}), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        window.clearTimeout(timer);
        resolve({
          latitude: Number(pos.coords.latitude.toFixed(6)),
          longitude: Number(pos.coords.longitude.toFixed(6)),
        });
      },
      () => {
        window.clearTimeout(timer);
        resolve({});
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60_000 },
    );
  });
}

export async function triggerOneClickEmergencySos(options?: {
  serviceTypeCode?: SosServiceCode;
  emergencyNotes?: string;
}): Promise<EmergencySosResponse> {
  const coords = await getBrowserCoords();
  const { data } = await api.post<{ success: true; data: EmergencySosResponse }>(
    API.BOOKINGS.EMERGENCY_SOS,
    {
      serviceTypeCode: options?.serviceTypeCode ?? 'AMBULANCE',
      ...(options?.emergencyNotes?.trim() ? { emergencyNotes: options.emergencyNotes.trim() } : {}),
      ...(coords.latitude !== undefined ? { latitude: coords.latitude } : {}),
      ...(coords.longitude !== undefined ? { longitude: coords.longitude } : {}),
      source: 'WEB',
    },
  );
  return data.data;
}

export function EmergencySosPanel({ onDispatched }: { onDispatched?: () => void }): JSX.Element {
  const navigate = useNavigate();
  const [selectedUnit, setSelectedUnit] = useState<SosServiceCode>('AMBULANCE');
  const [notes, setNotes] = useState('');
  const [isDispatching, setIsDispatching] = useState(false);
  const [sosResult, setSosResult] = useState<EmergencySosResponse | null>(null);

  const handleDispatch = async (): Promise<void> => {
    if (isDispatching) return;
    setIsDispatching(true);
    try {
      const result = await triggerOneClickEmergencySos({
        serviceTypeCode: selectedUnit,
        emergencyNotes: notes,
      });
      setSosResult(result);
      setNotes('');
      toast.success(
        result.dispatchedStaff
          ? `🚨 SOS Dispatched! ${result.dispatchedStaff.fullName} (${result.dispatchedStaff.distanceKm} km away) pinged.`
          : `🚨 Emergency SOS #${result.booking.bookingNumber} dispatched with top priority!`,
      );
      onDispatched?.();
    } catch (err) {
      toast.error(extractApiError(err).message || 'Could not trigger Emergency SOS. Please call 24/7 Care Desk.');
    } finally {
      setIsDispatching(false);
    }
  };

  return (
    <>
      <section className="relative overflow-hidden rounded-3xl bg-gradient-to-r from-rose-950 via-red-900 to-rose-900 text-white p-5 sm:p-6 shadow-xl shadow-rose-950/20 border border-rose-500/30">
        <div className="pointer-events-none absolute -right-12 -top-12 h-48 w-48 rounded-full bg-rose-500/20 blur-3xl" />

        <div className="relative flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="space-y-2.5 max-w-2xl">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-rose-500/25 border border-rose-400/40 text-xs font-extrabold uppercase tracking-wider text-rose-100">
              <span className="h-2 w-2 rounded-full bg-rose-400 animate-ping" />
              <Siren className="h-3.5 w-3.5 text-rose-300" />
              1-Click Emergency SOS Priority Dispatch
            </div>
            <h2 className="text-lg sm:text-xl font-extrabold tracking-tight text-white">
              Need Urgent Medical Help Right Now?
            </h2>
            <p className="text-xs sm:text-sm text-rose-100/90 leading-relaxed">
              One click automatically locates our nearest verified on-duty clinician or paramedic via GPS, sends a high-priority SOS alert ping, and activates live radar tracking.
            </p>

            {/* Quick Unit Selector Pills */}
            <div className="pt-1 flex flex-wrap items-center gap-2">
              {SOS_UNITS.map((unit) => {
                const active = selectedUnit === unit.code;
                return (
                  <button
                    key={unit.code}
                    type="button"
                    onClick={() => setSelectedUnit(unit.code)}
                    className={clsx(
                      'inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all border',
                      active
                        ? 'bg-white text-rose-900 border-white shadow-md scale-[1.01]'
                        : 'bg-white/10 text-rose-100 border-white/15 hover:bg-white/20',
                    )}
                  >
                    {unit.icon}
                    <span>{unit.label}</span>
                  </button>
                );
              })}
            </div>

            {/* Optional quick symptom / location note */}
            <div className="pt-1 max-w-lg">
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="Optional: Brief emergency note (e.g. Chest pain, high fever, breathing difficulty)..."
                className="w-full px-3.5 py-2 rounded-xl bg-black/25 border border-rose-400/30 text-xs text-white placeholder:text-rose-200/60 focus:outline-none focus:ring-2 focus:ring-white/40"
              />
            </div>
          </div>

          {/* 1-Click Trigger Button */}
          <div className="flex flex-col sm:flex-row lg:flex-col items-stretch sm:items-center lg:items-end gap-2.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => void handleDispatch()}
              disabled={isDispatching}
              className="relative group inline-flex items-center justify-center gap-3 px-6 py-4 rounded-2xl bg-gradient-to-r from-red-500 via-rose-500 to-red-600 hover:from-red-600 hover:to-rose-700 disabled:opacity-60 text-white font-black text-sm sm:text-base shadow-xl shadow-red-950/50 ring-2 ring-white/80 hover:scale-[1.02] active:scale-[0.99] transition-all cursor-pointer"
            >
              {isDispatching ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>Pinging Nearest Staff...</span>
                </>
              ) : (
                <>
                  <span className="relative flex h-3 w-3">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-white opacity-75" />
                    <span className="relative inline-flex rounded-full h-3 w-3 bg-white" />
                  </span>
                  <Siren className="h-5 w-5" />
                  <span>TRIGGER 1-CLICK SOS</span>
                </>
              )}
            </button>
            <span className="text-[11px] text-rose-200/90 text-center lg:text-right font-medium flex items-center justify-center lg:justify-end gap-1.5">
              <Radio className="h-3.5 w-3.5 text-rose-300 animate-pulse" />
              Auto-matches closest verified clinician via GPS
            </span>
          </div>
        </div>
      </section>

      {/* SOS Dispatch Result Modal */}
      {sosResult ? (
        <div className="fixed inset-0 z-50 bg-ink-950/70 backdrop-blur-sm flex items-center justify-center p-4 animate-fade-in">
          <div className="bg-white rounded-3xl max-w-lg w-full overflow-hidden shadow-2xl border border-rose-200 animate-slide-up">
            <div className="bg-gradient-to-r from-rose-700 via-red-600 to-rose-700 text-white p-6 relative">
              <button
                type="button"
                onClick={() => setSosResult(null)}
                className="absolute top-4 right-4 p-1.5 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/20 text-[11px] font-extrabold uppercase tracking-wider mb-2">
                <ShieldAlert className="h-3.5 w-3.5" />
                Priority SOS Ping Dispatched
              </div>
              <h3 className="text-xl font-black">Emergency Response Activated</h3>
              <p className="text-xs text-rose-100 mt-1">
                Booking <span className="font-mono font-bold">#{sosResult.booking.bookingNumber}</span> ·{' '}
                {sosResult.pingedStaffCount} nearby clinician(s) alerted with high-priority SOS ping.
              </p>
            </div>

            <div className="p-6 space-y-5">
              {sosResult.dispatchedStaff ? (
                <div className="rounded-2xl bg-rose-50/70 border border-rose-200 p-4 space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <span className="inline-flex items-center gap-1 text-[10px] font-extrabold uppercase tracking-wider text-rose-700 bg-rose-100 px-2 py-0.5 rounded-md">
                        <CheckCircle2 className="h-3 w-3" />
                        Nearest Available Responder Matched
                      </span>
                      <h4 className="text-base font-extrabold text-ink-900 mt-1">
                        {sosResult.dispatchedStaff.fullName}
                      </h4>
                      <p className="text-xs text-ink-500 font-mono">
                        Staff ID: {sosResult.dispatchedStaff.staffCode}
                      </p>
                    </div>
                    <a
                      href={`tel:${sosResult.dispatchedStaff.phone}`}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition-colors"
                    >
                      <PhoneCall className="h-3.5 w-3.5" />
                      Call Now
                    </a>
                  </div>

                  <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-rose-200/70">
                    <div className="rounded-xl bg-white p-2.5 border border-rose-100 flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-rose-100 text-rose-700 flex items-center justify-center">
                        <Navigation className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-ink-400">Distance</p>
                        <p className="text-sm font-black text-ink-900">
                          {sosResult.dispatchedStaff.distanceKm} km away
                        </p>
                      </div>
                    </div>
                    <div className="rounded-xl bg-white p-2.5 border border-rose-100 flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-amber-100 text-amber-700 flex items-center justify-center">
                        <Clock className="h-4 w-4" />
                      </div>
                      <div>
                        <p className="text-[10px] font-bold uppercase text-ink-400">Priority ETA</p>
                        <p className="text-sm font-black text-ink-900">
                          ~{sosResult.dispatchedStaff.etaMinutes} mins
                        </p>
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-900">
                  Your Emergency SOS has been escalated to the 24/7 Rapid Dispatch Desk. The closest clinician is being routed to your location immediately.
                </div>
              )}

              <div className="flex items-center gap-2 text-xs text-ink-600 bg-ink-50 p-3 rounded-xl">
                <MapPin className="h-4 w-4 text-rose-600 flex-shrink-0" />
                <span className="truncate">
                  Dispatch Target:{' '}
                  <strong className="text-ink-900">
                    {sosResult.booking.address?.line1}, {sosResult.booking.address?.area}
                  </strong>
                </span>
              </div>

              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => setSosResult(null)}
                  className="px-4 py-2.5 rounded-xl text-xs font-bold text-ink-600 hover:bg-ink-100 transition-colors"
                >
                  Close
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const id = sosResult.booking.id;
                    setSosResult(null);
                    navigate(`/my-bookings/${id}`);
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold shadow-md transition-colors"
                >
                  <span>Track Live on Radar Map</span>
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
