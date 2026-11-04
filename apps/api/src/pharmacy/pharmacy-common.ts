import { BadRequestException, ConflictException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { pgCode } from '../db/pg-errors.js';
import type { Tx } from '../db/tenant-db.js';
import { pgConstraint } from '../clinical/clinical-common.js';

/** Largest quantity on one document line (receipt, dispensing, adjustment) — the SQL checks agree. */
export const MAX_LINE_QTY = 1_000_000n * 1000n;

/** "12.5" → 12500n (thousandths). Signs and zero allowed; at most 3 decimals. */
export function milli(v: string | number): bigint {
  const s = typeof v === 'number' ? v.toString() : v.trim();
  const m = /^(-)?(\d+)(?:\.(\d{1,3}))?$/.exec(s);
  if (!m) throw new Error(`invalid quantity ${s}`);
  const q = BigInt(m[2]!) * 1000n + BigInt(((m[3] ?? '') + '000').slice(0, 3));
  return m[1] ? -q : q;
}

/** 12500n → "12.5" (numeric text PostgreSQL accepts). */
export function fromMilli(q: bigint): string {
  const neg = q < 0n;
  const a = neg ? -q : q;
  const whole = a / 1000n;
  const frac = (a % 1000n).toString().padStart(3, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole}${frac ? `.${frac}` : ''}`;
}

/** A numeric column read back ("10.000") as a JSON number for display; arithmetic stays in milli / SQL. */
export const qn = (v: string | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));

const quantityText = (v: string | number) => (typeof v === 'number' ? v.toString() : v.trim());

/** A positive quantity, at most 3 decimals, up to 1 000 000 — normalized to numeric text. */
export const PositiveQuantity = z.union([z.number(), z.string()]).transform((v, c) => {
  try {
    const q = milli(quantityText(v));
    if (q <= 0n || q > MAX_LINE_QTY) throw new Error('range');
    return fromMilli(q);
  } catch {
    c.addIssue({ code: 'custom', message: 'a positive quantity up to 1000000 with at most 3 decimals' });
    return z.NEVER;
  }
});

/** Zero or more (a counted or system quantity). */
export const CountQuantity = z.union([z.number(), z.string()]).transform((v, c) => {
  try {
    const q = milli(quantityText(v));
    if (q < 0n || q > 100_000_000n * 1000n) throw new Error('range');
    return fromMilli(q);
  } catch {
    c.addIssue({ code: 'custom', message: 'a quantity of zero or more with at most 3 decimals' });
    return z.NEVER;
  }
});

/** A change of stock: non-zero, either sign. */
export const SignedQuantity = z.union([z.number(), z.string()]).transform((v, c) => {
  try {
    const q = milli(quantityText(v));
    if (q === 0n || q > MAX_LINE_QTY || q < -MAX_LINE_QTY) throw new Error('range');
    return fromMilli(q);
  } catch {
    c.addIssue({ code: 'custom', message: 'a non-zero quantity up to ±1000000 with at most 3 decimals' });
    return z.NEVER;
  }
});

export const Reason = z.string().trim().min(3).max(500);
export const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

/** "DSP-000042" — per-clinic counters, like prescription numbers. */
export const docNumber = (prefix: string, n: number) => `${prefix}-${String(n).padStart(6, '0')}`;

/** The site's calendar day, judged by the database (the same rule its guards use). */
export async function siteToday(tx: Tx, siteId: string): Promise<{ today: string; timezone: string }> {
  const r = await tx.execute<{ today: string; tz: string }>(sql`select app.site_today(${siteId}::uuid)::text as today, app.site_timezone(${siteId}::uuid) as tz`);
  return { today: r.rows[0]!.today, timezone: r.rows[0]!.tz };
}

/**
 * A replayed request (same client request id) returns what the first one did — a double click
 * or a retry after a dropped connection never receives or dispenses twice. A request id reused
 * for a DIFFERENT request is refused.
 */
export function reused(): ConflictException {
  return new ConflictException({ code: 'REQUEST_ID_REUSED', message: 'This request id was already used for a different request' });
}

/** Runs `run`; if a concurrent request with the same id won the race, answers with `replay`. */
export async function onceByRequest<T>(run: () => Promise<T>, replay: () => Promise<T | undefined>, constraint: string): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (pgCode(e) === '23505' && pgConstraint(e) === constraint) {
      const again = await replay();
      if (again !== undefined) return again;
    }
    throw e;
  }
}

/** Per prescription line: prescribed, dispensed so far, what remains — computed in SQL (exact). */
export interface ItemDispenseState {
  itemId: string;
  prescriptionId: string;
  prescribed: string | null;
  dispensed: string;
  remaining: string;
  open: boolean;
}

export async function itemStates(tx: Tx, prescriptionIds: string[]): Promise<ItemDispenseState[]> {
  if (!prescriptionIds.length) return [];
  const r = await tx.execute<{ item_id: string; prescription_id: string; prescribed: string | null; dispensed: string; remaining: string; open: boolean }>(sql`
    select i.id as item_id, i.prescription_id, i.quantity::text as prescribed, s.dispensed::text as dispensed,
           greatest(coalesce(i.quantity, 0) - s.dispensed, 0)::text as remaining,
           coalesce(i.quantity, 0) > s.dispensed as open
      from prescription_item i
      cross join lateral (select coalesce(sum(l.quantity), 0) as dispensed from dispense_line l where l.prescription_item_id = i.id) s
     where i.prescription_id in (${sql.join(prescriptionIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
  return r.rows.map((x) => ({ itemId: x.item_id, prescriptionId: x.prescription_id, prescribed: x.prescribed, dispensed: x.dispensed, remaining: x.remaining, open: x.open }));
}

/** Prescriptions whose rest was closed by the pharmacy (not dispensed), with the reason. */
export async function closedRemainders(tx: Tx, prescriptionIds: string[]): Promise<Map<string, string>> {
  if (!prescriptionIds.length) return new Map();
  const r = await tx.execute<{ prescription_id: string; close_reason: string }>(sql`
    select prescription_id, close_reason from dispense
     where closes_remainder and prescription_id in (${sql.join(prescriptionIds.map((id) => sql`${id}::uuid`), sql`, `)})`);
  return new Map(r.rows.map((x) => [x.prescription_id, x.close_reason]));
}

export type DispenseStatus = 'draft' | 'finalized' | 'partially_dispensed' | 'dispensed' | 'closed' | 'cancelled';

/**
 * BRD §7.1 prescription states, derived: Partially Dispensed while something remains, Dispensed
 * when everything was handed out (or the rest closed after handing out part), Closed when the
 * pharmacy closed it without dispensing anything.
 */
export function dispenseStatus(status: string, items: ItemDispenseState[], closed: boolean): DispenseStatus {
  if (status === 'draft') return 'draft';
  if (status === 'cancelled') return 'cancelled';
  const any = items.some((i) => milli(i.dispensed) > 0n);
  const allDone = items.length > 0 && items.every((i) => !i.open);
  if (allDone) return 'dispensed';
  if (closed) return any ? 'dispensed' : 'closed';
  return any ? 'partially_dispensed' : 'finalized';
}

/** The visit's prescription lines still waiting for the pharmacy (finalized, open, not closed). */
export async function pendingDispenseCount(tx: Tx, encounterId: string): Promise<number> {
  const r = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n
      from prescription_item i join prescription rx on rx.id = i.prescription_id
     where rx.encounter_id = ${encounterId}::uuid and rx.status = 'finalized'
       and not exists (select 1 from dispense d where d.prescription_id = rx.id and d.closes_remainder)
       and i.quantity > coalesce((select sum(l.quantity) from dispense_line l where l.prescription_item_id = i.id), 0)`);
  return Number(r.rows[0]?.n ?? 0);
}

/** For the clinical screens: how far each prescription has been dispensed (BRD §7.1 states). */
export async function dispenseSummary(tx: Tx, prescriptions: { id: string; status: string }[]) {
  const ids = prescriptions.map((r) => r.id);
  const states = await itemStates(tx, ids);
  const closed = await closedRemainders(tx, ids);
  const byRx = new Map<string, ItemDispenseState[]>();
  for (const s of states) byRx.set(s.prescriptionId, [...(byRx.get(s.prescriptionId) ?? []), s]);
  return new Map(
    prescriptions.map((r) => [
      r.id,
      {
        dispenseStatus: dispenseStatus(r.status, byRx.get(r.id) ?? [], closed.has(r.id)),
        closeReason: closed.get(r.id) ?? null,
        dispensed: new Map((byRx.get(r.id) ?? []).map((s) => [s.itemId, qn(s.dispensed) ?? 0])),
      },
    ]),
  );
}

export const badRequest = (code: string, message: string, extra: Record<string, unknown> = {}) => new BadRequestException({ code, message, ...extra });
