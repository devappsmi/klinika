import { z } from 'zod';

/**
 * A real calendar day, YYYY-MM-DD, between 2000 and 2100 — "2027-02-30" is refused here, not
 * by PostgreSQL as an HTTP 500 (EX-011).
 */
export const CalendarDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD').refine((s) => {
  const d = new Date(`${s}T00:00:00Z`);
  const y = Number(s.slice(0, 4));
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && y >= 2000 && y <= 2100;
}, 'a real date between 2000 and 2100');

/**
 * An instant with its offset ("2026-10-28T09:00:00+07:00" or "…Z"). A local time without an
 * offset would be read in the server's zone, which is no zone the clinic chose (BR-013).
 */
export const Instant = z.string().datetime({ offset: true }).transform((s) => new Date(s));
