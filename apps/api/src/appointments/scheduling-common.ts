import { sql } from 'drizzle-orm';
import type { Tx } from '../db/tenant-db.js';

/** One bookable slot of a practitioner's schedule (FR-APT-001/002). */
export interface Slot {
  sessionId: string;
  practitionerUserId: string;
  startsAt: Date;
  endsAt: Date;
  capacity: number;
  /** Live bookings in this slot (booked, confirmed, checked in). */
  booked: number;
  /** The practitioner is on leave / unavailable for (part of) the slot. */
  blocked: boolean;
  /** The practitioner has a live appointment of another session overlapping this slot. */
  busy: boolean;
}

export const LIVE = ['booked', 'confirmed', 'checked_in'] as const;
export const OPEN = ['booked', 'confirmed'] as const;

/**
 * The slots of a site's schedule between two site-local dates (inclusive), computed in SQL so
 * local times become instants in the site's time zone (BR-013; daylight saving included).
 * `excludeAppointmentId` leaves one appointment out of the counts (rescheduling it).
 */
export async function slotsFor(
  tx: Tx,
  q: { siteId: string; timezone: string; from: string; to: string; practitionerUserId?: string; excludeAppointmentId?: string },
): Promise<Slot[]> {
  const r = await tx.execute<{ session_id: string; practitioner_user_id: string; starts_at: string | Date; ends_at: string | Date; capacity: number; booked: number; blocked: boolean; busy: boolean }>(sql`
    with days as (
      select d::date as day from generate_series(${q.from}::date, ${q.to}::date, interval '1 day') d
    ), sess as (
      select s.id, s.practitioner_user_id, s.capacity, s.slot_minutes, s.start_time, s.end_time, days.day
        from schedule_session s join days on
             s.active and s.site_id = ${q.siteId}::uuid
         and (${q.practitionerUserId ?? null}::uuid is null or s.practitioner_user_id = ${q.practitionerUserId ?? null}::uuid)
         and ((s.weekday = extract(isodow from days.day) and s.valid_from <= days.day and (s.valid_to is null or days.day <= s.valid_to))
              or s.on_date = days.day)
    ), slots as (
      select sess.id as session_id, sess.practitioner_user_id, sess.capacity,
             gs as starts_at, gs + make_interval(mins => sess.slot_minutes) as ends_at
        from sess, lateral generate_series(
               (sess.day + sess.start_time) at time zone ${q.timezone},
               (sess.day + sess.end_time) at time zone ${q.timezone} - make_interval(mins => sess.slot_minutes),
               make_interval(mins => sess.slot_minutes)) gs
    )
    select sl.session_id, sl.practitioner_user_id, sl.starts_at, sl.ends_at, sl.capacity,
           (select count(*) from appointment a
             where a.practitioner_user_id = sl.practitioner_user_id and a.starts_at = sl.starts_at
               and a.status in ('booked', 'confirmed', 'checked_in')
               and (${q.excludeAppointmentId ?? null}::uuid is null or a.id <> ${q.excludeAppointmentId ?? null}::uuid))::int as booked,
           exists (select 1 from schedule_block b
                    where b.practitioner_user_id = sl.practitioner_user_id and b.cancelled_at is null
                      and tstzrange(b.starts_at, b.ends_at, '[)') && tstzrange(sl.starts_at, sl.ends_at, '[)')) as blocked,
           exists (select 1 from appointment a
                    where a.practitioner_user_id = sl.practitioner_user_id and a.session_id <> sl.session_id
                      and a.status in ('booked', 'confirmed', 'checked_in')
                      and (${q.excludeAppointmentId ?? null}::uuid is null or a.id <> ${q.excludeAppointmentId ?? null}::uuid)
                      and tstzrange(a.starts_at, a.ends_at, '[)') && tstzrange(sl.starts_at, sl.ends_at, '[)')) as busy
      from slots sl
     order by sl.starts_at, sl.practitioner_user_id`);
  return r.rows.map((x) => ({ sessionId: x.session_id, practitionerUserId: x.practitioner_user_id, startsAt: new Date(x.starts_at), endsAt: new Date(x.ends_at), capacity: Number(x.capacity), booked: Number(x.booked), blocked: x.blocked, busy: x.busy }));
}

/** YYYY-MM-DD plus n days (calendar arithmetic, no time zone involved). */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** Days between two YYYY-MM-DD dates (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/** "08:00" / "08:00:00" → minutes since midnight. */
export function minuteOf(t: string): number {
  const [h, m] = t.split(':').map(Number);
  return h! * 60 + m!;
}
