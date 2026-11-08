/**
 * Pure helpers for the Home dashboard: the change figure on a card and the geometry of the
 * small charts. No Vue, no browser: tested in test/home-metrics.spec.ts.
 */

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/** Two whole weeks are compared, so every weekday weighs the same on both sides. */
export const DELTA_DAYS = 7;

/**
 * Change of the last 7 completed days against the 7 before them, in percent. The final value is
 * today, which is still running, so it is left out (a half-day would read as a fall); that makes
 * 15 values the minimum. Seven against seven matters: a window that is not a whole number of weeks
 * over-counts some weekdays, and a clinic that is closed on Sunday would see "down 17 %" every Saturday
 * for nothing. Nothing is claimed with fewer days, when the earlier week sums to zero or less, or
 * when the recent week is negative (net invoiced can be after voids): a percentage of that means nothing.
 */
export function trendDelta(values: number[]): { pct: number; days: number } | undefined {
  const done = values.slice(0, -1);
  if (done.length < 2 * DELTA_DAYS) return undefined;
  const current = sum(done.slice(-DELTA_DAYS));
  const before = sum(done.slice(-2 * DELTA_DAYS, -DELTA_DAYS));
  if (before <= 0 || current < 0) return undefined;
  return { pct: ((current - before) / before) * 100, days: DELTA_DAYS };
}

/**
 * What the change badge shows: the change rounded to one decimal, its direction (a change that
 * rounds to zero is "flat"), and whether it is good news. `goodWhen` says which way is good.
 */
export function deltaParts(pct: number, goodWhen: 'up' | 'down' = 'up'): { rounded: number; direction: 'up' | 'down' | 'flat'; tone: 'good' | 'bad' | 'flat' } {
  const rounded = Math.round(pct * 10) / 10;
  const direction = rounded === 0 ? 'flat' : rounded > 0 ? 'up' : 'down';
  return { rounded, direction, tone: direction === 'flat' ? 'flat' : direction === goodWhen ? 'good' : 'bad' };
}

/**
 * What finalized invoices still have outstanding, split between the patients and the payers.
 * A negative side (an overpayment) counts as zero. The two shares always add up to 100 when
 * anything is owed, and are both 0 when nothing is.
 */
export function owedSplit(patientMinor: number, payerMinor: number): { patient: number; payer: number; total: number; patientPct: number; payerPct: number } {
  const patient = Math.max(0, patientMinor);
  const payer = Math.max(0, payerMinor);
  const total = patient + payer;
  const patientPct = total > 0 ? Math.round((patient / total) * 100) : 0;
  return { patient, payer, total, patientPct, payerPct: total > 0 ? 100 - patientPct : 0 };
}

/** Is there anything to draw: at least one value that is not zero. */
export const hasSignal = (values: number[]) => values.some((v) => v !== 0);

/** Every value the same: a straight line says nothing, and a filled area under it is a slab. */
export const isFlat = (values: number[]) => values.every((v) => v === values[0]);

export interface Pt {
  x: number;
  y: number;
}

/** Values to points in a w × h box, scaled between their own min and max (a flat series sits mid-height). */
export function sparkPoints(values: number[], w: number, h: number, pad = 2): Pt[] {
  const n = values.length;
  if (!n) return [];
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const inner = h - 2 * pad;
  return values.map((v, i) => ({
    x: n === 1 ? w / 2 : (w * i) / (n - 1),
    y: hi === lo ? h / 2 : pad + inner * (1 - (v - lo) / (hi - lo)),
  }));
}

const fmt = (n: number) => Number(n.toFixed(2)).toString();

export const linePath = (pts: Pt[]) => pts.map((p, i) => `${i ? 'L' : 'M'}${fmt(p.x)},${fmt(p.y)}`).join('');

/** The line closed down to the bottom edge, for a soft fill. */
export function areaPath(pts: Pt[], h: number): string {
  if (!pts.length) return '';
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  return `${linePath(pts)}L${fmt(last.x)},${fmt(h)}L${fmt(first.x)},${fmt(h)}Z`;
}

/** Columns from a zero baseline; a value above zero is always at least 2 units tall, so it stays visible. */
export function barRects(values: number[], w: number, h: number, gap = 3): { x: number; y: number; w: number; h: number }[] {
  const n = values.length;
  if (!n) return [];
  const hi = Math.max(...values, 0);
  const bw = Math.max(1, (w - gap * (n - 1)) / n);
  return values.map((v, i) => {
    const bh = hi <= 0 || v <= 0 ? 0 : Math.max(2, (v / hi) * h);
    return { x: i * (bw + gap), y: h - bh, w: bw, h: bh };
  });
}

/**
 * The hour (0-23) it is now at a site, in the site's own time zone: the greeting follows the clinic's
 * clock, not the server's or the browser's. Falls back to the browser's hour for a zone this runtime
 * does not know.
 */
export function hourIn(timeZone: string, now: Date = new Date()): number {
  try {
    return Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone }).format(now));
  } catch {
    return now.getHours();
  }
}

/** Which greeting fits an hour: before noon, until 18:00, then evening. */
export function greetingPeriod(hour: number): 'morning' | 'afternoon' | 'evening' {
  if (hour < 12) return 'morning';
  if (hour < 18) return 'afternoon';
  return 'evening';
}
