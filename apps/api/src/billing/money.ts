/**
 * Money arithmetic (BR-014). Amounts are integer MINOR units of the invoice currency, at the
 * decimals the clinic configured (USD 2 → cents; IDR billed in whole rupiah → 0). Quantities
 * have at most 3 decimals. All
 * intermediate maths is BigInt; rounding is half away from zero, once per line, so the
 * invoice total is exactly the sum of its lines and reconcilable (BR-018).
 */

/** Integer division rounding half away from zero. */
function divRound(n: bigint, d: bigint): bigint {
  const neg = (n < 0n) !== (d < 0n);
  const a = n < 0n ? -n : n;
  const b = d < 0n ? -d : d;
  const q = (a * 2n + b) / (b * 2n);
  return neg ? -q : q;
}

/** Largest quantity on a line (a prescription may ask for up to this much). */
export const MAX_QUANTITY = 1_000_000;
/** Largest line amount before tax, in minor units: invoice totals stay exact integers in JS. */
export const MAX_LINE_MINOR = 1_000_000_000_000;

/** A line whose quantity × price is beyond MAX_LINE_MINOR. */
export class AmountTooLargeError extends Error {
  constructor() {
    super('line amount out of range');
  }
}

/** "1.5" / 1.5 → 1500 (thousandths). Refuses more than 3 decimals or non-positive values. */
export function quantityMilli(q: string | number): bigint {
  const s = typeof q === 'number' ? q.toString() : q.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(s)) throw new Error(`invalid quantity ${s}`);
  const [whole, frac = ''] = s.split('.');
  const milli = BigInt(whole!) * 1000n + BigInt((frac + '000').slice(0, 3));
  if (milli <= 0n) throw new Error('quantity must be positive');
  if (milli > BigInt(MAX_QUANTITY) * 1000n) throw new Error('quantity too large');
  return milli;
}

export interface LineAmounts {
  netMinor: number;
  taxMinor: number;
  totalMinor: number;
}

/**
 * One invoice line.
 *  exclusive tax: net = qty × price, tax = net × rate, total = net + tax
 *  inclusive tax: total = qty × price, tax = total × rate / (1 + rate), net = total − tax
 * `rateBp` is basis points (11% = 1100).
 */
export function lineAmounts(quantity: string | number, unitPriceMinor: number, rateBp: number, inclusive: boolean): LineAmounts {
  if (!Number.isSafeInteger(unitPriceMinor) || unitPriceMinor < 0) throw new Error('invalid price');
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10_000) throw new Error('invalid tax rate');
  const gross = divRound(quantityMilli(quantity) * BigInt(unitPriceMinor), 1000n);
  if (gross > BigInt(MAX_LINE_MINOR)) throw new AmountTooLargeError();
  const rate = BigInt(rateBp);
  let net: bigint;
  let tax: bigint;
  if (inclusive) {
    tax = divRound(gross * rate, 10_000n + rate);
    net = gross - tax;
  } else {
    net = gross;
    tax = divRound(net * rate, 10_000n);
  }
  const total = net + tax;
  return { netMinor: Number(net), taxMinor: Number(tax), totalMinor: Number(total) };
}

/** lineAmounts, or null when the line is too large to bill. */
export function safeLineAmounts(quantity: string | number, unitPriceMinor: number, rateBp: number, inclusive: boolean): LineAmounts | null {
  try {
    return lineAmounts(quantity, unitPriceMinor, rateBp, inclusive);
  } catch (e) {
    if (e instanceof AmountTooLargeError) return null;
    throw e;
  }
}

/** 11 → 1100 basis points; refuses more than two decimals. */
export function percentToBp(percent: number): number {
  const bp = Math.round(percent * 100);
  if (Math.abs(bp - percent * 100) > 1e-6 || bp < 0 || bp > 10_000) throw new Error('invalid percent');
  return bp;
}
