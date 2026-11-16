import { BadRequestException, Body, ConflictException, Controller, ForbiddenException, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Put } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { allergy, appUser, encounter, encounterAddendum, encounterDiagnosis, medication, organization, patient, practitioner, prescription, prescriptionItem, site, type AllergyReview, type PrescriptionItemRow, type PrescriptionRow } from '../../db/schema.js';
import { DocumentTemplatesService } from '../../configuration/document-templates.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { bumpEncounter, displayName, logRead, nextCounter, notFound, rethrowDbGuard, staleIf, todayIn } from '../clinical-common.js';
import { PractitionersService } from '../practitioners/practitioners.js';
import { dispenseSummary } from '../../pharmacy/pharmacy-common.js';

const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const Positive = z.number().positive().max(1_000_000).optional().nullable().transform((v) => v ?? null);

export const ItemSchema = z.object({
  medicationId: z.string().uuid().optional().nullable(),
  medicationName: OptText(200),
  form: OptText(60),
  strength: OptText(60),
  dose: Positive,
  doseUnit: OptText(30),
  frequency: OptText(60),
  route: OptText(40),
  duration: Positive,
  durationUnit: z.enum(['day', 'week', 'month']).optional().nullable().transform((v) => v ?? null),
  quantity: Positive,
  quantityUnit: OptText(30),
  asNeeded: z.boolean().default(false),
  instructions: OptText(1000),
});
export type ItemInput = z.infer<typeof ItemSchema>;
export const ItemsSchema = z.object({ items: z.array(ItemSchema).max(30), rowVersion: z.number().int().positive() });
export const CreateRxSchema = z.object({ items: z.array(ItemSchema).max(30).default([]), note: OptText(1000) });
export const FinalizeRxSchema = z.object({
  /** FR-RX-005: the prescriber has seen the allergy warning — must be literally true. */
  allergiesReviewed: z.literal(true),
  /** Required when an allergy matches an item, or when allergies were never asked. */
  overrideReason: z.string().trim().min(3).max(500).optional(),
  rowVersion: z.number().int().positive(),
});
const CancelSchema = z.object({ reason: z.string().trim().min(1).max(500) });
/** A prescription written on a signed visit: why it was not written before sign-off is part of the record. */
export const CreateSupplementarySchema = z.object({
  // Counted in characters, as the database constraint counts them (`.min` would count UTF-16 units: five emoji would pass).
  reason: z.string().trim().max(500).refine((v) => [...v].length >= 10, 'The reason needs at least 10 characters'),
  items: z.array(ItemSchema).max(30).default([]),
  note: OptText(1000),
});

const OPEN_STATUSES = ['draft', 'in_progress'];
/** A supplementary prescription is written on a signed visit — not on an open, closed or cancelled one. */
const SUPPLEMENT_STATUSES = ['finalized', 'amended'];
const ADDENDUM_MAX = 4000;

/** The addendum that announces a supplementary prescription on the signed visit (kept within the column's limit). */
export function supplementaryAddendum(number: string, reason: string, items: { medicationName: string; strength: string | null }[]): string {
  const head = `Supplementary prescription ${number} added after sign-off. Reason: ${reason}. Medications: `;
  const names = items.map((i) => [i.medicationName, i.strength].filter(Boolean).join(' '));
  let list = names.join('; ');
  const room = ADDENDUM_MAX - head.length - 1;
  if (list.length > room) list = `${list.slice(0, Math.max(0, room - 1))}…`;
  return `${head}${list}.`;
}

const num = (v: string | null) => (v === null ? null : Number(v));
const itemView = (i: PrescriptionItemRow) => ({ ...i, dose: num(i.dose), duration: num(i.duration), quantity: num(i.quantity) });

