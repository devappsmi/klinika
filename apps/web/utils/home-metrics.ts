/**
 * Pure helpers for the Home dashboard: the change figure on a card and the geometry of the
 * small charts. No Vue, no browser: tested in test/home-metrics.spec.ts.
 */

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);

/**
 * Change of the last completed days against the same number of days before them, in percent.
 * The final value is today, which is still running, so it is left out: a half-day would read as
 * a fall. Up to 7 days are compared (6 against 6 with the 14-day trend the API sends). Nothing
 * is claimed when fewer than 3 days can be compared or when the earlier days sum to zero.
 */
export function trendDelta(values: number[]): { pct: number; days: number } | undefined {
  const done = values.slice(0, -1);
  const days = Math.min(7, Math.floor(done.length / 2));
  if (days < 3) return undefined;
  const current = sum(done.slice(-days));
  const before = sum(done.slice(-2 * days, -days));
  if (before <= 0) return undefined;
  return { pct: ((current - before) / before) * 100, days };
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
