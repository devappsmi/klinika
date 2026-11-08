import { describe, expect, it } from 'vitest';
import { areaPath, barRects, deltaParts, greetingPeriod, hasSignal, hourIn, isFlat, linePath, owedSplit, sparkPoints, trendDelta } from '../utils/home-metrics';

describe('trendDelta', () => {
  // 15 days like the API sends: the last one is today, still running.
  const rising = [...Array(7).fill(100), ...Array(7).fill(150), 10];

  it('compares the last 7 completed days with the 7 before, and drops today', () => {
    const d = trendDelta(rising)!;
    expect(d.days).toBe(7);
    expect(d.pct).toBeCloseTo(50, 5); // 7 × 150 against 7 × 100; today's 10 does not count
  });

  it('reports a fall as a negative change', () => {
    expect(trendDelta([...Array(7).fill(200), ...Array(7).fill(100), 0])!.pct).toBeCloseTo(-50, 5);
  });

  it('a steady clinic that is closed on Sundays is not shown as moving, whatever the weekday today is', () => {
    // 100 visits Monday to Saturday, none on Sunday: every week sums to 600.
    const week = [100, 100, 100, 100, 100, 100, 0]; // Mon..Sun
    for (let todayIndex = 0; todayIndex < 7; todayIndex++) {
      const days: number[] = [];
      for (let i = 14; i >= 0; i--) days.push(week[(((todayIndex - i) % 7) + 7) % 7]!);
      expect(trendDelta(days)!.pct, `today is weekday ${todayIndex}`).toBe(0);
    }
  });

  it('says nothing with fewer than two completed weeks (14 values is one day short)', () => {
    expect(trendDelta(Array(14).fill(5))).toBeUndefined();
    expect(trendDelta(Array(15).fill(5))).toBeDefined();
    expect(trendDelta([1, 2, 3, 4, 5])).toBeUndefined();
    expect(trendDelta([])).toBeUndefined();
  });

  it('says nothing when the earlier week is zero or the recent week is negative', () => {
    expect(trendDelta([...Array(7).fill(0), ...Array(7).fill(5), 1])).toBeUndefined();
    expect(trendDelta([...Array(7).fill(10), ...Array(7).fill(-5), 1])).toBeUndefined();
  });

  it('a flat series is a change of zero; a recent week of zero is a fall of 100 %', () => {
    expect(trendDelta(Array(15).fill(8))!.pct).toBe(0);
    expect(trendDelta([...Array(7).fill(4), ...Array(7).fill(0), 9])!.pct).toBe(-100);
  });

  it('uses at most the last 14 completed days', () => {
    expect(trendDelta([...Array(30).fill(1), ...Array(7).fill(2), ...Array(7).fill(4), 0])!.pct).toBeCloseTo(100, 5);
  });
});

describe('deltaParts', () => {
  it('a rise is good and a fall is bad by default', () => {
    expect(deltaParts(18.24)).toEqual({ rounded: 18.2, direction: 'up', tone: 'good' });
    expect(deltaParts(-3.06)).toEqual({ rounded: -3.1, direction: 'down', tone: 'bad' });
  });

  it('goodWhen "down" turns it around (a fall in something to avoid is good news)', () => {
    expect(deltaParts(5, 'down').tone).toBe('bad');
    expect(deltaParts(-5, 'down').tone).toBe('good');
  });

  it('a change that rounds to zero is flat, never coloured, whichever side it came from', () => {
    expect(deltaParts(0.04)).toEqual({ rounded: 0, direction: 'flat', tone: 'flat' });
    expect(deltaParts(-0.04).direction).toBe('flat');
    expect(deltaParts(0).tone).toBe('flat');
  });
});