/** Allergy substance ↔ medication text match (case-insensitive, word ≥ 3 letters). Informational, never deciding care. */
export function allergyMatches(allergies: { id: string; substance: string; category: string }[], items: { medicationName: string; genericName?: string | null }[]) {
  const out: { allergyId: string; substance: string; item: string }[] = [];
  for (const a of allergies) {
    const s = a.substance.toLowerCase().trim();
    // Letters of any script (a substance may be written in Thai, Arabic, Cyrillic…).
    const words = s.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
    for (const it of items) {
      const text = `${it.medicationName} ${it.genericName ?? ''}`.toLowerCase();
      if (text.includes(s) || words.some((w) => text.includes(w)) || text.split(/[^\p{L}\p{N}]+/u).some((w) => w.length >= 4 && s.includes(w))) out.push({ allergyId: a.id, substance: a.substance, item: it.medicationName });
    }
  }
  return out;
}

/**
 * Prescriptions (FR-RX-002…006, 008, 009; BR-008). Draft → finalized → cancelled; a
 * finalized prescription is never edited (the database refuses it) — cancel and prescribe
 * again. Finalizing shows allergies as a hard warning: the prescriber must confirm review,
 * and must give a reason to continue past a matching allergy or an unknown allergy status.
 */
@Injectable()
export class PrescriptionsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PractitionersService) private readonly practitioners: PractitionersService,
    @Inject(DocumentTemplatesService) private readonly templates: DocumentTemplatesService,
  ) {}

  private async items(tx: Tx, tenantId: string, rxId: string, input: ItemInput[]) {
    const medIds = input.map((i) => i.medicationId).filter((x): x is string => !!x);
    const meds = medIds.length ? await tx.select().from(medication).where(inArray(medication.id, medIds)) : [];
    return input.map((i, sort) => {
      const m = i.medicationId ? meds.find((x) => x.id === i.medicationId) : undefined;
      if (i.medicationId && (!m || !m.active)) throw new BadRequestException({ code: 'MEDICATION_INVALID', message: 'A selected medication is not in the active catalog', item: sort + 1 });
      const name = m?.name ?? i.medicationName;
      if (!name) throw new BadRequestException({ code: 'PRESCRIPTION_INVALID', message: 'Each line needs a medication', item: sort + 1 });
      return {
        organizationId: tenantId,
        prescriptionId: rxId,
        medicationId: m?.id ?? null,
        medicationName: name,
        form: i.form ?? m?.form ?? null,
        strength: i.strength ?? m?.strength ?? null,
        dose: i.dose === null ? null : String(i.dose),
        doseUnit: i.doseUnit,
        frequency: i.frequency,
        route: i.route ?? m?.defaultRoute ?? null,
        duration: i.duration === null ? null : String(i.duration),
        durationUnit: i.durationUnit,
        quantity: i.quantity === null ? null : String(i.quantity),
        quantityUnit: i.quantityUnit ?? m?.dispenseUnit ?? null,
        asNeeded: i.asNeeded,
        instructions: i.instructions,
        sort,
      };
    });
  }

  /**
   * Lock order for every prescription change: the encounter row, then the prescription row.
   * Signing or cancelling the encounter takes the same encounter lock, so a prescription can
   * never be signed into an encounter that is being cancelled or signed at the same moment.
   */
  private async lockEncounter(tx: Tx, encounterId: string, mustBeOpen: boolean) {
    const [e] = await tx.select().from(encounter).where(eq(encounter.id, encounterId)).for('update').limit(1);
    if (!e) throw notFound('Encounter');
    if (mustBeOpen && !['draft', 'in_progress'].includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_LOCKED', message: 'Prescriptions are written during an open encounter' });
    return e;
  }

  private async lockRx(tx: Tx, id: string, encounterMustBeOpen: boolean) {
    const [ref] = await tx.select({ encounterId: prescription.encounterId }).from(prescription).where(eq(prescription.id, id)).limit(1);
    if (!ref) throw notFound('Prescription');
    const e = await this.lockEncounter(tx, ref.encounterId, false);
    const [rx] = await tx.select().from(prescription).where(eq(prescription.id, id)).for('update').limit(1);
    // A draft follows its visit: an ordinary one needs the visit open, a supplementary one needs it signed.
    if (encounterMustBeOpen && rx!.status === 'draft' && !(rx!.supplementary ? SUPPLEMENT_STATUSES : OPEN_STATUSES).includes(e.status)) {
      throw new ConflictException(rx!.supplementary
        ? { code: 'ENCOUNTER_STATE', message: 'This visit no longer accepts a supplementary prescription' }
        : { code: 'ENCOUNTER_LOCKED', message: 'This encounter is no longer open' });
    }
    return { e, rx: rx! };
  }

  private bumpIfOpen(tx: Tx, e: { id: string; status: string }, userId: string) {
    return OPEN_STATUSES.includes(e.status) ? bumpEncounter(tx, e.id, userId) : Promise.resolve(null);
  }

  async create(encounterId: string, dto: z.infer<typeof CreateRxSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockEncounter(tx, encounterId, true);
        const n = await nextCounter(tx, tenantId, 'rx');
        const [rx] = await tx.insert(prescription).values({ organizationId: tenantId, siteId: e.siteId, patientId: e.patientId, encounterId, prescriberUserId: p.userId, number: `RX-${String(n).padStart(6, '0')}`, status: 'draft', note: dto.note, createdBy: p.userId, rowVersion: 1 }).returning();
        const rows = dto.items.length ? await tx.insert(prescriptionItem).values(await this.items(tx, tenantId, rx!.id, dto.items)).returning() : [];
        await this.audit.record(tx, { action: 'prescription.created', category: 'change', resourceType: 'prescription', resourceId: rx!.id, newValue: { number: rx!.number, items: rows.map(itemView) }, metadata: { encounterId, patientId: e.patientId } });
        const encounterRowVersion = await bumpEncounter(tx, encounterId, p.userId);
        return { ...rx!, items: rows.map(itemView), encounterRowVersion };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  /**
   * A medicine forgotten at the visit: a prescription of its own on a SIGNED visit (finalized or amended), with a
   * reason. It is a draft until its prescriber signs it (same lines, allergy review and licence check as any other);
   * signing writes an addendum on the visit that names it, in the same transaction, and the database refuses the
   * signature without that addendum. Nothing signed is edited — not the visit's versions, not another prescription —
   * and the pharmacy and billing pick the prescription up like any signed one. Needs `prescriptions.create` (the route)
   * and `clinical.amend`: it adds to a signed record.
   */
  async createSupplementary(encounterId: string, dto: z.infer<typeof CreateSupplementarySchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    if (!p.permissions.has('clinical.amend')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Adding to a signed visit needs the permission to amend signed records' });
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockEncounter(tx, encounterId, false);
        if (OPEN_STATUSES.includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_OPEN', message: 'This visit is still open: write the prescription in the visit' });
        if (!SUPPLEMENT_STATUSES.includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_STATE', message: `A ${e.status} visit does not accept a supplementary prescription` });
        const n = await nextCounter(tx, tenantId, 'rx');
        const [rx] = await tx.insert(prescription).values({ organizationId: tenantId, siteId: e.siteId, patientId: e.patientId, encounterId, prescriberUserId: p.userId, number: `RX-${String(n).padStart(6, '0')}`, status: 'draft', note: dto.note, supplementary: true, supplementaryReason: dto.reason, createdBy: p.userId, rowVersion: 1 }).returning();
        const rows = dto.items.length ? await tx.insert(prescriptionItem).values(await this.items(tx, tenantId, rx!.id, dto.items)).returning() : [];
        await this.audit.record(tx, { action: 'prescription.created', category: 'change', resourceType: 'prescription', resourceId: rx!.id, newValue: { number: rx!.number, supplementary: true, reason: dto.reason, items: rows.map(itemView) }, metadata: { encounterId, patientId: e.patientId, supplementary: true } });
        return { ...rx!, items: rows.map(itemView), encounterRowVersion: null };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  private async load(tx: Tx, id: string) {
    const [rx] = await tx.select().from(prescription).where(eq(prescription.id, id)).limit(1);
    if (!rx) throw notFound('Prescription');
    const items = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, id)).orderBy(asc(prescriptionItem.sort));
    return { rx, items };
  }

  async get(id: string) {
    return this.db.withTenant(async (tx) => {
      const { rx, items } = await this.load(tx, id);
      await logRead(this.audit, tx, 'prescription.viewed', 'prescription', id, { patientId: rx.patientId });
      const d = (await dispenseSummary(tx, [rx])).get(rx.id)!;
      return { ...rx, dispenseStatus: d.dispenseStatus, dispenseCloseReason: d.closeReason, items: items.map((i) => ({ ...itemView(i), dispensedQuantity: d.dispensed.get(i.id) ?? 0 })) };
    });
  }

  async replaceItems(id: string, input: ItemInput[], rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const { e, rx } = await this.lockRx(tx, id, true);
        if (rx.status !== 'draft') throw new ConflictException({ code: 'PRESCRIPTION_LOCKED', message: 'Only a draft prescription can be edited; cancel and prescribe again' });
        this.mustBePrescriber(rx, p.userId);
        staleIf(rx.rowVersion !== rowVersion);
        const before = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, id)).orderBy(asc(prescriptionItem.sort));
        await tx.delete(prescriptionItem).where(eq(prescriptionItem.prescriptionId, id));
        const rows = input.length ? await tx.insert(prescriptionItem).values(await this.items(tx, tenantId, id, input)).returning() : [];
        const [after] = await tx.update(prescription).set({ rowVersion: rx.rowVersion + 1 }).where(eq(prescription.id, id)).returning();
        await this.audit.record(tx, { action: 'prescription.items_changed', category: 'change', resourceType: 'prescription', resourceId: id, oldValue: before.map(itemView), newValue: rows.map(itemView) });
        return { ...after!, items: rows.map(itemView), encounterRowVersion: await this.bumpIfOpen(tx, e, p.userId) };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException || e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  async updateNote(id: string, note: string | null, rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const { e, rx } = await this.lockRx(tx, id, true);
        this.mustBePrescriber(rx, p.userId);
        staleIf(rx.rowVersion !== rowVersion);
        const [after] = await tx.update(prescription).set({ note, rowVersion: rx.rowVersion + 1 }).where(eq(prescription.id, id)).returning();
        await this.bumpIfOpen(tx, e, p.userId);
        await this.audit.record(tx, { action: 'prescription.updated', category: 'change', resourceType: 'prescription', resourceId: id, oldValue: { note: rx.note }, newValue: { note } });
        return after!;
      });
    } catch (e) {
      if (e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** The hard warning's content: allergy status, active allergies, and lines that match one. */
  private async allergyFacts(tx: Tx, patientId: string, items: PrescriptionItemRow[], lock = false) {
    // When signing, hold the patient row (shared) so an allergy recorded at the same moment
    // waits for this signature — or this signature sees it. Recording an allergy locks the patient.
    const q = tx.select({ allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, patientId)).limit(1);
    const [pt] = lock ? await q.for('share') : await q;
    const active = await tx.select().from(allergy).where(and(eq(allergy.patientId, patientId), eq(allergy.status, 'active')));
    const medIds = items.map((i) => i.medicationId).filter((x): x is string => !!x);
    const meds = medIds.length ? await tx.select({ id: medication.id, genericName: medication.genericName }).from(medication).where(inArray(medication.id, medIds)) : [];
    const matches = allergyMatches(active, items.map((i) => ({ medicationName: i.medicationName, genericName: meds.find((m) => m.id === i.medicationId)?.genericName })));
    return { allergyStatus: pt?.allergyStatus ?? 'unknown', activeAllergies: active.map((a) => ({ id: a.id, substance: a.substance, severity: a.severity, reaction: a.reaction, category: a.category })), matches };
  }

  async allergyCheck(id: string) {
    return this.db.withTenant(async (tx) => {
      const { rx, items } = await this.load(tx, id);
      const facts = await this.allergyFacts(tx, rx.patientId, items);
      await logRead(this.audit, tx, 'prescription.allergy_checked', 'prescription', id, { patientId: rx.patientId, matches: facts.matches.length });
      return { ...facts, overrideRequired: facts.matches.length > 0 || facts.allergyStatus === 'unknown' };
    });
  }

  async finalize(id: string, dto: z.infer<typeof FinalizeRxSchema>) {
    const p = this.ctx.requirePrincipal();
    const mode = await this.practitioners.licenceMode();
    try {
      return await this.db.withTenant(async (tx) => {
        const { e, rx } = await this.lockRx(tx, id, true);
        if (rx.status !== 'draft') throw new ConflictException({ code: 'PRESCRIPTION_LOCKED', message: `This prescription is ${rx.status}` });
        this.mustBePrescriber(rx, p.userId);
        staleIf(rx.rowVersion !== dto.rowVersion);
        const items = await tx.select().from(prescriptionItem).where(eq(prescriptionItem.prescriptionId, id)).orderBy(asc(prescriptionItem.sort));
        if (!items.length) throw new BadRequestException({ code: 'PRESCRIPTION_EMPTY', message: 'Add at least one medication' });
        // FR-RX-003: enough detail to dispense and to take safely.
        const incomplete = items.flatMap((i, n) => [
          ...(!i.quantity ? [{ item: n + 1, field: 'quantity' }] : []),
          ...(!(i.dose && i.frequency) && !i.instructions ? [{ item: n + 1, field: 'dose_or_instructions' }] : []),
        ]);
        if (incomplete.length) throw new BadRequestException({ code: 'PRESCRIPTION_INCOMPLETE', message: 'Some lines need more detail', missing: incomplete });
        const facts = await this.allergyFacts(tx, rx.patientId, items, true);
        const overrideRequired = facts.matches.length > 0 || facts.allergyStatus === 'unknown';
        if (overrideRequired && !dto.overrideReason) {
          throw new ConflictException({ code: 'ALLERGY_WARNING', message: facts.matches.length ? 'A medication matches a recorded allergy' : 'Allergies have not been recorded for this patient', ...facts });
        }
        const [s] = await tx.select({ tz: site.timezone }).from(site).where(eq(site.id, rx.siteId)).limit(1);
        const [o] = await tx.select({ tz: organization.timezone }).from(organization).limit(1);
        const licence = await this.practitioners.checkLicence(tx, p.userId, todayIn(s?.tz ?? o?.tz ?? 'UTC'), mode);
        if (!licence.ok) PractitionersService.refuse(licence);
        if (rx.supplementary) {
          // The addendum is written onto a signed record: the permission is asked again here, not only when the draft was started.
          if (!p.permissions.has('clinical.amend')) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Adding to a signed visit needs the permission to amend signed records' });
          // The signed visit says that, and why, it was supplemented — before the signature, which the database
          // refuses without this row. The prescriber is the addendum's author.
          const text = supplementaryAddendum(rx.number, rx.supplementaryReason ?? '', items);
          await tx.insert(encounterAddendum).values({ organizationId: rx.organizationId, encounterId: e.id, text, authorUserId: p.userId, prescriptionId: rx.id });
          await this.audit.record(tx, { action: 'encounter.addendum_added', category: 'change', resourceType: 'encounter', resourceId: e.id, newValue: { text }, metadata: { patientId: rx.patientId, prescriptionId: rx.id, supplementary: true } });
        }
        const review: AllergyReview = { reviewedAt: new Date().toISOString(), allergyStatus: facts.allergyStatus, activeAllergies: facts.activeAllergies.map((a) => ({ id: a.id, substance: a.substance, severity: a.severity })), matches: facts.matches, overrideReason: overrideRequired ? dto.overrideReason! : null };
        const [after] = await tx.update(prescription).set({ status: 'finalized', finalizedAt: new Date(), finalizedBy: p.userId, allergyReview: review, rowVersion: rx.rowVersion + 1 }).where(eq(prescription.id, id)).returning();
        await this.audit.record(tx, { action: 'prescription.finalized', category: 'change', resourceType: 'prescription', resourceId: id, oldValue: { status: 'draft' }, newValue: { status: 'finalized', items: items.map(itemView) }, metadata: { patientId: rx.patientId, allergyMatches: facts.matches.length, allergyOverride: overrideRequired, supplementary: rx.supplementary, licenceWarning: 'warning' in licence ? licence.warning : null } });
        return { ...after!, items: items.map(itemView), encounterRowVersion: await this.bumpIfOpen(tx, e, p.userId) };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException || e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  async cancel(id: string, reason: string) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.cancelTx(id, reason, p.userId);
    } catch (e) {
      if (e instanceof ConflictException || e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  private cancelTx(id: string, reason: string, userId: string) {
    const p = { userId };
    return this.db.withTenant(async (tx) => {
      // A signed prescription can be cancelled after the visit is signed (with a reason, audited).
      const { e, rx } = await this.lockRx(tx, id, false);
      if (rx.status === 'cancelled') throw new ConflictException({ code: 'PRESCRIPTION_LOCKED', message: 'This prescription is already cancelled' });
      this.mustBePrescriber(rx, p.userId);
      const [after] = await tx.update(prescription).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: reason, rowVersion: rx.rowVersion + 1 }).where(eq(prescription.id, id)).returning();
      await this.audit.record(tx, { action: 'prescription.cancelled', category: 'change', resourceType: 'prescription', resourceId: id, oldValue: { status: rx.status }, newValue: { status: 'cancelled', reason }, metadata: { patientId: rx.patientId, encounterId: rx.encounterId, supplementary: rx.supplementary } });
      return { ...after!, encounterRowVersion: await this.bumpIfOpen(tx, e, p.userId) };
    });
  }

  /** BR-008: a prescription belongs to its prescriber; colleagues cancel and write their own. */
  private mustBePrescriber(rx: PrescriptionRow, userId: string) {
    if (rx.prescriberUserId !== userId) throw new ForbiddenException({ code: 'NOT_PRESCRIBER', message: 'Only the prescriber can change this prescription' });
  }

  /** FR-RX-006 history. */
  async forPatient(patientId: string) {
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const rxs = await tx.select({ rx: prescription, prescriberName: appUser.displayName }).from(prescription).innerJoin(appUser, eq(appUser.id, prescription.prescriberUserId)).where(and(eq(prescription.patientId, patientId))).orderBy(desc(prescription.createdAt)).limit(200);
      const items = rxs.length ? await tx.select().from(prescriptionItem).where(inArray(prescriptionItem.prescriptionId, rxs.map((r) => r.rx.id))).orderBy(asc(prescriptionItem.sort)) : [];
      await logRead(this.audit, tx, 'patient.prescriptions_viewed', 'patient', patientId, { results: rxs.length });
      const ds = await dispenseSummary(tx, rxs.map((r) => r.rx));
      return rxs.map((r) => {
        const d = ds.get(r.rx.id)!;
        return { ...r.rx, prescriberName: r.prescriberName, dispenseStatus: d.dispenseStatus, dispenseCloseReason: d.closeReason, items: items.filter((i) => i.prescriptionId === r.rx.id).map((i) => ({ ...itemView(i), dispensedQuantity: d.dispensed.get(i.id) ?? 0 })) };
      });
    });
  }

  /** FR-RX-008: printable prescription with clinic identity and patient instructions. */
  /**
   * FR-RX-008 with the clinic's template (FR-ADM-011): the optional fields — the patient's
   * address, allergies, the visit's diagnoses, the prescriber's licence — are read only when the
   * template prints them.
   */
  async print(id: string) {
    const siteId = await this.db.withTenant(async (tx) => (await tx.select({ siteId: prescription.siteId }).from(prescription).where(eq(prescription.id, id)).limit(1))[0]?.siteId);
    if (!siteId) throw notFound('Prescription');
    const tpl = await this.templates.forSite(siteId);
    const show = tpl.prescription;
    return this.db.withTenant(async (tx) => {
      const { rx, items } = await this.load(tx, id);
      if (rx.status !== 'finalized') throw new ConflictException({ code: 'PRESCRIPTION_NOT_FINAL', message: 'Only a finalized prescription is printed' });
      const [pt] = await tx.select().from(patient).where(eq(patient.id, rx.patientId)).limit(1);
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, facilityIdentifier: organization.facilityIdentifier, facilityIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, rx.siteId)).limit(1);
      const [prescriber] = await tx.select({ name: appUser.displayName, licenseNumber: practitioner.licenseNumber }).from(appUser).leftJoin(practitioner, eq(practitioner.userId, appUser.id)).where(eq(appUser.id, rx.prescriberUserId)).limit(1);
      const allergies = show.showAllergies && pt
        ? (await tx.select({ substance: allergy.substance, severity: allergy.severity }).from(allergy).where(and(eq(allergy.patientId, pt.id), eq(allergy.status, 'active'))).orderBy(asc(allergy.substance)))
        : undefined;
      const diagnoses = show.showDiagnoses
        ? (await tx.select({ code: encounterDiagnosis.code, display: encounterDiagnosis.display, rank: encounterDiagnosis.rank }).from(encounterDiagnosis).where(and(eq(encounterDiagnosis.encounterId, rx.encounterId), sql`${encounterDiagnosis.certainty} <> 'differential'`)).orderBy(sql`case ${encounterDiagnosis.rank} when 'primary' then 0 else 1 end`, asc(encounterDiagnosis.createdAt)))
        : undefined;
      await logRead(this.audit, tx, 'prescription.printed', 'prescription', id, { patientId: rx.patientId });
      return {
        template: { header: tpl.header, document: show },
        clinic: org,
        site: s,
        number: rx.number,
        finalizedAt: rx.finalizedAt,
        prescriber: prescriber?.name ?? null,
        prescriberLicense: show.showLicense ? (prescriber?.licenseNumber ?? null) : undefined,
        patient: pt ? { mrn: pt.mrn, displayName: displayName(pt), sex: pt.sex, dateOfBirth: pt.dateOfBirth, ...(show.showPatientAddress ? { address: pt.address } : {}), ...(show.showAllergies ? { allergyStatus: pt.allergyStatus } : {}) } : null,
        allergies,
        diagnoses,
        note: rx.note,
        items: items.map(itemView),
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class PrescriptionsController {
  constructor(@Inject(PrescriptionsService) private readonly svc: PrescriptionsService) {}

  @Post('encounters/:id/prescriptions')
  @HttpCode(201)
  @RequirePermission('prescriptions.create')
  create(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CreateRxSchema)) dto: z.infer<typeof CreateRxSchema>) {
    return this.svc.create(id, dto);
  }

  /** A prescription on a signed visit (reason required); the route needs `prescriptions.create`, the service also `clinical.amend`. */
  @Post('encounters/:id/supplementary-prescriptions')
  @HttpCode(201)
  @RequirePermission('prescriptions.create')
  createSupplementary(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CreateSupplementarySchema)) dto: z.infer<typeof CreateSupplementarySchema>) {
    return this.svc.createSupplementary(id, dto);
  }

  @Get('prescriptions/:id')
  @RequirePermission('prescriptions.read', 'clinical.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Put('prescriptions/:id/items')
  @RequirePermission('prescriptions.create')
  items(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ItemsSchema)) dto: z.infer<typeof ItemsSchema>) {
    return this.svc.replaceItems(id, dto.items, dto.rowVersion);
  }

  @Patch('prescriptions/:id')
  @RequirePermission('prescriptions.create')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(z.object({ note: OptText(1000), rowVersion: z.number().int().positive() }))) dto: { note: string | null; rowVersion: number }) {
    return this.svc.updateNote(id, dto.note, dto.rowVersion);
  }

  @Get('prescriptions/:id/allergy-check')
  @RequirePermission('prescriptions.create')
  allergyCheck(@Param('id', Id) id: string) {
    return this.svc.allergyCheck(id);
  }

  @Post('prescriptions/:id/finalize')
  @HttpCode(200)
  @RequirePermission('prescriptions.create')
  finalize(@Param('id', Id) id: string, @Body(new ZodValidationPipe(FinalizeRxSchema)) dto: z.infer<typeof FinalizeRxSchema>) {
    return this.svc.finalize(id, dto);
  }

  @Post('prescriptions/:id/cancel')
  @HttpCode(200)
  @RequirePermission('prescriptions.create')
  cancel(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CancelSchema)) dto: { reason: string }) {
    return this.svc.cancel(id, dto.reason);
  }

  @Get('prescriptions/:id/print')
  @RequirePermission('prescriptions.read', 'clinical.read')
  print(@Param('id', Id) id: string) {
    return this.svc.print(id);
  }

  @Get('patients/:id/prescriptions')
  @RequirePermission('prescriptions.read', 'clinical.read')
  forPatient(@Param('id', Id) id: string) {
    return this.svc.forPatient(id);
  }
}
