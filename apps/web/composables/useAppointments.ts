import type { ApiError } from '~/composables/useApi';

/** Doctor schedules and appointments (FR-APT-001…004, 006, 010) — shapes returned by the API. */
export type AppointmentStatus = 'booked' | 'confirmed' | 'checked_in' | 'cancelled' | 'no_show';
export type AppointmentDisplayStatus = AppointmentStatus | 'in_consultation' | 'completed';
export type AppointmentChannel = 'desk' | 'phone' | 'online' | 'other';
export const APPOINTMENT_CHANNELS: AppointmentChannel[] = ['desk', 'phone', 'online', 'other'];

export const APPOINTMENT_STATUS_COLOR: Record<AppointmentDisplayStatus, string> = {
  booked: 'info',
  confirmed: 'primary',
  checked_in: 'success',
  in_consultation: 'warning',
  completed: 'secondary',
  cancelled: 'grey',
  no_show: 'error',
};

export interface Slot {
  sessionId: string;
  practitionerUserId: string;
  startsAt: string;
  endsAt: string;
  capacity: number;
  booked: number;
  available: number;
  blocked: boolean;
  /** The practitioner has another appointment overlapping this slot. */
  busy: boolean;
  past: boolean;
  beyondHorizon: boolean;
  bookable: boolean;
}
export interface SlotsResponse { siteId: string; timezone: string; today: string; from: string; to: string; horizonDays: number; slots: Slot[] }

export interface AppointmentPatient { id: string; mrn: string; displayName: string; phone: string | null; identityIncomplete?: boolean }
export interface Appointment {
  id: string;
  siteId: string;
  patientId: string;
  practitionerUserId: string;
  sessionId: string;
  startsAt: string;
  endsAt: string;
  seat: number;
  status: AppointmentStatus;
  displayStatus: AppointmentDisplayStatus;
  reason: string | null;
  channel: AppointmentChannel;
  changeReason: string | null;
  rescheduleCount: number;
  cancelReason: string | null;
  rowVersion: number;
  patient: AppointmentPatient | null;
  practitionerName: string;
  ticket: { label: string; status: string; encounterId: string | null } | null;
  encounterStatus: string | null;
  onLeave: boolean;
}
export interface AppointmentList { siteId: string; timezone: string; today: string; date: string | null; appointments: Appointment[] }
export interface AppointmentEvent {
  id: string;
  kind: 'booked' | 'rescheduled' | 'reason_changed' | 'confirmed' | 'checked_in' | 'cancelled' | 'no_show';
  fromStartsAt: string | null;
  toStartsAt: string | null;
  reason: string | null;
  actorName: string | null;
  at: string;
}

export interface ScheduleSession {
  id: string;
  practitionerUserId: string;
  practitionerName: string;
  weekday: number | null;
  onDate: string | null;
  startTime: string;
  endTime: string;
  slotMinutes: number;
  capacity: number;
  validFrom: string;
  validTo: string | null;
  note: string | null;
  active: boolean;
  ended: boolean;
}
export interface ScheduleBlock {
  id: string;
  practitionerUserId: string;
  practitionerName: string;
  startsAt: string;
  endsAt: string;
  kind: 'leave' | 'other';
  reason: string;
}
export interface ScheduleView { siteId: string; today: string; sessions: ScheduleSession[]; blocks: ScheduleBlock[] }

/** ISO weekday (1 = Monday) in the user's language: 2024-01-01 was a Monday. */
export function weekdayName(locale: string, iso: number, style: 'long' | 'short' = 'long'): string {
  return new Intl.DateTimeFormat(locale, { weekday: style, timeZone: 'UTC' }).format(new Date(Date.UTC(2024, 0, iso)));
}

/** YYYY-MM-DD plus n days (calendar arithmetic). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "08:00:00" → "08:00". */
export const hhmm = (t: string) => t.slice(0, 5);

/** Errors of the appointments API in the user's language, with the clinical catalogue as fallback. */
export function useAppointmentErrors() {
  const { t, te } = useI18n();
  const clinical = useClinicalErrors();
  return (e: unknown): string => {
    const err = (e ?? {}) as ApiError & Record<string, unknown>;
    if (err.code && te(`appointments.errors.${err.code}`)) return t(`appointments.errors.${err.code}`, { days: String(err.horizonDays ?? '') });
    return clinical(e);
  };
}
