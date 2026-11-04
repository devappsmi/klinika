import { describe, expect, it } from 'vitest';
import { labelIndices, niceScale } from '../utils/chart-scale';
import { addDays, presetRange } from '../composables/useReports';

describe('chart axes (reports & dashboard)', () => {
  it('a value axis includes zero and steps by round numbers', () => {
    expect(niceScale([13880, -2220])).toEqual({ min: -5000, max: 15000, ticks: [-5000, 0, 5000, 10000, 15000] });
    expect(niceScale([23, 41], { integer: true })).toEqual({ min: 0, max: 60, ticks: [0, 20, 40, 60] });
  });

  it('counts step by whole numbers; nothing to show is the baseline alone', () => {
    expect(niceScale([0, 1, 0], { integer: true }).ticks).toEqual([0, 1]);
    expect(niceScale([3, 7, 2], { integer: true }).ticks).toEqual([0, 2, 4, 6, 8]);
    expect(niceScale([0, 0])).toEqual({ min: 0, max: 1, ticks: [0] });
  });

  it('axis labels are spaced evenly; the last day is always labelled and never crowds its neighbour', () => {
    expect([...labelIndices(14, 7)]).toEqual([0, 2, 4, 6, 8, 10, 13]);
    expect([...labelIndices(30, 10)]).toEqual([0, 3, 6, 9, 12, 15, 18, 21, 24, 29]);
    expect([...labelIndices(5, 20)]).toEqual([0, 1, 2, 3, 4]);
    expect([...labelIndices(0, 5)]).toEqual([]);
  });
});

describe('report periods', () => {
  it('presets are calendar days of the clinic', () => {
    const today = '2026-03-01';
    expect(presetRange('today', today)).toEqual({ from: today, to: today });
    expect(presetRange('yesterday', today)).toEqual({ from: '2026-02-28', to: '2026-02-28' });
    expect(presetRange('last7', today)).toEqual({ from: '2026-02-23', to: today });
    expect(presetRange('thisMonth', today)).toEqual({ from: '2026-03-01', to: today });
    expect(presetRange('lastMonth', today)).toEqual({ from: '2026-02-01', to: '2026-02-28' });
    expect(presetRange('last30', '2026-10-25')).toEqual({ from: '2026-09-26', to: '2026-10-25' });
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
});
