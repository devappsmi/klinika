import { describe, expect, it } from 'vitest';
import { areaPath, barRects, hasSignal, isFlat, linePath, sparkPoints, trendDelta } from '../utils/home-metrics';

describe('trendDelta', () => {
  // 14 days like the API sends: the last one is today, still running.
  const rising = [...Array(7).fill(100), ...Array(6).fill(150), 10];

  it('compares the last completed days with the same number before, and drops today', () => {
    const d = trendDelta(rising)!;
    expect(d.days).toBe(6);
    expect(d.pct).toBeCloseTo(50, 5); // 6 × 150 against 6 × 100; today's 10 does not count
  });

  it('reports a fall as a negative change', () => {
    const d = trendDelta([...Array(7).fill(200), ...Array(6).fill(100), 0])!;
    expect(d.pct).toBeCloseTo(-50, 5);
  });

  it('says nothing when the earlier days are zero, or there are too few days', () => {
    expect(trendDelta([...Array(7).fill(0), ...Array(6).fill(5), 1])).toBeUndefined();
    expect(trendDelta([1, 2, 3, 4, 5])).toBeUndefined();
    expect(trendDelta([])).toBeUndefined();
  });

  it('uses at most 7 days each side', () => {
    expect(trendDelta(Array(40).fill(1))!.days).toBe(7);
  });

  it('a flat series is a change of zero', () => {
    expect(trendDelta(Array(14).fill(8))!.pct).toBe(0);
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
