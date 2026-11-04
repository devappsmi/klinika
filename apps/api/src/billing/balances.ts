import { sql } from 'drizzle-orm';
import { invoice } from '../db/schema.js';
import type { Tx } from '../db/tenant-db.js';

/**
 * What each party owes on an invoice (FR-BIL-014/017, BR-018), recomputed from the lines and
 * payments every time. The patient's part is the patient's lines less what the patient paid;
 * the payer's part is the payer's lines less what the payer paid and what was written off.
 * A void invoice owes nothing.
 */
export interface Balances {
  patientPortionMinor: number;
  payerPortionMinor: number;
  patientPaidMinor: number;
  payerPaidMinor: number;
  writtenOffMinor: number;
  patientBalanceMinor: number;
  payerBalanceMinor: number;
  /** Both parties together — what is still owed on the invoice. */
  balanceMinor: number;
}

export async function balancesOf(tx: Tx, invoiceId: string): Promise<Balances> {
  const r = await tx.execute<{ status: string; pp: string; yp: string; pd: string; yd: string; wo: string }>(sql`
    select i.status,
           app.invoice_portion(i.id, 'patient')::text as pp, app.invoice_portion(i.id, 'payer')::text as yp,
           app.invoice_party_paid(i.id, 'patient')::text as pd, app.invoice_party_paid(i.id, 'payer')::text as yd,
           coalesce((select c.written_off_minor from payer_claim c where c.invoice_id = i.id), 0)::text as wo
      from invoice i where i.id = ${invoiceId}::uuid`);
  const x = r.rows[0];
  if (!x) return { patientPortionMinor: 0, payerPortionMinor: 0, patientPaidMinor: 0, payerPaidMinor: 0, writtenOffMinor: 0, patientBalanceMinor: 0, payerBalanceMinor: 0, balanceMinor: 0 };
  const [pp, yp, pd, yd, wo] = [x.pp, x.yp, x.pd, x.yd, x.wo].map(Number) as [number, number, number, number, number];
  const live = x.status !== 'void';
  const patientBalanceMinor = live ? pp - pd : 0;
  const payerBalanceMinor = live ? yp - yd - wo : 0;
  return { patientPortionMinor: pp, payerPortionMinor: yp, patientPaidMinor: pd, payerPaidMinor: yd, writtenOffMinor: wo, patientBalanceMinor, payerBalanceMinor, balanceMinor: patientBalanceMinor + payerBalanceMinor };
}

/** SQL for the remaining balance (both parties) of the `invoice` row in a query. */
export const balanceSql = () =>
  sql<number>`(case when ${invoice.status} = 'void' then 0 else ${invoice.totalMinor} - app.invoice_paid_minor(${invoice.id}) - coalesce((select c.written_off_minor from payer_claim c where c.invoice_id = ${invoice.id}), 0) end)`.mapWith(Number);
