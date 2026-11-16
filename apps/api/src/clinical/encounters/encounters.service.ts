import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service.js';
import { ConfigService } from '../../configuration/config.service.js';
import { DocumentTemplatesService } from '../../configuration/document-templates.js';
import {
  allergy,
  appUser,
  code,
  codeSystem,
  diagnosticOrder,
  encounter,
  encounterAddendum,
  encounterDiagnosis,
  encounterProcedure,
  encounterVersion,
  organization,
  patient,
  prescription,
  prescriptionItem,
  queueTicket,
  site,
  systemCode,
  systemCodeSystem,
  vitalSign,
  type EncounterNote,
  type EncounterRow,
  type VitalKind,
} from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext, type Principal } from '../../tenant/tenant-context.js';
import { enabledBundledSets } from '../catalogs/catalogs.service.js';
import { bumpEncounter, canSignEncounters, displayName, hasAny, logRead, notFound, resolveSite, rethrowDbGuard, staleIf, todayIn } from '../clinical-common.js';
import { dispenseSummary } from '../../pharmacy/pharmacy-common.js';
import { PractitionersService } from '../practitioners/practitioners.js';
import { missingContent, normalizeVitals, NURSE_FIELDS, NURSE_NOTE_SECTIONS, type VitalInput } from './clinical-rules.js';

const OPEN = ['draft', 'in_progress'] as const;
const SIGNED = ['finalized', 'amended', 'closed'] as const;
const isOpen = (s: string) => (OPEN as readonly string[]).includes(s);

const ONE_PER_TICKET = { encounter_one_per_ticket: { code: 'ENCOUNTER_EXISTS', message: 'An encounter is already open for this queue ticket' } };

export interface DiagnosisInput {
  codeId?: string | null;
  display?: string | null;
  rank?: 'primary' | 'secondary';
  certainty?: 'confirmed' | 'provisional' | 'differential';
  note?: string | null;
}
export interface ProcedureInput {
  codeId?: string | null;
  display?: string | null;
  performedAt?: string | null;
  note?: string | null;
}
export interface ContentChanges {
  chiefComplaint?: string | null;
  reasonForVisit?: string | null;
  note?: EncounterNote;
}

/**
 * Clinical encounter (FR-CLN-001…011, 013…016; BR-006, BR-007; BRD §4.4, UC-03).
 * The database enforces the lock on signed content (migration 0006); this service decides
 * who may write which section, validates required content, signs, and versions.
 */
