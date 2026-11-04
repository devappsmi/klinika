import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, HttpException, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { BillingContextService } from '../billing/billing-context.js';
import { InvoicesService } from '../billing/invoices.js';
import { displayName, logRead, nextCounter, notFound, resolveSite, rethrowDbGuard, userHolds } from '../clinical/clinical-common.js';
import { allergyMatches } from '../clinical/prescriptions/prescriptions.js';
import { CalendarDay } from '../common/calendar.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from '../configuration/config.service.js';
import { allergy, appUser, dispense, dispenseLine, encounter, medication, organization, patient, prescription, prescriptionItem, site, stockBatch, type PrescriptionItemRow } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { OptText, PositiveQuantity, Reason, closedRemainders, dispenseStatus, docNumber, fromMilli, itemStates, milli, onceByRequest, reused, siteToday } from './pharmacy-common.js';
import { batchesOf, lockBatches } from './stock.js';

export const DispenseSchema = z
  .object({
    /** Client-generated per submission: a retry or double click dispenses once. */
    requestId: z.string().uuid(),
    /** UC-04: the pharmacist reviewed the prescription and the patient's allergies. */
    allergiesReviewed: z.literal(true),
    /** Needed when an item the prescriber did not choose (a substitution) matches an allergy. */
    allergyOverrideReason: Reason.optional(),
    note: OptText(1000),
    lines: z
      .array(
        z.object({
          prescriptionItemId: z.string().uuid(),
          batchId: z.string().uuid(),
          quantity: PositiveQuantity,
          /** The item handed out; defaults to the prescribed one. Required for a free-text line. */
          medicationId: z.string().uuid().optional(),
          /** Another item than the prescribed one: who approved it (a prescriber) and why. */
          substitution: z.object({ reason: Reason, approvedBy: z.string().uuid() }).optional(),
        }),
      )
      .max(60)
      .default([]),
    /** The rest of the prescription will not be dispensed (patient declined, out of stock …). */
    closeRemainder: z.object({ reason: Reason }).optional(),
  })
  .refine((d) => d.lines.length > 0 || !!d.closeRemainder, 'dispense at least one line, or close the rest with a reason');
type DispenseInput = z.infer<typeof DispenseSchema>;

const WorklistQuery = z.object({
  siteId: z.string().uuid().optional(),
  view: z.enum(['open', 'done']).default('open'),
  /** For `done`: the site day whose dispensings to list (default today). */
  date: CalendarDay.optional(),
});

const DISPENSE_REQUEST = 'dispense_organization_id_request_id_key';
const itemNumber = (v: string | null) => (v === null ? null : Number(v));

/** How to take it — structured, so the screen and the label say it in the user's language. */
function howOf(i: PrescriptionItemRow) {
  return { dose: itemNumber(i.dose), doseUnit: i.doseUnit, frequency: i.frequency, route: i.route, duration: itemNumber(i.duration), durationUnit: i.durationUnit, asNeeded: i.asNeeded, instructions: i.instructions };
}

/**
 * Dispensing (UC-04; FR-PHM-003…005, 007): the worklist of finalized prescriptions, review with
 * allergies, a first-expiry-first plan per line, then dispensing — the database takes the stock
 * (never below zero, never from an expired batch, never more than prescribed). With medications
 * charged as dispensed, the dispensed lines go onto the visit's invoice in the same transaction.
 */
