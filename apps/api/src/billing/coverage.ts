import { and, eq, inArray, sql } from 'drizzle-orm';
import { billingService, patientPayer, payer, payerContract, type CoverageCategory, type InvoiceLineRow } from '../db/schema.js';
import type { Tx } from '../db/tenant-db.js';

/**
 * Who pays what (FR-BIL-014, UC-05). A guarantor — the patient's enrolment with a payer —
 * covers a visit when, on its service date, the enrolment and the payer are active, the date is
 * inside the enrolment's validity and the payer has a contract in force. The contract says which
 * kinds of charges it covers; covered lines go to the payer, priced from the payer's price list,
 * the rest to the patient at self-pay prices. The database checks the same rule at finalization
 * (migration 0011), so this is the one place the application decides it.
 */

export type CoverageProblem = 'ENROLMENT_INACTIVE' | 'ENROLMENT_NOT_STARTED' | 'ENROLMENT_EXPIRED' | 'PAYER_INACTIVE' | 'NO_CONTRACT';

export interface Coverage {
  patientPayerId: string;
  patientId: string;
  payerId: string;
  payerCode: string;
  payerName: string;
  payerKind: string;
  priceList: string;
  memberId: string;
  plan: string | null;
  enrolmentFrom: string;
  enrolmentTo: string | null;
  contractId: string | null;
  contractNumber: string | null;
  contractTo: string | null;
  covered: CoverageCategory[];
  valid: boolean;
  problem: CoverageProblem | null;
}

/** The patient's enrolments (one, or all), each judged on a date. */
export async function coverages(tx: Tx, scope: { patientId: string } | { patientPayerId: string }, on: string): Promise<Coverage[]> {
  const rows = await tx
    .select({ pp: patientPayer, py: payer, c: payerContract })
    .from(patientPayer)
    .innerJoin(payer, eq(payer.id, patientPayer.payerId))
    .leftJoin(payerContract, and(eq(payerContract.payerId, payer.id), sql`${payerContract.validFrom} <= ${on}::date`, sql`(${payerContract.validTo} is null or ${on}::date <= ${payerContract.validTo})`))
    .where('patientId' in scope ? eq(patientPayer.patientId, scope.patientId) : eq(patientPayer.id, scope.patientPayerId))
    .orderBy(sql`${patientPayer.active} desc`, sql`${patientPayer.validFrom} desc`, patientPayer.createdAt);
  return rows.map(({ pp, py, c }) => {
    const problem: CoverageProblem | null = !pp.active
      ? 'ENROLMENT_INACTIVE'
      : on < pp.validFrom
        ? 'ENROLMENT_NOT_STARTED'
        : pp.validTo && on > pp.validTo
          ? 'ENROLMENT_EXPIRED'
          : !py.active
            ? 'PAYER_INACTIVE'
            : !c
              ? 'NO_CONTRACT'
              : null;
    return {
      patientPayerId: pp.id,
      patientId: pp.patientId,
      payerId: py.id,
      payerCode: py.code,
      payerName: py.name,
      payerKind: py.kind,
      priceList: py.priceList,
      memberId: pp.memberId,
      plan: pp.plan,
      enrolmentFrom: pp.validFrom,
      enrolmentTo: pp.validTo,
      contractId: c?.id ?? null,
      contractNumber: c?.contractNumber ?? null,
      contractTo: c?.validTo ?? null,
      covered: problem ? [] : (c?.covered ?? []),
      valid: problem === null,
      problem,
    };
  });
}

export async function coverageOf(tx: Tx, patientPayerId: string, on: string): Promise<Coverage | undefined> {
  return (await coverages(tx, { patientPayerId }, on))[0];
}

/** The guarantor a new invoice starts with: the patient's only enrolment valid on the date. */
export function defaultGuarantor(all: Coverage[]): Coverage | undefined {
  const valid = all.filter((c) => c.valid);
  return valid.length === 1 ? valid[0] : undefined;
}

type AllocLine = Pick<InvoiceLineRow, 'itemKind' | 'serviceId' | 'payer' | 'payerOverrideReason' | 'payerOverrideBy' | 'priceList'>;

/** Service categories of the lines' services. */
export async function categoriesOf(tx: Tx, lines: Pick<InvoiceLineRow, 'serviceId'>[]): Promise<Map<string, CoverageCategory>> {
  const ids = [...new Set(lines.map((l) => l.serviceId).filter((x): x is string => !!x))];
  if (!ids.length) return new Map();
  const rows = await tx.select({ id: billingService.id, category: billingService.category }).from(billingService).where(inArray(billingService.id, ids));
  return new Map(rows.map((r) => [r.id, r.category]));
}

export function lineCategory(l: Pick<InvoiceLineRow, 'itemKind' | 'serviceId'>, cats: Map<string, CoverageCategory>): CoverageCategory {
  return l.itemKind === 'medication' ? 'medication' : l.itemKind === 'service' ? (cats.get(l.serviceId!) ?? 'other') : 'other';
}

/** What the contract says for a line: its party and price list. */
export function contractParty(l: Pick<InvoiceLineRow, 'itemKind' | 'serviceId'>, cov: Coverage | null, cats: Map<string, CoverageCategory>): 'patient' | 'payer' {
  return cov?.valid && cov.covered.includes(lineCategory(l, cats)) ? 'payer' : 'patient';
}

/**
 * Where a line belongs: the contract's party — or, when the cashier recorded why, the party
 * they chose — and the price list of that party. Without a guarantor everything is self-pay.
 */
export function expectedAllocation(l: AllocLine, cov: Coverage | null, cats: Map<string, CoverageCategory>): { payer: 'patient' | 'payer'; priceList: string; overrideReason: string | null; overrideBy: string | null } {
  if (!cov) return { payer: 'patient', priceList: 'self_pay', overrideReason: null, overrideBy: null };
  const party = l.payerOverrideReason ? l.payer : contractParty(l, cov, cats);
  return { payer: party, priceList: party === 'payer' ? cov.priceList : 'self_pay', overrideReason: l.payerOverrideReason, overrideBy: l.payerOverrideReason ? l.payerOverrideBy : null };
}
