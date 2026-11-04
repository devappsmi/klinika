/**
 * A value axis that includes zero, with 3–5 round ticks (1, 2, 2.5 or 5 × 10ⁿ). An all-zero
 * series gets the baseline alone, drawn at the bottom where it belongs.
 */
export function niceScale(values: number[], opts: { integer?: boolean } = {}, target = 4): { min: number; max: number; ticks: number[] } {
  let lo = Math.min(0, ...values);
  let hi = Math.max(0, ...values);
  // Nothing to scale: just the baseline.
  if (lo === hi) return { min: 0, max: 1, ticks: [0] };
  const raw = (hi - lo) / target;
  const mag = 10 ** Math.floor(Math.log10(raw));
  // Counts step by whole numbers: no 0.25 visits, no 2.5.
  const steps = [1, 2, 2.5, 5, 10].map((m) => m * mag).filter((x) => !opts.integer || (x >= 1 && Number.isInteger(x)));
  const step = steps.find((x) => x >= raw) ?? Math.max(opts.integer ? 1 : 0, 10 * mag);
  lo = Math.floor(lo / step) * step;
  hi = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = lo; v <= hi + step / 2; v += step) ticks.push(Math.round(v / step) * step);
  return { min: lo, max: hi, ticks };
}

/**
 * Which of n ordered positions get an axis label: evenly spaced, the last one always — and when
 * the last falls too close to the previous label, it takes that label's place instead of crowding it.
 */
export function labelIndices(n: number, maxLabels: number): Set<number> {
  const every = Math.max(1, Math.ceil(n / Math.max(1, maxLabels)));
  const out: number[] = [];
  for (let i = 0; i < n; i += every) out.push(i);
  const last = n - 1;
  if (n > 0 && out.at(-1) !== last) {
    if (out.length > 1 && last - out.at(-1)! < every * 0.75) out[out.length - 1] = last;
    else out.push(last);
  }
  return new Set(out);
}