@Injectable()
export class DispensingService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
    @Inject(InvoicesService) private readonly invoices: InvoicesService,
  ) {}

  // ---- worklist ------------------------------------------------------------------------------

  async worklist(q: z.infer<typeof WorklistQuery>) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const siteId = await resolveSite(tx, p, q.siteId);
      const { today, timezone } = await siteToday(tx, siteId);
      if (q.view === 'open') {
        const r = await tx.execute<{ id: string; number: string; finalized_at: string | Date; patient_id: string; mrn: string; given_name: string | null; family_name: string | null; prescriber: string; items: number; started: boolean; encounter_id: string }>(sql`
          select rx.id, rx.number, rx.finalized_at, rx.patient_id, p.mrn, p.given_name, p.family_name, u.display_name as prescriber, rx.encounter_id,
                 (select count(*) from prescription_item i where i.prescription_id = rx.id)::int as items,
                 exists (select 1 from dispense d where d.prescription_id = rx.id) as started
            from prescription rx
            join patient p on p.id = rx.patient_id
            join app_user u on u.id = rx.prescriber_user_id
            join encounter e on e.id = rx.encounter_id
           where rx.site_id = ${siteId}::uuid and rx.status = 'finalized' and e.status <> 'cancelled'
             and not exists (select 1 from dispense d where d.prescription_id = rx.id and d.closes_remainder)
             and exists (select 1 from prescription_item i where i.prescription_id = rx.id
                           and i.quantity > coalesce((select sum(l.quantity) from dispense_line l where l.prescription_item_id = i.id), 0))
           order by rx.finalized_at, rx.number
           limit 200`);
        await logRead(this.audit, tx, 'pharmacy.worklist_viewed', 'prescription', undefined, { results: r.rows.length, view: 'open' });
        return {
          siteId,
          today,
          view: 'open' as const,
          prescriptions: r.rows.map((x) => ({ id: x.id, number: x.number, finalizedAt: new Date(x.finalized_at).toISOString(), encounterId: x.encounter_id, patient: { id: x.patient_id, mrn: x.mrn, displayName: displayName({ givenName: x.given_name, familyName: x.family_name, mrn: x.mrn }) }, prescriberName: x.prescriber, itemCount: x.items, dispenseStatus: x.started ? 'partially_dispensed' : 'finalized' })),
        };
      }
      const day = q.date ?? today;
      const r = await tx.execute<{ id: string; number: string; created_at: string | Date; closes_remainder: boolean; close_reason: string | null; prescription_id: string; rx_number: string; patient_id: string; mrn: string; given_name: string | null; family_name: string | null; by_name: string; lines: number }>(sql`
        select d.id, d.number, d.created_at, d.closes_remainder, d.close_reason, d.prescription_id, rx.number as rx_number,
               d.patient_id, p.mrn, p.given_name, p.family_name, u.display_name as by_name,
               (select count(*) from dispense_line l where l.dispense_id = d.id)::int as lines
          from dispense d
          join prescription rx on rx.id = d.prescription_id
          join patient p on p.id = d.patient_id
          join app_user u on u.id = d.dispensed_by
         where d.site_id = ${siteId}::uuid and (d.created_at at time zone ${timezone})::date = ${day}::date
         order by d.created_at desc
         limit 500`);
      await logRead(this.audit, tx, 'pharmacy.worklist_viewed', 'dispense', undefined, { results: r.rows.length, view: 'done', date: day });
      return {
        siteId,
        today,
        view: 'done' as const,
        date: day,
        dispenses: r.rows.map((x) => ({ id: x.id, number: x.number, at: new Date(x.created_at).toISOString(), closesRemainder: x.closes_remainder, closeReason: x.close_reason, prescriptionId: x.prescription_id, prescriptionNumber: x.rx_number, patient: { id: x.patient_id, mrn: x.mrn, displayName: displayName({ givenName: x.given_name, familyName: x.family_name, mrn: x.mrn }) }, dispensedByName: x.by_name, lineCount: x.lines })),
      };
    });
  }

  // ---- review ---------------------------------------------------------------------------------

  /** Users who may approve a substitution: active prescribers of this clinic. */
  private async approvers(tx: Tx) {
    const r = await tx.execute<{ id: string; display_name: string }>(sql`
      select u.id, u.display_name from app_user u
       where u.status = 'active'
         and exists (select 1 from user_role ur join role_permission rp on rp.role_id = ur.role_id where ur.user_id = u.id and rp.permission = 'prescriptions.create')
       order by lower(u.display_name)`);
    return r.rows.map((x) => ({ id: x.id, name: x.display_name }));
  }

  private async history(tx: Tx, prescriptionId: string) {
    const rows = await tx
      .select({ d: dispense, byName: appUser.displayName })
      .from(dispense)
      .innerJoin(appUser, eq(appUser.id, dispense.dispensedBy))
      .where(eq(dispense.prescriptionId, prescriptionId))
      .orderBy(asc(dispense.createdAt));
    const ids = rows.map((r) => r.d.id);
    const lines = ids.length
      ? await tx.execute<{ id: string; dispense_id: string; prescription_item_id: string; medication_id: string; name: string; strength: string | null; batch_id: string; batch_no: string; expiry_date: string; quantity: string; substitution: boolean; substitution_reason: string | null; approved_by_name: string | null }>(sql`
          select l.id, l.dispense_id, l.prescription_item_id, l.medication_id, m.name, m.strength, l.batch_id, b.batch_no, b.expiry_date::text as expiry_date,
                 l.quantity::text as quantity, l.substitution, l.substitution_reason, a.display_name as approved_by_name
            from dispense_line l
            join medication m on m.id = l.medication_id
            join stock_batch b on b.id = l.batch_id
            left join app_user a on a.id = l.substitution_approved_by
           where l.dispense_id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
           order by l.sort`)
      : { rows: [] };
    return rows.map((r) => ({
      id: r.d.id,
      number: r.d.number,
      at: r.d.createdAt.toISOString(),
      dispensedByName: r.byName,
      closesRemainder: r.d.closesRemainder,
      closeReason: r.d.closeReason,
      note: r.d.note,
      allergyOverrideReason: r.d.allergyOverrideReason,
      lines: lines.rows
        .filter((l) => l.dispense_id === r.d.id)
        .map((l) => ({ id: l.id, prescriptionItemId: l.prescription_item_id, medicationId: l.medication_id, name: l.name, strength: l.strength, batchId: l.batch_id, batchNo: l.batch_no, expiryDate: l.expiry_date, quantity: Number(l.quantity), substitution: l.substitution, substitutionReason: l.substitution_reason, approvedByName: l.approved_by_name })),
    }));
  }

  /** UC-04 review: the prescription, the patient's allergies, and per line what remains with a FEFO plan. */
  async detail(id: string) {
    const p = this.ctx.requirePrincipal();
    const siteOf = await this.db.withTenant(async (tx) => (await tx.select({ siteId: prescription.siteId }).from(prescription).where(eq(prescription.id, id)).limit(1))[0]?.siteId);
    if (!siteOf) throw notFound('Prescription');
    const nearDays = await this.config.get<number>('pharmacy.near_expiry_days', { siteId: siteOf });
    const money = await this.billing.load(siteOf);
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ rx: prescription, prescriberName: appUser.displayName }).from(prescription).innerJoin(appUser, eq(appUser.id, prescription.prescriberUserId)).where(eq(prescription.id, id)).limit(1);
      if (!row) throw notFound('Prescription');
      const rx = row.rx;
      await resolveSite(tx, p, rx.siteId);
      const items = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, id)).orderBy(asc(prescriptionItem.sort));
      const states = await itemStates(tx, [id]);
      const closed = await closedRemainders(tx, [id]);
      const [pt] = await tx.select().from(patient).where(eq(patient.id, rx.patientId)).limit(1);
      const allergies = await tx.select().from(allergy).where(and(eq(allergy.patientId, rx.patientId), eq(allergy.status, 'active')));
      const medIds = [...new Set(items.map((i) => i.medicationId).filter((x): x is string => !!x))];
      const meds = medIds.length ? await tx.select().from(medication).where(inArray(medication.id, medIds)) : [];
      const { today } = await siteToday(tx, rx.siteId);
      const batches = await batchesOf(tx, rx.siteId, medIds, today, nearDays);
      const open = rx.status === 'finalized' && !closed.has(id);
      /** Per batch, what is still free after the lines planned so far (thousandths). */
      const free = new Map<string, bigint>();
      await logRead(this.audit, tx, 'pharmacy.prescription_viewed', 'prescription', id, { patientId: rx.patientId });
      return {
        today,
        nearExpiryDays: nearDays,
        chargesMode: money.prescriptionCharges,
        prescription: {
          id: rx.id, number: rx.number, status: rx.status, siteId: rx.siteId, encounterId: rx.encounterId, prescriberUserId: rx.prescriberUserId, prescriberName: row.prescriberName,
          finalizedAt: rx.finalizedAt, note: rx.note, allergyReview: rx.allergyReview, cancelledAt: rx.cancelledAt, cancelReason: rx.cancelReason,
          dispenseStatus: dispenseStatus(rx.status, states, closed.has(id)), closeReason: closed.get(id) ?? null, dispensable: open && states.some((s) => s.open),
        },
        patient: pt ? { id: pt.id, mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth, allergyStatus: pt.allergyStatus } : null,
        allergies: allergies.map((a) => ({ id: a.id, category: a.category, substance: a.substance, severity: a.severity, reaction: a.reaction })),
        items: items.map((i) => {
          const st = states.find((s) => s.itemId === i.id)!;
          const m = meds.find((x) => x.id === i.medicationId);
          const own = batches.filter((b) => b.medicationId === i.medicationId).map(({ medicationId: _m, ...b }) => b);
          // FEFO (FR-PHM-007): fill what remains from the first-expiring usable batches — what an
          // earlier line of the same item already planned is no longer there.
          let left = open && st.open ? milli(st.remaining) : 0n;
          const plan: { batchId: string; quantity: number }[] = [];
          for (const b of own) {
            if (left <= 0n || b.expired) continue;
            const avail = (free.get(b.id) ?? milli(String(b.onHand)));
            const take = avail < left ? avail : left;
            if (take > 0n) {
              plan.push({ batchId: b.id, quantity: Number(fromMilli(take)) });
              free.set(b.id, avail - take);
            }
            left -= take;
          }
          return {
            id: i.id,
            medicationId: i.medicationId,
            medicationName: i.medicationName,
            form: i.form,
            strength: i.strength,
            quantityUnit: i.quantityUnit,
            how: howOf(i),
            prescribed: itemNumber(st.prescribed),
            dispensed: Number(st.dispensed),
            remaining: Number(st.remaining),
            open: open && st.open,
            medication: m ? { id: m.id, name: m.name, genericName: m.genericName, strength: m.strength, form: m.form, dispenseUnit: m.dispenseUnit, active: m.active } : null,
            batches: own,
            plan,
            /** What the plan cannot cover from usable stock (FR-PHM-004: partial dispense). */
            shortfall: Number(fromMilli(left > 0n ? left : 0n)),
          };
        }),
        dispenses: await this.history(tx, id),
        approvers: await this.approvers(tx),
      };
    });
  }

  // ---- dispense -------------------------------------------------------------------------------

  private async result(tx: Tx, dispenseId: string) {
    const [d] = await tx.select().from(dispense).where(eq(dispense.id, dispenseId)).limit(1);
    const states = await itemStates(tx, [d!.prescriptionId]);
    const closed = await closedRemainders(tx, [d!.prescriptionId]);
    const [rx] = await tx.select({ status: prescription.status }).from(prescription).where(eq(prescription.id, d!.prescriptionId)).limit(1);
    const lines = await tx.select({ id: dispenseLine.id, prescriptionItemId: dispenseLine.prescriptionItemId, batchId: dispenseLine.batchId, medicationId: dispenseLine.medicationId, quantity: dispenseLine.quantity, substitution: dispenseLine.substitution }).from(dispenseLine).where(eq(dispenseLine.dispenseId, dispenseId)).orderBy(asc(dispenseLine.sort));
    const billed = lines.length
      ? await tx.execute<{ invoice_id: string; status: string; number: string | null; encounter_id: string | null }>(sql`
          select distinct i.id as invoice_id, i.status, i.number, i.encounter_id
            from invoice_line il join invoice i on i.id = il.invoice_id
           where il.source = 'dispense' and i.status <> 'void'
             and il.source_id in (${sql.join(lines.map((l) => sql`${l.id}::uuid`), sql`, `)})`)
      : { rows: [] };
    const inv = billed.rows[0];
    return {
      id: d!.id,
      number: d!.number,
      prescriptionId: d!.prescriptionId,
      at: d!.createdAt.toISOString(),
      closesRemainder: d!.closesRemainder,
      lines: lines.map((l) => ({ ...l, quantity: Number(l.quantity) })),
      dispenseStatus: dispenseStatus(rx!.status, states, closed.has(d!.prescriptionId)),
      invoice: inv ? { id: inv.invoice_id, status: inv.status, number: inv.number, followUp: inv.encounter_id === null } : null,
    };
  }

  private async replay(tx: Tx, prescriptionId: string, dto: DispenseInput) {
    const [prior] = await tx.select().from(dispense).where(eq(dispense.requestId, dto.requestId)).limit(1);
    if (!prior) return undefined;
    const lines = await tx.select().from(dispenseLine).where(eq(dispenseLine.dispenseId, prior.id));
    const key = (l: { itemId: string; batchId: string; quantity: string; medicationId: string | null; reason: string | null; approvedBy: string | null }) => JSON.stringify([l.itemId, l.batchId, milli(l.quantity).toString(), l.medicationId, l.reason, l.approvedBy]);
    const stored = lines.map((l) => key({ itemId: l.prescriptionItemId, batchId: l.batchId, quantity: l.quantity, medicationId: l.medicationId, reason: l.substitutionReason, approvedBy: l.substitutionApprovedBy }));
    // The medication of an unchanged line is the prescribed one: compare what was asked for.
    const itemsById = new Map((await tx.select({ id: prescriptionItem.id, medicationId: prescriptionItem.medicationId }).from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, prior.prescriptionId))).map((i) => [i.id, i.medicationId]));
    const wanted = dto.lines.map((l) => key({ itemId: l.prescriptionItemId, batchId: l.batchId, quantity: l.quantity, medicationId: l.medicationId ?? itemsById.get(l.prescriptionItemId) ?? null, reason: l.substitution?.reason ?? null, approvedBy: l.substitution?.approvedBy ?? null }));
    const same = prior.prescriptionId === prescriptionId && prior.closesRemainder === !!dto.closeRemainder && prior.closeReason === (dto.closeRemainder?.reason ?? null)
      && prior.note === dto.note && prior.allergyOverrideReason === (dto.allergyOverrideReason ?? null)
      && JSON.stringify(stored.sort()) === JSON.stringify(wanted.sort());
    if (!same) throw reused();
    return this.result(tx, prior.id);
  }

  async dispense(prescriptionId: string, dto: DispenseInput) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const siteOf = await this.db.withTenant(async (tx) => (await tx.select({ siteId: prescription.siteId }).from(prescription).where(eq(prescription.id, prescriptionId)).limit(1))[0]?.siteId);
    if (!siteOf) throw notFound('Prescription');
    const money = await this.billing.load(siteOf);
    const run = () =>
      this.db.withTenant(async (tx) => {
        await resolveSite(tx, p, siteOf);
        const again = await this.replay(tx, prescriptionId, dto);
        if (again) return again;
        // Shared locks in the prescriber's order — visit, then prescription: a cancellation waits
        // for this dispensing, or this dispensing sees the cancellation (never a deadlock).
        const [head] = await tx.select({ encounterId: prescription.encounterId }).from(prescription).where(eq(prescription.id, prescriptionId)).limit(1);
        await tx.select({ id: encounter.id }).from(encounter).where(eq(encounter.id, head!.encounterId)).for('share');
        const [rx] = await tx.select().from(prescription).where(eq(prescription.id, prescriptionId)).for('share').limit(1);
        if (!rx) throw notFound('Prescription');
        if (rx.status === 'cancelled') throw new ConflictException({ code: 'PRESCRIPTION_CANCELLED', message: 'The prescriber cancelled this prescription' });
        if (rx.status !== 'finalized') throw new ConflictException({ code: 'PRESCRIPTION_NOT_FINAL', message: 'Only a finalized prescription is dispensed' });
        const closed = await closedRemainders(tx, [rx.id]);
        if (closed.has(rx.id)) throw new ConflictException({ code: 'PRESCRIPTION_CLOSED', message: 'The rest of this prescription was closed' });
        const items = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, rx.id));
        const states = await itemStates(tx, [rx.id]);
        const { today } = await siteToday(tx, rx.siteId);

        // Validate every line before touching stock; the database re-checks all of it.
        const batchIds = [...new Set(dto.lines.map((l) => l.batchId))];
        const batches = batchIds.length ? await tx.select().from(stockBatch).where(inArray(stockBatch.id, batchIds)) : [];
        const want = new Map<string, bigint>();
        const takeFrom = new Map<string, bigint>();
        const chosen: { line: DispenseInput['lines'][number]; item: PrescriptionItemRow; medicationId: string; substitution: boolean }[] = [];
        for (const [n, l] of dto.lines.entries()) {
          const item = items.find((i) => i.id === l.prescriptionItemId);
          if (!item) throw new BadRequestException({ code: 'DISPENSE_INVALID', message: `Line ${n + 1} names an item that is not on this prescription`, line: n + 1 });
          const medicationId = l.medicationId ?? item.medicationId;
          if (!medicationId) throw new BadRequestException({ code: 'MEDICATION_REQUIRED', message: `Line ${n + 1}: choose the catalog item handed out for "${item.medicationName}"`, line: n + 1 });
          const substitution = !!item.medicationId && medicationId !== item.medicationId;
          if (substitution && !l.substitution) throw new BadRequestException({ code: 'SUBSTITUTION_APPROVAL_REQUIRED', message: `Line ${n + 1}: another item than the prescribed one needs the prescriber's approval`, line: n + 1 });
          if (!substitution && l.substitution) throw new BadRequestException({ code: 'DISPENSE_INVALID', message: `Line ${n + 1}: the prescribed item itself is not a substitution`, line: n + 1 });
          if (l.substitution && !(await userHolds(tx, l.substitution.approvedBy, 'prescriptions.create'))) throw new BadRequestException({ code: 'APPROVER_INVALID', message: 'A substitution is approved by an active prescriber', line: n + 1 });
          const b = batches.find((x) => x.id === l.batchId);
          if (!b || b.medicationId !== medicationId || b.siteId !== rx.siteId) throw new BadRequestException({ code: 'BATCH_INVALID', message: `Line ${n + 1}: the batch is not of this item at this site`, line: n + 1 });
          if (b.expiryDate < today) throw new ConflictException({ code: 'BATCH_EXPIRED', message: `Batch ${b.batchNo} expired on ${b.expiryDate}`, batchNo: b.batchNo, line: n + 1 });
          want.set(item.id, (want.get(item.id) ?? 0n) + milli(l.quantity));
          takeFrom.set(b.id, (takeFrom.get(b.id) ?? 0n) + milli(l.quantity));
          chosen.push({ line: l, item, medicationId, substitution });
        }
        for (const [itemId, q] of want) {
          const st = states.find((s) => s.itemId === itemId)!;
          if (q > milli(st.remaining)) {
            const item = items.find((i) => i.id === itemId)!;
            throw new BadRequestException({ code: 'DISPENSE_EXCEEDS_PRESCRIBED', message: `"${item.medicationName}": ${Number(st.remaining)} remain to be dispensed`, prescriptionItemId: itemId, remaining: Number(st.remaining) });
          }
        }
        for (const [batchId, q] of takeFrom) {
          const b = batches.find((x) => x.id === batchId)!;
          if (q > milli(b.onHand)) throw new ConflictException({ code: 'STOCK_INSUFFICIENT', message: `Batch ${b.batchNo} has ${Number(b.onHand)} on hand`, batchNo: b.batchNo, onHand: Number(b.onHand) });
        }
        if (dto.closeRemainder) {
          const leftAfter = states.some((s) => milli(s.remaining) - (want.get(s.itemId) ?? 0n) > 0n);
          if (!leftAfter) throw new BadRequestException({ code: 'NOTHING_TO_CLOSE', message: 'Nothing remains to close: everything is being dispensed' });
        }

        // UC-04: an item the prescriber did not choose is checked against the allergies again.
        const extraMeds = [...new Set(chosen.filter((c) => c.medicationId !== c.item.medicationId).map((c) => c.medicationId))];
        if (extraMeds.length) {
          const active = await tx.select().from(allergy).where(and(eq(allergy.patientId, rx.patientId), eq(allergy.status, 'active')));
          const meds = await tx.select({ id: medication.id, name: medication.name, genericName: medication.genericName }).from(medication).where(inArray(medication.id, extraMeds));
          const matches = allergyMatches(active, meds.map((m) => ({ medicationName: m.name, genericName: m.genericName })));
          if (matches.length && !dto.allergyOverrideReason) throw new ConflictException({ code: 'ALLERGY_WARNING', message: 'A dispensed item matches a recorded allergy', matches });
        }

        // Lock order shared by every stock writer: prescription lines, then batches, by id —
        // concurrent dispensings and counts queue up instead of deadlocking.
        const itemIds = [...new Set(chosen.map((c) => c.item.id))].sort();
        if (itemIds.length) await tx.execute(sql`select id from prescription_item where id in (${sql.join(itemIds.map((id) => sql`${id}::uuid`), sql`, `)}) order by id for update`);
        if (batchIds.length) await lockBatches(tx, batchIds);

        const number = docNumber('DSP', await nextCounter(tx, tenantId, 'dispense'));
        const [d] = await tx
          .insert(dispense)
          .values({ organizationId: tenantId, siteId: rx.siteId, number, prescriptionId: rx.id, patientId: rx.patientId, encounterId: rx.encounterId, closesRemainder: !!dto.closeRemainder, closeReason: dto.closeRemainder?.reason ?? null, note: dto.note, allergyOverrideReason: dto.allergyOverrideReason ?? null, requestId: dto.requestId, dispensedBy: p.userId })
          .returning();
        const inserted = chosen.length
          ? await tx
              .insert(dispenseLine)
              .values(chosen.map((c, n) => ({ organizationId: tenantId, dispenseId: d!.id, prescriptionItemId: c.item.id, medicationId: c.medicationId, batchId: c.line.batchId, quantity: c.line.quantity, substitution: c.substitution, substitutionReason: c.line.substitution?.reason ?? null, substitutionApprovedBy: c.line.substitution?.approvedBy ?? null, sort: n })))
              .returning({ id: dispenseLine.id })
          : [];

        const charged = money.prescriptionCharges === 'dispensed' && inserted.length
          ? await this.invoices.chargeDispensed(tx, money, { encounterId: rx.encounterId, patientId: rx.patientId, siteId: rx.siteId, dispenseLineIds: inserted.map((x) => x.id) })
          : null;
        await this.audit.record(tx, {
          action: 'pharmacy.dispensed',
          category: 'change',
          resourceType: 'dispense',
          resourceId: d!.id,
          newValue: {
            number,
            prescriptionNumber: rx.number,
            lines: chosen.map((c) => ({ prescriptionItemId: c.item.id, medicationId: c.medicationId, batchId: c.line.batchId, quantity: c.line.quantity, substitution: c.line.substitution ?? null })),
            closesRemainder: dto.closeRemainder?.reason ?? null,
          },
          metadata: { patientId: rx.patientId, prescriptionId: rx.id, allergyOverride: !!dto.allergyOverrideReason, invoiceId: charged?.invoiceId ?? null, followUpInvoice: charged?.followUp ?? false },
        });
        return this.result(tx, d!.id);
      });
    try {
      return await onceByRequest(run, () => this.db.withTenant((tx) => this.replay(tx, prescriptionId, dto)), DISPENSE_REQUEST);
    } catch (e) {
      if (e instanceof HttpException) throw e;
      rethrowDbGuard(e);
    }
  }

  // ---- label ------------------------------------------------------------------------------------

  /** UC-04 step 6: label and patient instructions, one per dispensed prescription line. */
  async label(dispenseId: string) {
    return this.db.withTenant(async (tx) => {
      const [d] = await tx.select({ d: dispense, byName: appUser.displayName }).from(dispense).innerJoin(appUser, eq(appUser.id, dispense.dispensedBy)).where(eq(dispense.id, dispenseId)).limit(1);
      if (!d) throw notFound('Dispense');
      await resolveSite(tx, this.ctx.requirePrincipal(), d.d.siteId);
      const [rx] = await tx.select({ rx: prescription, prescriberName: appUser.displayName }).from(prescription).innerJoin(appUser, eq(appUser.id, prescription.prescriberUserId)).where(eq(prescription.id, d.d.prescriptionId)).limit(1);
      const [pt] = await tx.select().from(patient).where(eq(patient.id, d.d.patientId)).limit(1);
      const [org] = await tx.select({ name: organization.name, address: organization.address, phone: organization.phone }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, d.d.siteId)).limit(1);
      const items = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, d.d.prescriptionId)).orderBy(asc(prescriptionItem.sort));
      const lines = await tx
        .select({ l: dispenseLine, name: medication.name, strength: medication.strength, form: medication.form, dispenseUnit: medication.dispenseUnit, batchNo: stockBatch.batchNo, expiryDate: stockBatch.expiryDate })
        .from(dispenseLine)
        .innerJoin(medication, eq(medication.id, dispenseLine.medicationId))
        .innerJoin(stockBatch, eq(stockBatch.id, dispenseLine.batchId))
        .where(eq(dispenseLine.dispenseId, dispenseId))
        .orderBy(asc(dispenseLine.sort));
      await logRead(this.audit, tx, 'pharmacy.label_printed', 'dispense', dispenseId, { patientId: d.d.patientId });
      const labels = items
        .map((i) => {
          const own = lines.filter((x) => x.l.prescriptionItemId === i.id);
          if (!own.length) return null;
          const total = own.reduce((sum, x) => sum + milli(x.l.quantity), 0n);
          const first = own[0]!;
          return {
            prescriptionItemId: i.id,
            medication: [first.name, first.strength, first.form].filter(Boolean).join(' '),
            prescribedAs: i.medicationName,
            quantity: Number(fromMilli(total)),
            unit: first.dispenseUnit ?? i.quantityUnit,
            how: howOf(i),
            substitution: own.some((x) => x.l.substitution),
            batches: own.map((x) => ({ batchNo: x.batchNo, expiryDate: x.expiryDate, quantity: Number(x.l.quantity) })),
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null);
      return {
        clinic: org,
        site: s,
        number: d.d.number,
        at: d.d.createdAt.toISOString(),
        dispensedByName: d.byName,
        prescription: { number: rx?.rx.number ?? null, prescriberName: rx?.prescriberName ?? null },
        patient: pt ? { mrn: pt.mrn, displayName: displayName(pt), dateOfBirth: pt.dateOfBirth } : null,
        labels,
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1/pharmacy')
export class DispensingController {
  constructor(@Inject(DispensingService) private readonly svc: DispensingService) {}

  @Get('worklist')
  @RequirePermission('pharmacy.read')
  worklist(@Query(new ZodValidationPipe(WorklistQuery)) q: z.infer<typeof WorklistQuery>) {
    return this.svc.worklist(q);
  }

  @Get('prescriptions/:id')
  @RequirePermission('pharmacy.read')
  detail(@Param('id', Id) id: string) {
    return this.svc.detail(id);
  }

  @Post('prescriptions/:id/dispense')
  @HttpCode(201)
  @RequirePermission('pharmacy.dispense')
  dispense(@Param('id', Id) id: string, @Body(new ZodValidationPipe(DispenseSchema)) dto: DispenseInput) {
    return this.svc.dispense(id, dto);
  }

  @Get('dispenses/:id/label')
  @RequirePermission('pharmacy.read')
  label(@Param('id', Id) id: string) {
    return this.svc.label(id);
  }
}