@Injectable()
export class EncountersService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
    @Inject(PractitionersService) private readonly practitioners: PractitionersService,
    @Inject(DocumentTemplatesService) private readonly templates: DocumentTemplatesService,
  ) {}

  private principal(): Principal {
    return this.ctx.requirePrincipal();
  }

  private async lockOpen(tx: Tx, id: string): Promise<EncounterRow> {
    const [e] = await tx.select().from(encounter).where(eq(encounter.id, id)).for('update').limit(1);
    if (!e) throw notFound('Encounter');
    if (!isOpen(e.status)) throw new ConflictException({ code: 'ENCOUNTER_LOCKED', message: `This encounter is ${e.status}; record a correction or an addendum` });
    return e;
  }

  // ---- start -------------------------------------------------------------------------------

  /**
   * A practitioner (clinical.write) starts a consultation: status in_progress, responsible =
   * themself. A nurse (authorized sections only) opens a DRAFT for triage — vital signs,
   * chief complaint — for the practitioner named on the queue ticket or in the request.
   */
  async start(dto: { patientId: string; queueTicketId?: string | null; practitionerUserId?: string | null; siteId?: string }) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    const practitionerStarts = p.permissions.has('clinical.write');
    try {
      return await this.db.withTenant(async (tx) => {
        const [pt] = await tx.select({ id: patient.id, status: patient.status }).from(patient).where(eq(patient.id, dto.patientId)).limit(1);
        if (!pt) throw notFound('Patient');
        if (pt.status !== 'active') throw new ConflictException({ code: 'PATIENT_NOT_ACTIVE', message: 'Only an active patient can be seen' });
        let ticket: typeof queueTicket.$inferSelect | undefined;
        if (dto.queueTicketId) {
          [ticket] = await tx.select().from(queueTicket).where(eq(queueTicket.id, dto.queueTicketId)).for('update').limit(1);
          if (!ticket || ticket.patientId !== dto.patientId) throw notFound('Queue ticket');
          if (!['waiting', 'called'].includes(ticket.status)) throw new ConflictException({ code: 'QUEUE_STATE', message: `This ticket is ${ticket.status}` });
        }
        const siteId = ticket?.siteId ?? (await resolveSite(tx, p, dto.siteId));
        const responsible = practitionerStarts ? p.userId : (dto.practitionerUserId ?? ticket?.practitionerUserId ?? null);
        if (!responsible) throw new BadRequestException({ code: 'PRACTITIONER_REQUIRED', message: 'Choose the practitioner this patient will see' });
        if (responsible !== p.userId && !(await canSignEncounters(tx, responsible))) throw new BadRequestException({ code: 'PRACTITIONER_INVALID', message: 'Choose an active practitioner who can sign encounters' });
        const [row] = await tx
          .insert(encounter)
          .values({ organizationId: tenantId, siteId, patientId: dto.patientId, practitionerUserId: responsible, queueTicketId: ticket?.id ?? null, status: practitionerStarts ? 'in_progress' : 'draft', note: {}, version: 0, createdBy: p.userId, updatedBy: p.userId, rowVersion: 1 })
          .returning();
        if (ticket) await tx.update(queueTicket).set({ status: 'in_consultation', encounterId: row!.id, calledAt: ticket.calledAt ?? new Date(), calledBy: ticket.calledBy ?? p.userId }).where(eq(queueTicket.id, ticket.id));
        await this.audit.record(tx, { action: 'encounter.started', category: 'change', resourceType: 'encounter', resourceId: row!.id, newValue: { status: row!.status, practitionerUserId: responsible }, metadata: { patientId: dto.patientId, queueTicketId: ticket?.id ?? null } });
        return { id: row!.id, status: row!.status, rowVersion: row!.rowVersion };
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, ONE_PER_TICKET);
    }
  }

  /** A nurse's triage draft becomes the practitioner's consultation. */
  async takeOver(id: string) {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      const e = await this.lockOpen(tx, id);
      if (e.status !== 'draft') throw new ConflictException({ code: 'ENCOUNTER_STATE', message: 'This consultation is already in progress' });
      const [after] = await tx.update(encounter).set({ status: 'in_progress', practitionerUserId: p.userId, updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
      await this.audit.record(tx, { action: 'encounter.consultation_started', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: { status: e.status, practitionerUserId: e.practitionerUserId }, newValue: { status: 'in_progress', practitionerUserId: p.userId } });
      return { id, status: after!.status, rowVersion: after!.rowVersion };
    });
  }

  // ---- read ----------------------------------------------------------------------------------

  /**
   * The encounter's content as one object. `snapshot` = what a signed VERSION holds: supplementary prescriptions (written
   * after sign-off, announced by an addendum) are left out, so a correction never freezes an unsigned draft of one into
   * the immutable record and version 1 and version 2 stay comparable. The live view (`get`) lists them.
   */
  private async assemble(tx: Tx, e: EncounterRow, snapshot = false) {
    const [pt] = await tx.select().from(patient).where(eq(patient.id, e.patientId)).limit(1);
    const allergies = await tx.select().from(allergy).where(and(eq(allergy.patientId, e.patientId), eq(allergy.status, 'active'))).orderBy(asc(allergy.substance));
    const diagnoses = await tx.select().from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, e.id)).orderBy(sql`case when ${encounterDiagnosis.rank} = 'primary' then 0 else 1 end`, asc(encounterDiagnosis.createdAt));
    const procedures = await tx.select().from(encounterProcedure).where(eq(encounterProcedure.encounterId, e.id)).orderBy(asc(encounterProcedure.performedAt));
    const vitals = await tx.select().from(vitalSign).where(and(eq(vitalSign.encounterId, e.id), eq(vitalSign.status, 'final'))).orderBy(asc(vitalSign.measuredAt), asc(vitalSign.kind));
    const rxs = await tx.select().from(prescription).where(and(eq(prescription.encounterId, e.id), snapshot ? eq(prescription.supplementary, false) : undefined)).orderBy(asc(prescription.createdAt));
    const items = rxs.length ? await tx.select().from(prescriptionItem).where(inArray(prescriptionItem.prescriptionId, rxs.map((r) => r.id))).orderBy(asc(prescriptionItem.sort)) : [];
    const dispensing = await dispenseSummary(tx, rxs);
    const people = await tx.select({ id: appUser.id, name: appUser.displayName }).from(appUser).where(inArray(appUser.id, [e.practitionerUserId, ...(e.finalizedBy ? [e.finalizedBy] : [])]));
    const nameOf = (uid: string | null) => people.find((x) => x.id === uid)?.name ?? null;
    return {
      encounter: {
        id: e.id,
        status: e.status,
        siteId: e.siteId,
        patientId: e.patientId,
        practitionerUserId: e.practitionerUserId,
        practitionerName: nameOf(e.practitionerUserId),
        queueTicketId: e.queueTicketId,
        chiefComplaint: e.chiefComplaint,
        reasonForVisit: e.reasonForVisit,
        note: e.note,
        allergiesReviewedAt: e.allergiesReviewedAt,
        allergiesReviewedBy: e.allergiesReviewedBy,
        startedAt: e.startedAt,
        finalizedAt: e.finalizedAt,
        finalizedBy: e.finalizedBy,
        finalizedByName: nameOf(e.finalizedBy),
        version: e.version,
        closedAt: e.closedAt,
        cancelledAt: e.cancelledAt,
        cancelReason: e.cancelReason,
        updatedAt: e.updatedAt,
        rowVersion: e.rowVersion,
      },
      patient: pt
        ? { id: pt.id, mrn: pt.mrn, displayName: displayName(pt), givenName: pt.givenName, familyName: pt.familyName, sex: pt.sex, dateOfBirth: pt.dateOfBirth, birthDateEstimated: pt.birthDateEstimated, phone: pt.phone, identityIncomplete: pt.identityIncomplete, status: pt.status, allergyStatus: pt.allergyStatus }
        : null,
      allergies: allergies.map((a) => ({ id: a.id, category: a.category, substance: a.substance, reaction: a.reaction, severity: a.severity })),
      diagnoses: diagnoses.map((d) => ({ id: d.id, codeId: d.codeId ?? d.systemCodeId, codeSystem: d.codeSystem, code: d.code, display: d.display, rank: d.rank, certainty: d.certainty, note: d.note })),
      procedures: procedures.map((x) => ({ id: x.id, codeId: x.codeId, codeSystem: x.codeSystem, code: x.code, display: x.display, performerUserId: x.performerUserId, performedAt: x.performedAt, note: x.note })),
      vitals: vitals.map((v) => ({ id: v.id, panelId: v.panelId, kind: v.kind, value: Number(v.value), unit: v.unit, measuredAt: v.measuredAt, recordedBy: v.recordedBy })),
      prescriptions: rxs.map((r) => ({ id: r.id, number: r.number, status: r.status, prescriberUserId: r.prescriberUserId, finalizedAt: r.finalizedAt, cancelReason: r.cancelReason, supplementary: r.supplementary, supplementaryReason: r.supplementaryReason, dispenseStatus: dispensing.get(r.id)?.dispenseStatus ?? r.status, items: items.filter((i) => i.prescriptionId === r.id).map((i) => ({ ...i, dose: i.dose === null ? null : Number(i.dose), duration: i.duration === null ? null : Number(i.duration), quantity: i.quantity === null ? null : Number(i.quantity), dispensedQuantity: dispensing.get(r.id)?.dispensed.get(i.id) ?? 0 })) })),
    };
  }

  private async missing(tx: Tx, e: EncounterRow, required: string[]) {
    const [pt] = await tx.select({ givenName: patient.givenName, familyName: patient.familyName, identityIncomplete: patient.identityIncomplete }).from(patient).where(eq(patient.id, e.patientId)).limit(1);
    const dx = await tx.select({ rank: encounterDiagnosis.rank }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, e.id));
    const [{ n: vitalCount }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(vitalSign).where(and(eq(vitalSign.encounterId, e.id), eq(vitalSign.status, 'final')))) as [{ n: number }];
    const [{ n: drafts }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(prescription).where(and(eq(prescription.encounterId, e.id), eq(prescription.status, 'draft')))) as [{ n: number }];
    return missingContent(required, e, { patientNamed: !!(pt?.givenName || pt?.familyName), patientFlaggedIncomplete: !!pt?.identityIncomplete, vitalCount, diagnoses: dx, draftPrescriptions: drafts });
  }

  private async rules() {
    const [required, windowHours] = await Promise.all([this.config.get<string[]>('regulatory.required_encounter_fields'), this.config.get<number>('regulatory.correction_window_hours')]);
    return { required, windowHours };
  }

  async get(id: string) {
    const { required, windowHours } = await this.rules();
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select().from(encounter).where(eq(encounter.id, id)).limit(1);
      if (!e) throw notFound('Encounter');
      const view = await this.assemble(tx, e);
      const missing = isOpen(e.status) ? await this.missing(tx, e, required) : [];
      const versions = await tx.select({ version: encounterVersion.version, kind: encounterVersion.kind, reason: encounterVersion.reason, signedBy: encounterVersion.signedBy, signedAt: encounterVersion.signedAt }).from(encounterVersion).where(eq(encounterVersion.encounterId, id)).orderBy(asc(encounterVersion.version));
      const addenda = await tx.select().from(encounterAddendum).where(eq(encounterAddendum.encounterId, id)).orderBy(asc(encounterAddendum.createdAt));
      const correctableUntil = e.finalizedAt && windowHours > 0 ? new Date(e.finalizedAt.getTime() + windowHours * 3_600_000) : null;
      await logRead(this.audit, tx, 'encounter.viewed', 'encounter', id, { patientId: e.patientId, status: e.status });
      return { ...view, missing, versions, addenda, correction: { windowHours, correctableUntil, allowed: !!correctableUntil && correctableUntil.getTime() > Date.now() && e.status !== 'closed' } };
    });
  }

  /** Visit history (FR-PAT-005): newest first, with the primary diagnosis. */
  async forPatient(patientId: string) {
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const rows = await tx
        .select({ id: encounter.id, status: encounter.status, startedAt: encounter.startedAt, finalizedAt: encounter.finalizedAt, version: encounter.version, chiefComplaint: encounter.chiefComplaint, practitionerName: appUser.displayName, primaryDiagnosis: sql<string | null>`(select coalesce(d.code || ' ' || d.display, d.display) from encounter_diagnosis d where d.encounter_id = ${encounter.id} and d.rank = 'primary' limit 1)` })
        .from(encounter)
        .innerJoin(appUser, eq(appUser.id, encounter.practitionerUserId))
        .where(eq(encounter.patientId, patientId))
        .orderBy(desc(encounter.startedAt));
      await logRead(this.audit, tx, 'patient.encounters_viewed', 'patient', patientId, { results: rows.length });
      return rows;
    });
  }

  /**
   * Practitioner worklist. `open`: encounters still being written (draft triage or in progress), oldest first.
   * `signed`: visits signed in the last 7 days (finalized, amended or closed), newest first — where a practitioner
   * finds a visit again to add an addendum or a supplementary prescription (older ones: the patient's Visits tab).
   */
  async openList(mine: boolean, view: 'open' | 'signed' = 'open') {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      const signed = view === 'signed';
      const where = signed
        ? [inArray(encounter.status, ['finalized', 'amended', 'closed']), sql`${encounter.finalizedAt} >= now() - interval '7 days'`]
        : [inArray(encounter.status, ['draft', 'in_progress'])];
      if (mine) where.push(eq(encounter.practitionerUserId, p.userId));
      const rows = await tx
        .select({ id: encounter.id, status: encounter.status, startedAt: encounter.startedAt, finalizedAt: encounter.finalizedAt, patientId: encounter.patientId, mrn: patient.mrn, givenName: patient.givenName, familyName: patient.familyName, practitionerUserId: encounter.practitionerUserId, practitionerName: appUser.displayName, queueLabel: queueTicket.label })
        .from(encounter)
        .innerJoin(patient, eq(patient.id, encounter.patientId))
        .innerJoin(appUser, eq(appUser.id, encounter.practitionerUserId))
        .leftJoin(queueTicket, eq(queueTicket.id, encounter.queueTicketId))
        .where(and(...where))
        .orderBy(signed ? desc(encounter.finalizedAt) : asc(encounter.startedAt))
        // The open list was never capped (it is the work in progress); the signed one is a recent-visits list.
        .limit(signed ? 200 : 100_000);
      await logRead(this.audit, tx, 'encounter.worklist_viewed', 'encounter', undefined, { results: rows.length, mine, view });
      return rows.map((r) => ({ ...r, patientName: displayName(r) }));
    });
  }

  /** Vital-sign series across encounters (FR-CLN-002 time series). */
  async vitalSeries(patientId: string, kinds: VitalKind[] | undefined) {
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const where = [eq(vitalSign.patientId, patientId), eq(vitalSign.status, 'final')];
      if (kinds?.length) where.push(inArray(vitalSign.kind, kinds));
      const rows = await tx.select({ kind: vitalSign.kind, value: vitalSign.value, unit: vitalSign.unit, measuredAt: vitalSign.measuredAt, panelId: vitalSign.panelId, encounterId: vitalSign.encounterId }).from(vitalSign).where(and(...where)).orderBy(desc(vitalSign.measuredAt)).limit(500);
      await logRead(this.audit, tx, 'patient.vitals_viewed', 'patient', patientId, { results: rows.length });
      return rows.map((r) => ({ ...r, value: Number(r.value) }));
    });
  }

  // ---- write (open encounters only) ------------------------------------------------------------

  /** Autosave target (FR-CLN-018). Nurses may write only their authorized sections. */
  async update(id: string, dto: ContentChanges & { rowVersion: number }) {
    const p = this.principal();
    const full = p.permissions.has('clinical.write');
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockOpen(tx, id);
        staleIf(e.rowVersion !== dto.rowVersion);
        if (!full) {
          const forbidden = [
            ...Object.keys(dto).filter((k) => k !== 'note' && k !== 'rowVersion' && !NURSE_FIELDS.includes(k) && (dto as unknown as Record<string, unknown>)[k] !== undefined),
            ...Object.keys(dto.note ?? {}).filter((k) => !NURSE_NOTE_SECTIONS.includes(k as keyof EncounterNote)),
          ];
          if (forbidden.length) throw new ForbiddenException({ code: 'SECTION_FORBIDDEN', message: 'Your role may not write these sections', sections: forbidden });
        }
        const note: EncounterNote = { ...e.note, ...(dto.note ?? {}) };
        const set = {
          ...(dto.chiefComplaint !== undefined ? { chiefComplaint: dto.chiefComplaint } : {}),
          ...(dto.reasonForVisit !== undefined ? { reasonForVisit: dto.reasonForVisit } : {}),
          ...(dto.note ? { note } : {}),
          updatedBy: p.userId,
          rowVersion: e.rowVersion + 1,
        };
        const [after] = await tx.update(encounter).set(set).where(eq(encounter.id, id)).returning();
        const changed = ['chiefComplaint', 'reasonForVisit', 'note'].filter((k) => JSON.stringify((e as Record<string, unknown>)[k]) !== JSON.stringify((after as Record<string, unknown>)[k]));
        if (changed.length) {
          await this.audit.record(tx, { action: 'encounter.updated', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: Object.fromEntries(changed.map((k) => [k, (e as Record<string, unknown>)[k]])), newValue: Object.fromEntries(changed.map((k) => [k, (after as Record<string, unknown>)[k]])) });
        }
        return { id, rowVersion: after!.rowVersion, updatedAt: after!.updatedAt };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  /** Allergy acknowledgement gate: the clinician confirms they saw the allergies (or that none are known). */
  async acknowledgeAllergies(id: string) {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      const e = await this.lockOpen(tx, id);
      const active = await tx.select({ substance: allergy.substance, severity: allergy.severity }).from(allergy).where(and(eq(allergy.patientId, e.patientId), eq(allergy.status, 'active')));
      const [pt] = await tx.select({ allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, e.patientId)).limit(1);
      const [after] = await tx.update(encounter).set({ allergiesReviewedAt: new Date(), allergiesReviewedBy: p.userId, updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
      await this.audit.record(tx, { action: 'encounter.allergies_acknowledged', category: 'change', resourceType: 'encounter', resourceId: id, metadata: { patientId: e.patientId, allergyStatus: pt?.allergyStatus, allergies: active } });
      return { allergiesReviewedAt: after!.allergiesReviewedAt, allergiesReviewedBy: p.userId, rowVersion: after!.rowVersion };
    });
  }

  async recordVitals(id: string, dto: { measuredAt?: string | null; readings: VitalInput[] }) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    const values = normalizeVitals(dto.readings);
    const measuredAt = dto.measuredAt ? new Date(dto.measuredAt) : new Date();
    if (measuredAt.getTime() > Date.now() + 5 * 60_000) throw new BadRequestException({ code: 'VITALS_INVALID', message: 'A measurement cannot be in the future' });
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockOpen(tx, id);
        const panelId = randomUUID();
        const rows = await tx.insert(vitalSign).values(values.map((v) => ({ organizationId: tenantId, siteId: e.siteId, patientId: e.patientId, encounterId: id, panelId, kind: v.kind, value: String(v.value), unit: v.unit, measuredAt, status: 'final' as const, recordedBy: p.userId }))).returning();
        await this.audit.record(tx, { action: 'vitals.recorded', category: 'change', resourceType: 'encounter', resourceId: id, newValue: values, metadata: { patientId: e.patientId, panelId } });
        const rowVersion = await bumpEncounter(tx, id, p.userId);
        return { panelId, measuredAt, readings: rows.map((r) => ({ id: r.id, kind: r.kind, value: Number(r.value), unit: r.unit })), rowVersion };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  async voidVitals(id: string, panelId: string) {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      await this.lockOpen(tx, id);
      const rows = await tx.update(vitalSign).set({ status: 'entered_in_error' }).where(and(eq(vitalSign.encounterId, id), eq(vitalSign.panelId, panelId), eq(vitalSign.status, 'final'))).returning({ id: vitalSign.id, kind: vitalSign.kind, value: vitalSign.value });
      if (!rows.length) throw notFound('Vital sign reading');
      await this.audit.record(tx, { action: 'vitals.entered_in_error', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: rows, metadata: { panelId } });
      return { panelId, voided: rows.length, rowVersion: await bumpEncounter(tx, id, p.userId) };
    });
  }

  /**
   * A code of the clinic's active sets, or of a bundled set the clinic codes with (any edition:
   * search offers the current one; a diagnosis coded with an older edition can be sent again).
   * `kept`: codes already on the record being corrected — kept even if their set was switched
   * off since, so a correction never forces re-coding what it does not change.
   */
  private async resolveCode(tx: Tx, kind: 'diagnosis' | 'procedure', codeId: string, kept?: Set<string>) {
    const [c] = await tx.select({ id: code.id, code: code.code, display: code.display, system: codeSystem.key, version: codeSystem.version, kind: codeSystem.kind, active: codeSystem.active }).from(code).innerJoin(codeSystem, eq(codeSystem.id, code.codeSystemId)).where(eq(code.id, codeId)).limit(1);
    if (c) {
      if (c.kind !== kind || (!c.active && !kept?.has(codeId))) throw notFound('Code');
      return { ...c, source: 'clinic' as const };
    }
    const [b] = await tx
      .select({ id: systemCode.id, code: systemCode.code, display: systemCode.display, system: systemCodeSystem.key, version: systemCodeSystem.version, kind: systemCodeSystem.kind })
      .from(systemCode)
      .innerJoin(systemCodeSystem, eq(systemCodeSystem.id, systemCode.systemId))
      .where(eq(systemCode.id, codeId))
      .limit(1);
    if (!b || b.kind !== kind || (!kept?.has(codeId) && !(await enabledBundledSets(this.config, tx)).includes(b.system))) throw notFound('Code');
    return { id: b.id, code: b.code, display: b.display, system: b.system, version: b.version, kind: b.kind, active: true, source: 'bundled' as const };
  }

  async addDiagnosis(id: string, dto: DiagnosisInput) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockOpen(tx, id);
        const row = await this.insertDiagnosis(tx, tenantId, e.id, p.userId, dto);
        await this.audit.record(tx, { action: 'diagnosis.added', category: 'change', resourceType: 'encounter', resourceId: id, newValue: row });
        // Same shape as the encounter view: codeId is the clinic code or the bundled code.
        return { ...row, codeId: row.codeId ?? row.systemCodeId, rowVersion: await bumpEncounter(tx, id, p.userId) };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  private async insertDiagnosis(tx: Tx, tenantId: string, encounterId: string, userId: string, dto: DiagnosisInput, kept?: Set<string>) {
    let coded: Awaited<ReturnType<EncountersService['resolveCode']>> | undefined;
    if (dto.codeId) coded = await this.resolveCode(tx, 'diagnosis', dto.codeId, kept);
    const display = coded?.display ?? dto.display?.trim();
    if (!display) throw new BadRequestException({ code: 'DIAGNOSIS_INVALID', message: 'Choose a code or describe the diagnosis' });
    const existing = await tx.select({ id: encounterDiagnosis.id, rank: encounterDiagnosis.rank }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, encounterId));
    // The first diagnosis is primary; naming a new primary demotes the old one.
    const rank = dto.rank ?? (existing.some((d) => d.rank === 'primary') ? 'secondary' : 'primary');
    if (rank === 'primary') await tx.update(encounterDiagnosis).set({ rank: 'secondary' }).where(and(eq(encounterDiagnosis.encounterId, encounterId), eq(encounterDiagnosis.rank, 'primary')));
    const [row] = await tx
      .insert(encounterDiagnosis)
      .values({ organizationId: tenantId, encounterId, codeId: coded?.source === 'clinic' ? coded.id : null, systemCodeId: coded?.source === 'bundled' ? coded.id : null, codeSystem: coded ? `${coded.system}@${coded.version}` : null, code: coded?.code ?? null, display, rank, certainty: dto.certainty ?? 'confirmed', note: dto.note ?? null, createdBy: userId })
      .returning();
    return row!;
  }

  async updateDiagnosis(id: string, dxId: string, dto: { rank?: 'primary' | 'secondary'; certainty?: 'confirmed' | 'provisional' | 'differential'; note?: string | null }) {
    const p = this.principal();
    try {
      return await this.db.withTenant(async (tx) => {
        await this.lockOpen(tx, id);
        const [before] = await tx.select().from(encounterDiagnosis).where(and(eq(encounterDiagnosis.id, dxId), eq(encounterDiagnosis.encounterId, id))).limit(1);
        if (!before) throw notFound('Diagnosis');
        if (dto.rank === 'primary') await tx.update(encounterDiagnosis).set({ rank: 'secondary' }).where(and(eq(encounterDiagnosis.encounterId, id), eq(encounterDiagnosis.rank, 'primary'), ne(encounterDiagnosis.id, dxId)));
        const [after] = await tx.update(encounterDiagnosis).set(dto).where(eq(encounterDiagnosis.id, dxId)).returning();
        await this.audit.record(tx, { action: 'diagnosis.updated', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: before, newValue: after });
        return { ...after!, rowVersion: await bumpEncounter(tx, id, p.userId) };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  async removeDiagnosis(id: string, dxId: string) {
    const p = this.principal();
    try {
      return await this.db.withTenant(async (tx) => {
        await this.lockOpen(tx, id);
        const [before] = await tx.delete(encounterDiagnosis).where(and(eq(encounterDiagnosis.id, dxId), eq(encounterDiagnosis.encounterId, id))).returning();
        if (!before) throw notFound('Diagnosis');
        if (before.rank === 'primary') {
          const [next] = await tx.select({ id: encounterDiagnosis.id }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, id)).orderBy(asc(encounterDiagnosis.createdAt)).limit(1);
          if (next) await tx.update(encounterDiagnosis).set({ rank: 'primary' }).where(eq(encounterDiagnosis.id, next.id));
        }
        await this.audit.record(tx, { action: 'diagnosis.removed', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: before });
        return { id: dxId, removed: true, rowVersion: await bumpEncounter(tx, id, p.userId) };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  async addProcedure(id: string, dto: ProcedureInput) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        await this.lockOpen(tx, id);
        const row = await this.insertProcedure(tx, tenantId, id, p.userId, dto);
        await this.audit.record(tx, { action: 'procedure.added', category: 'change', resourceType: 'encounter', resourceId: id, newValue: row });
        return { ...row, rowVersion: await bumpEncounter(tx, id, p.userId) };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  private async insertProcedure(tx: Tx, tenantId: string, encounterId: string, userId: string, dto: ProcedureInput, kept?: Set<string>) {
    let coded: Awaited<ReturnType<EncountersService['resolveCode']>> | undefined;
    if (dto.codeId) coded = await this.resolveCode(tx, 'procedure', dto.codeId, kept);
    // No procedure set is bundled; encounter_procedure links clinic codes only.
    if (coded?.source === 'bundled') throw notFound('Code');
    const display = coded?.display ?? dto.display?.trim();
    if (!display) throw new BadRequestException({ code: 'PROCEDURE_INVALID', message: 'Choose a code or describe the procedure' });
    const [row] = await tx
      .insert(encounterProcedure)
      .values({ organizationId: tenantId, encounterId, codeId: coded?.id ?? null, codeSystem: coded ? `${coded.system}@${coded.version}` : null, code: coded?.code ?? null, display, performerUserId: userId, performedAt: dto.performedAt ? new Date(dto.performedAt) : new Date(), note: dto.note ?? null, createdBy: userId })
      .returning();
    return row!;
  }

  async removeProcedure(id: string, procId: string) {
    const p = this.principal();
    try {
      return await this.db.withTenant(async (tx) => {
        await this.lockOpen(tx, id);
        const [before] = await tx.delete(encounterProcedure).where(and(eq(encounterProcedure.id, procId), eq(encounterProcedure.encounterId, id))).returning();
        if (!before) throw notFound('Procedure');
        await this.audit.record(tx, { action: 'procedure.removed', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: before });
        return { id: procId, removed: true, rowVersion: await bumpEncounter(tx, id, p.userId) };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  // ---- sign-off, correction, addendum, close, cancel ------------------------------------------

  private async siteToday(tx: Tx, siteId: string): Promise<string> {
    const [s] = await tx.select({ tz: site.timezone }).from(site).where(eq(site.id, siteId)).limit(1);
    const [o] = await tx.select({ tz: organization.timezone }).from(organization).limit(1);
    return todayIn(s?.tz ?? o?.tz ?? 'UTC');
  }

  /** FR-CLN-007/016, UC-03: validate required content, check licence, sign version 1. */
  async finalize(id: string, rowVersion: number) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    const { required } = await this.rules();
    const mode = await this.practitioners.licenceMode();
    try {
      return await this.db.withTenant(async (tx) => {
        const e = await this.lockOpen(tx, id);
        staleIf(e.rowVersion !== rowVersion);
        if (e.status === 'draft') throw new ConflictException({ code: 'ENCOUNTER_STATE', message: 'The practitioner must take over this triage draft before signing' });
        const missing = await this.missing(tx, e, required);
        if (missing.length) throw new BadRequestException({ code: 'ENCOUNTER_INCOMPLETE', message: 'Required content is missing', missing });
        const licence = await this.practitioners.checkLicence(tx, p.userId, await this.siteToday(tx, e.siteId), mode);
        if (!licence.ok) PractitionersService.refuse(licence);
        const now = new Date();
        const [after] = await tx.update(encounter).set({ status: 'finalized', finalizedAt: now, finalizedBy: p.userId, version: 1, updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
        const content = await this.assemble(tx, after!, true);
        await tx.insert(encounterVersion).values({ organizationId: tenantId, encounterId: id, version: 1, kind: 'final', content, signedBy: p.userId, signedAt: now });
        if (e.queueTicketId) await tx.update(queueTicket).set({ status: 'completed', completedAt: now }).where(eq(queueTicket.id, e.queueTicketId));
        await this.audit.record(tx, { action: 'encounter.finalized', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: { status: e.status }, newValue: { status: 'finalized', version: 1 }, metadata: { patientId: e.patientId, licenceWarning: 'warning' in licence ? licence.warning : null } });
        return { id, status: 'finalized' as const, version: 1, finalizedAt: now, rowVersion: after!.rowVersion, licenceWarning: 'warning' in licence ? licence.warning : null };
      });
    } catch (e) {
      if (e instanceof BadRequestException || e instanceof ConflictException || e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  /**
   * FR-CLN-009 / BR-007: within the clinic's correction window a signed encounter can be
   * corrected — a NEW version with a reason; the previous version stays readable. Outside the
   * window (default 0 h = never) only an addendum is possible.
   */
  async correct(id: string, dto: { reason: string; rowVersion: number; changes: ContentChanges; diagnoses?: DiagnosisInput[]; procedures?: ProcedureInput[] }) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    const { required, windowHours } = await this.rules();
    const mode = await this.practitioners.licenceMode();
    try {
      return await this.db.withTenant(async (tx) => {
        const [e] = await tx.select().from(encounter).where(eq(encounter.id, id)).for('update').limit(1);
        if (!e) throw notFound('Encounter');
        staleIf(e.rowVersion !== dto.rowVersion);
        if (!['finalized', 'amended'].includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_STATE', message: `A ${e.status} encounter cannot be corrected` });
        const until = e.finalizedAt && windowHours > 0 ? e.finalizedAt.getTime() + windowHours * 3_600_000 : 0;
        if (Date.now() > until) throw new ConflictException({ code: 'CORRECTION_WINDOW_CLOSED', message: windowHours > 0 ? `Corrections are possible for ${windowHours} hours after signing; add an addendum instead` : 'This clinic does not allow corrections of signed encounters; add an addendum instead' });
        const licence = await this.practitioners.checkLicence(tx, p.userId, await this.siteToday(tx, e.siteId), mode);
        if (!licence.ok) PractitionersService.refuse(licence);
        const before = await this.assemble(tx, e, true);

        // The one transaction allowed to touch signed rows (checked by the lock triggers).
        await tx.execute(sql`select set_config('app.encounter_correction', ${id}, true)`);
        const set = {
          ...(dto.changes.chiefComplaint !== undefined ? { chiefComplaint: dto.changes.chiefComplaint } : {}),
          ...(dto.changes.reasonForVisit !== undefined ? { reasonForVisit: dto.changes.reasonForVisit } : {}),
          ...(dto.changes.note ? { note: { ...e.note, ...dto.changes.note } } : {}),
        };
        if (dto.diagnoses) {
          const before = await tx.select({ codeId: encounterDiagnosis.codeId, systemCodeId: encounterDiagnosis.systemCodeId }).from(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, id));
          const kept = new Set(before.flatMap((d) => [d.codeId, d.systemCodeId]).filter((x): x is string => !!x));
          await tx.delete(encounterDiagnosis).where(eq(encounterDiagnosis.encounterId, id));
          for (const d of dto.diagnoses) await this.insertDiagnosis(tx, tenantId, id, p.userId, d, kept);
        }
        if (dto.procedures) {
          const before = await tx.select({ codeId: encounterProcedure.codeId }).from(encounterProcedure).where(eq(encounterProcedure.encounterId, id));
          const kept = new Set(before.map((x) => x.codeId).filter((x): x is string => !!x));
          await tx.delete(encounterProcedure).where(eq(encounterProcedure.encounterId, id));
          for (const x of dto.procedures) await this.insertProcedure(tx, tenantId, id, p.userId, x, kept);
        }
        const version = e.version + 1;
        const [after] = await tx.update(encounter).set({ ...set, status: 'amended', version, updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
        // A correction may fix content, never remove what sign-off requires.
        const missing = (await this.missing(tx, after!, required)).filter((m) => m !== 'unsigned_prescriptions');
        if (missing.length) throw new BadRequestException({ code: 'ENCOUNTER_INCOMPLETE', message: 'The correction removes required content', missing });
        const content = await this.assemble(tx, after!, true);
        await tx.insert(encounterVersion).values({ organizationId: tenantId, encounterId: id, version, kind: 'correction', reason: dto.reason, content, signedBy: p.userId });
        await this.audit.record(tx, { action: 'encounter.corrected', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: before, newValue: content, metadata: { version, reason: dto.reason } });
        return { id, status: 'amended' as const, version, rowVersion: after!.rowVersion };
      });
    } catch (e) {
      if (e instanceof BadRequestException || e instanceof ConflictException || e instanceof ForbiddenException) throw e;
      rethrowDbGuard(e);
    }
  }

  async addAddendum(id: string, text: string) {
    const p = this.principal();
    const tenantId = this.ctx.require().tenantId;
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select({ status: encounter.status, patientId: encounter.patientId }).from(encounter).where(eq(encounter.id, id)).limit(1);
      if (!e) throw notFound('Encounter');
      if (!(SIGNED as readonly string[]).includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_STATE', message: 'Addenda are added to signed encounters; edit the draft instead' });
      const [row] = await tx.insert(encounterAddendum).values({ organizationId: tenantId, encounterId: id, text, authorUserId: p.userId }).returning();
      await this.audit.record(tx, { action: 'encounter.addendum_added', category: 'change', resourceType: 'encounter', resourceId: id, newValue: { text }, metadata: { patientId: e.patientId } });
      return row!;
    });
  }

  async close(id: string) {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select().from(encounter).where(eq(encounter.id, id)).for('update').limit(1);
      if (!e) throw notFound('Encounter');
      if (!['finalized', 'amended'].includes(e.status)) throw new ConflictException({ code: 'ENCOUNTER_STATE', message: `A ${e.status} encounter cannot be closed` });
      // A closed visit takes no supplementary prescription: a draft left on it could never be signed. (Writing one takes
      // this same row lock, so a draft cannot appear between this check and the update.)
      const [{ n: drafts }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(prescription).where(and(eq(prescription.encounterId, id), eq(prescription.status, 'draft')))) as [{ n: number }];
      if (drafts) throw new ConflictException({ code: 'ENCOUNTER_HAS_DRAFT_PRESCRIPTIONS', message: 'Sign or cancel the draft prescriptions of this visit before closing it' });
      const [after] = await tx.update(encounter).set({ status: 'closed', closedAt: new Date(), updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
      await this.audit.record(tx, { action: 'encounter.closed', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: { status: e.status }, newValue: { status: 'closed' } });
      return { id, status: after!.status, rowVersion: after!.rowVersion };
    });
  }

  /** Administrative cancellation of an encounter opened by mistake; content is kept (BR-016). */
  async cancel(id: string, reason: string) {
    const p = this.principal();
    return this.db.withTenant(async (tx) => {
      const e = await this.lockOpen(tx, id);
      const signedRx = await tx.select({ id: prescription.id }).from(prescription).where(and(eq(prescription.encounterId, id), eq(prescription.status, 'finalized'))).limit(1);
      if (signedRx.length) throw new ConflictException({ code: 'ENCOUNTER_HAS_PRESCRIPTIONS', message: 'Cancel the signed prescriptions of this encounter first' });
      // A test order is part of the record (FR-ORD-003): an open one is cancelled or resulted first, and a visit with a result
      // is signed, never cancelled — the result cannot be undone, so the visit it belongs to stays.
      const orderStates = await tx.select({ status: diagnosticOrder.status }).from(diagnosticOrder).where(and(eq(diagnosticOrder.encounterId, id), ne(diagnosticOrder.status, 'cancelled')));
      if (orderStates.some((o) => o.status !== 'resulted')) throw new ConflictException({ code: 'ENCOUNTER_HAS_ORDERS', message: 'Cancel the open test orders of this encounter first' });
      if (orderStates.length) throw new ConflictException({ code: 'ENCOUNTER_HAS_RESULTS', message: 'A test of this encounter has a result, so the encounter cannot be cancelled' });
      // BR-008: a prescription belongs to its prescriber — cancelling the visit never cancels a colleague's draft.
      const drafts = await tx.select({ id: prescription.id, number: prescription.number, prescriberUserId: prescription.prescriberUserId }).from(prescription).where(and(eq(prescription.encounterId, id), eq(prescription.status, 'draft'))).for('update');
      if (drafts.some((d) => d.prescriberUserId !== p.userId)) throw new ConflictException({ code: 'ENCOUNTER_HAS_OTHERS_PRESCRIPTIONS', message: 'Another practitioner has a draft prescription in this encounter; they cancel it first' });
      for (const d of drafts) {
        await tx.update(prescription).set({ status: 'cancelled', cancelledAt: new Date(), cancelledBy: p.userId, cancelReason: 'Encounter cancelled' }).where(eq(prescription.id, d.id));
        await this.audit.record(tx, { action: 'prescription.cancelled', category: 'change', resourceType: 'prescription', resourceId: d.id, oldValue: { status: 'draft' }, newValue: { status: 'cancelled', reason: 'Encounter cancelled' }, metadata: { patientId: e.patientId, encounterId: id } });
      }
      const [after] = await tx.update(encounter).set({ status: 'cancelled', cancelledAt: new Date(), cancelReason: reason, updatedBy: p.userId, rowVersion: e.rowVersion + 1 }).where(eq(encounter.id, id)).returning();
      if (e.queueTicketId) await tx.update(queueTicket).set({ status: 'waiting', encounterId: null }).where(eq(queueTicket.id, e.queueTicketId));
      await this.audit.record(tx, { action: 'encounter.cancelled', category: 'change', resourceType: 'encounter', resourceId: id, oldValue: { status: e.status }, newValue: { status: 'cancelled', reason } });
      return { id, status: after!.status };
    });
  }

  /** FR-CLN-010: the visit summary is built from the latest SIGNED version, never from live rows. */
  async summary(id: string) {
    const siteId = await this.db.withTenant(async (tx) => (await tx.select({ siteId: encounter.siteId }).from(encounter).where(eq(encounter.id, id)).limit(1))[0]?.siteId);
    if (!siteId) throw notFound('Encounter');
    // FR-ADM-011: the clinic's letterhead and the sections it prints on the summary.
    const tpl = await this.templates.forSite(siteId);
    return this.db.withTenant(async (tx) => {
      const [e] = await tx.select({ id: encounter.id, siteId: encounter.siteId, patientId: encounter.patientId, status: encounter.status }).from(encounter).where(eq(encounter.id, id)).limit(1);
      if (!e) throw notFound('Encounter');
      const [v] = await tx.select().from(encounterVersion).where(eq(encounterVersion.encounterId, id)).orderBy(desc(encounterVersion.version)).limit(1);
      if (!v) throw new ConflictException({ code: 'ENCOUNTER_NOT_SIGNED', message: 'A visit summary exists once the encounter is signed' });
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, facilityIdentifier: organization.facilityIdentifier, facilityIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, e.siteId)).limit(1);
      const [signer] = await tx.select({ name: appUser.displayName }).from(appUser).where(eq(appUser.id, v.signedBy)).limit(1);
      const addenda = await tx.select({ text: encounterAddendum.text, createdAt: encounterAddendum.createdAt, authorName: appUser.displayName }).from(encounterAddendum).innerJoin(appUser, eq(appUser.id, encounterAddendum.authorUserId)).where(eq(encounterAddendum.encounterId, id)).orderBy(asc(encounterAddendum.createdAt));
      await logRead(this.audit, tx, 'encounter.summary_viewed', 'encounter', id, { patientId: e.patientId, version: v.version });
      return { template: { header: tpl.header, document: tpl.visitSummary }, clinic: org, site: s, version: v.version, kind: v.kind, signedAt: v.signedAt, signedBy: signer?.name ?? null, content: v.content, addenda };
    });
  }

  static hasClinicalWrite(p: Principal) {
    return hasAny(p, 'clinical.write');
  }
}