describe('owedSplit', () => {
  it('splits between patients and payers and the shares add up to 100', () => {
    expect(owedSplit(2310000, 5460000)).toEqual({ patient: 2310000, payer: 5460000, total: 7770000, patientPct: 30, payerPct: 70 });
    const odd = owedSplit(1, 2); // 33.3 % and 66.7 % round to 33 and 67
    expect(odd.patientPct + odd.payerPct).toBe(100);
  });

  it('nothing owed gives zero shares, not NaN', () => {
    expect(owedSplit(0, 0)).toEqual({ patient: 0, payer: 0, total: 0, patientPct: 0, payerPct: 0 });
  });

  it('a negative side (an overpayment) counts as zero and never pushes the other past 100 %', () => {
    expect(owedSplit(-500, 800)).toEqual({ patient: 0, payer: 800, total: 800, patientPct: 0, payerPct: 100 });
    expect(owedSplit(900, -1)).toMatchObject({ patientPct: 100, payerPct: 0 });
  });

  it('one side only', () => {
    expect(owedSplit(10, 0)).toMatchObject({ patientPct: 100, payerPct: 0 });
  });
});

describe('sparkline geometry', () => {
  it('scales between the min and the max and keeps the first and last points on the edges', () => {
    const pts = sparkPoints([0, 5, 10], 100, 32, 2);
    expect(pts[0]).toEqual({ x: 0, y: 30 });
    expect(pts[2]).toEqual({ x: 100, y: 2 });
  });

  it('a flat series sits mid-height; one value sits mid-width; nothing gives nothing', () => {
    expect(sparkPoints([4, 4, 4], 100, 32).every((p) => p.y === 16)).toBe(true);
    expect(sparkPoints([7], 100, 32)[0]!.x).toBe(50);
    expect(sparkPoints([], 100, 32)).toEqual([]);
  });

  it('draws a line, and an area closed along the bottom edge', () => {
    const pts = sparkPoints([1, 2], 10, 10, 0);
    expect(linePath(pts)).toBe('M0,10L10,0');
    expect(areaPath(pts, 10)).toBe('M0,10L10,0L10,10L0,10Z');
    expect(areaPath([], 10)).toBe('');
  });

  it('columns stand on the baseline; a positive value is never invisible; zeros have no height', () => {
    const bars = barRects([0, 1, 100], 90, 30, 0);
    expect(bars.map((b) => b.h)).toEqual([0, 2, 30]);
    expect(bars.every((b) => b.y + b.h === 30)).toBe(true);
    expect(barRects([0, 0], 10, 10).every((b) => b.h === 0)).toBe(true);
    expect(barRects([], 10, 10)).toEqual([]);
  });
});

describe('what is worth drawing', () => {
  it('a series with only zeros has no signal; any other value is signal', () => {
    expect(hasSignal([0, 0, 0])).toBe(false);
    expect(hasSignal([])).toBe(false);
    expect(hasSignal([0, 3, 0])).toBe(true);
    expect(hasSignal([0, -2])).toBe(true);
  });

  it('a flat series is one whose values are all the same', () => {
    expect(isFlat([5, 5, 5])).toBe(true);
    expect(isFlat([0, 0])).toBe(true);
    expect(isFlat([1, 2])).toBe(false);
    expect(isFlat([])).toBe(true);
  });
});

describe('greeting', () => {
  it('splits the day at noon and at 18:00', () => {
    expect([0, 5, 11].map(greetingPeriod)).toEqual(['morning', 'morning', 'morning']);
    expect([12, 15, 17].map(greetingPeriod)).toEqual(['afternoon', 'afternoon', 'afternoon']);
    expect([18, 21, 23].map(greetingPeriod)).toEqual(['evening', 'evening', 'evening']);
  });

  it('reads the hour on the clinic clock, whatever the zone of the server or the browser', () => {
    const now = new Date('2026-11-08T02:30:00Z');
    expect(hourIn('Asia/Jakarta', now)).toBe(9); // UTC+7
    expect(hourIn('UTC', now)).toBe(2);
    expect(hourIn('America/Los_Angeles', now)).toBe(18); // UTC-8 in November: the evening before
    expect(greetingPeriod(hourIn('Asia/Jakarta', now))).toBe('morning');
    expect(greetingPeriod(hourIn('America/Los_Angeles', now))).toBe('evening');
  });

  it('shows midnight as hour 0, not 24', () => {
    expect(hourIn('UTC', new Date('2026-11-08T00:05:00Z'))).toBe(0);
  });

  it('falls back to the browser hour for a zone it does not know', () => {
    const now = new Date('2026-11-08T10:00:00Z');
    expect(hourIn('Not/AZone', now)).toBe(now.getHours());
  });
});
