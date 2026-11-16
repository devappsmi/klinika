import { consentStates } from './consents.js';
import type { ConsentKind } from '../../db/schema.js';
import { BadRequestException, ConflictException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service.js';
import type { IdentifierType } from '../../configuration/config-catalog.js';
import { ConfigService } from '../../configuration/config.service.js';
import { allergy, patient, patientHistory, patientIdentifier, type AllergyRow, type PatientRow } from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext, type Principal } from '../../tenant/tenant-context.js';
import { displayName, hasAny, logRead, nextCounter, notFound, resolveSite, rethrowDbGuard, staleIf } from '../clinical-common.js';
import type { CreatePatientDto, DuplicateCheckDto, UpdatePatientDto } from './patients.dto.js';

type IdentifierInput = { type: string; value: string };

/** Identifier comparison ignores case, spaces, dots and dashes ("12.345-6" = "123456"). */
export const normalizeIdentifier = (v: string) => v.toUpperCase().replace(/[\s.\-/]/g, '');
const digits = (v: string | null | undefined) => (v ?? '').replace(/\D/g, '');

/**
 * The "one box" patient match (FR-PAT-002): name, MRN, any identifier, phone, date of birth. A SQL condition on the
 * `patient` table, shared by the patient search and the visit register so both find the same people.
 */
export function patientMatch(q: string) {
  const lower = q.toLowerCase();
  const norm = normalizeIdentifier(q);
  const ph = digits(q);
  // A date only when it is a day on the calendar: "2026-02-30" is text, not a date of birth (the cast would fail the query).
  const day = /^\d{4}-\d{2}-\d{2}$/.test(q) ? new Date(`${q}T00:00:00Z`) : null;
  const isDate = day !== null && !Number.isNaN(day.getTime()) && day.toISOString().startsWith(q) && q >= '1900-01-01';
  // `%` and `_` the user typed are letters to find, not wildcards.
  const literal = lower.replace(/[\\%_]/g, (c) => `\\${c}`);
  return sql`(
    lower(${patient.mrn}) = ${lower} OR lower(${patient.mrn}) like ${`%${literal}`} escape '\\'
    OR exists (select 1 from patient_identifier pi where pi.patient_id = ${patient.id} and pi.normalized_value = ${norm})
    OR ${patient.nameSearch} like ${`%${literal}%`} escape '\\'
    OR similarity(${patient.nameSearch}, ${lower}) > 0.3
    ${ph.length >= 6 ? sql`OR regexp_replace(coalesce(${patient.phone}, ''), '[^0-9]', '', 'g') like ${`%${ph}`}` : sql``}
    ${isDate ? sql`OR ${patient.dateOfBirth} = ${q}::date` : sql``}
  )`;
}

const IDENTIFIER_TAKEN = { patient_identifier_unique_value: { code: 'IDENTIFIER_TAKEN', message: 'Another patient already has this identifier' } };

export interface PatientSummary {
  id: string;
  mrn: string;
  displayName: string;
  givenName: string | null;
  familyName: string | null;
  sex: string;
  dateOfBirth: string | null;
  birthDateEstimated: boolean;
  phone: string | null;
  identityIncomplete: boolean;
  status: string;
}

export const summarize = (r: PatientRow): PatientSummary => ({
  id: r.id,
  mrn: r.mrn,
  displayName: displayName(r),
  givenName: r.givenName,
  familyName: r.familyName,
  sex: r.sex,
  dateOfBirth: r.dateOfBirth,
  birthDateEstimated: r.birthDateEstimated,
  phone: r.phone,
  identityIncomplete: r.identityIncomplete,
  status: r.status,
});

const allergyView = (a: AllergyRow) => ({
  id: a.id,
  category: a.category,
  substance: a.substance,
  reaction: a.reaction,
  severity: a.severity,
  status: a.status,
  source: a.source,
  notedOn: a.notedOn,
  recordedAt: a.recordedAt,
  recordedBy: a.recordedBy,
  updatedAt: a.updatedAt,
});

/**
 * Patient register (FR-PAT-001…007, 011, 012; BR-004). Clinical content (allergies, history)
 * is only returned to roles that may read clinical records (RBAC §3.1: registration sees
 * demographics, never clinical content); pharmacy sees allergies because it dispenses.
 */
@Injectable()
export class PatientsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  // ---- rules from configuration ---------------------------------------------------------

  /** The clinic's identifier types and required fields (also read by the master data import). */
  async rules() {
    const [types, required] = await Promise.all([
      this.config.get<IdentifierType[]>('identifiers.patient_types'),
      this.config.get<string[]>('regulatory.required_patient_fields'),
    ]);
    return { types, required };
  }

  /** What the registration form must ask for (FR-PAT-011, FR-LOC-003) — no config permission needed. */
  async registrationRules() {
    const { types, required } = await this.rules();
    return { identifierTypes: types.filter((t) => t.active).map(({ key, label, pattern, required: req, unique }) => ({ key, label, pattern, required: req, unique })), requiredFields: required };
  }

  /** FR-PAT-011: configured type, active, format rule; normalized for uniqueness. */
  checkIdentifiers(types: IdentifierType[], input: IdentifierInput[], opts: { identityIncomplete: boolean }) {
    const problems: { field: string; code: string }[] = [];
    const seen = new Set<string>();
    const out = input.map((i) => {
      const t = types.find((x) => x.key === i.type);
      if (!t || !t.active) problems.push({ field: `identifiers.${i.type}`, code: 'IDENTIFIER_TYPE_UNKNOWN' });
      if (seen.has(i.type)) problems.push({ field: `identifiers.${i.type}`, code: 'IDENTIFIER_DUPLICATED' });
      seen.add(i.type);
      if (t?.pattern) {
        let ok = false;
        try {
          ok = new RegExp(`^(?:${t.pattern})$`).test(i.value);
        } catch {
          ok = true; // a broken pattern in configuration must not block registration
        }
        if (!ok) problems.push({ field: `identifiers.${i.type}`, code: 'IDENTIFIER_FORMAT' });
      }
      return { typeKey: i.type, value: i.value.trim(), normalizedValue: normalizeIdentifier(i.value), enforceUnique: t?.unique ?? true };
    });
    if (!opts.identityIncomplete) {
      for (const t of types) if (t.active && t.required && !seen.has(t.key)) problems.push({ field: `identifiers.${t.key}`, code: 'IDENTIFIER_REQUIRED' });
    }
    return { identifiers: out, problems };
  }

  /** regulatory.required_patient_fields, skipped for minimal-data registration (FR-PAT-012). */
  checkRequired(required: string[], v: { givenName?: string | null; familyName?: string | null; dateOfBirth?: string | null; sex?: string; phone?: string | null; address?: Record<string, unknown>; identifierCount: number }) {
    const missing: string[] = [];
    const empty = (x: unknown) => x === null || x === undefined || x === '';
    for (const f of required) {
      if (f === 'given_name' && empty(v.givenName)) missing.push(f);
      if (f === 'family_name' && empty(v.familyName)) missing.push(f);
      if (f === 'date_of_birth' && empty(v.dateOfBirth)) missing.push(f);
      if (f === 'sex' && (empty(v.sex) || v.sex === 'unknown')) missing.push(f);
      if (f === 'phone' && empty(v.phone)) missing.push(f);
      if (f === 'address' && !Object.values(v.address ?? {}).some((x) => !empty(x))) missing.push(f);
      if (f === 'identifier' && v.identifierCount === 0) missing.push(f);
    }
    if (empty(v.givenName) && empty(v.familyName) && !missing.includes('given_name')) missing.push('name');
    return missing;
  }

  private fail(problems: { field: string; code: string }[], missing: string[]) {
    if (problems.length || missing.length) {
      throw new BadRequestException({ code: 'PATIENT_INVALID', message: 'Patient details do not meet the clinic rules', problems, missing });
    }
  }

  // ---- duplicates (FR-PAT-004, BR-004) ----------------------------------------------------

  private async findDuplicates(tx: Tx, d: DuplicateCheckDto) {
    const reasons = new Map<string, Set<string>>();
    const add = (id: string, why: string) => (reasons.get(id) ?? reasons.set(id, new Set()).get(id)!).add(why);

    const norms = d.identifiers.map((i) => normalizeIdentifier(i.value)).filter(Boolean);
    if (norms.length) {
      const rows = await tx.select({ id: patientIdentifier.patientId, type: patientIdentifier.typeKey }).from(patientIdentifier).where(inArray(patientIdentifier.normalizedValue, norms));
      for (const r of rows) add(r.id, `identifier:${r.type}`);
    }
    const name = [d.givenName, d.familyName].filter(Boolean).join(' ').trim().toLowerCase();
    if (name && d.dateOfBirth) {
      const rows = await tx
        .select({ id: patient.id })
        .from(patient)
        .where(and(eq(patient.dateOfBirth, d.dateOfBirth), sql`similarity(${patient.nameSearch}, ${name}) > 0.45`));
      for (const r of rows) add(r.id, 'name_and_birth_date');
    }
    const phone = digits(d.phone);
    if (phone.length >= 6) {
      const rows = await tx.select({ id: patient.id }).from(patient).where(sql`regexp_replace(coalesce(${patient.phone}, ''), '[^0-9]', '', 'g') = ${phone}`);
      for (const r of rows) add(r.id, 'phone');
    }
    if (d.excludePatientId) reasons.delete(d.excludePatientId);
    if (!reasons.size) return [];
    const ids = [...reasons.keys()].slice(0, 10);
    const rows = await tx.select().from(patient).where(and(inArray(patient.id, ids), ne(patient.status, 'inactive')));
    return rows.map((r) => ({ ...summarize(r), reasons: [...reasons.get(r.id)!] }));
  }

  async duplicates(d: DuplicateCheckDto) {
    return this.db.withTenant(async (tx) => {
      const candidates = await this.findDuplicates(tx, d);
      if (candidates.length) await logRead(this.audit, tx, 'patient.duplicates_shown', 'patient', undefined, { candidates: candidates.length });
      return candidates;
    });
  }

  // ---- register / edit ----------------------------------------------------------------------

  async create(dto: CreatePatientDto) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { types, required } = await this.rules();
    const ids = this.checkIdentifiers(types, dto.identifiers, { identityIncomplete: dto.identityIncomplete });
    const missing = dto.identityIncomplete ? [] : this.checkRequired(required, { ...dto, identifierCount: dto.identifiers.length });
    this.fail(ids.problems, missing);

    try {
      return await this.db.withTenant(async (tx) => {
        const siteId = await resolveSite(tx, p, dto.siteId);
        if (!dto.duplicatesReviewed && !dto.identityIncomplete) {
          const candidates = await this.findDuplicates(tx, dto);
          if (candidates.length) {
            await logRead(this.audit, tx, 'patient.duplicates_shown', 'patient', undefined, { candidates: candidates.length });
            throw new ConflictException({ code: 'POSSIBLE_DUPLICATE', message: 'This may be a patient who is already registered', candidates });
          }
        }
        const n = await nextCounter(tx, tenantId, 'mrn');
        const mrn = `MRN-${String(n).padStart(6, '0')}`;
        const [row] = await tx
          .insert(patient)
          .values({
            organizationId: tenantId,
            siteId,
            mrn,
            givenName: dto.givenName,
            familyName: dto.familyName,
            sex: dto.sex,
            dateOfBirth: dto.dateOfBirth ?? null,
            birthDateEstimated: dto.birthDateEstimated,
            phone: dto.phone,
            email: dto.email ?? null,
            address: dto.address as Record<string, string>,
            identityIncomplete: dto.identityIncomplete,
            allergyStatus: 'unknown',
            status: 'active',
            createdBy: p.userId,
            updatedBy: p.userId,
            rowVersion: 1,
          })
          .returning();
        if (ids.identifiers.length) {
          await tx.insert(patientIdentifier).values(ids.identifiers.map((i) => ({ ...i, organizationId: tenantId, patientId: row!.id, createdBy: p.userId })));
        }
        await this.audit.record(tx, {
          action: 'patient.created',
          category: 'change',
          resourceType: 'patient',
          resourceId: row!.id,
          newValue: { ...summarize(row!), identifiers: ids.identifiers.map((i) => ({ type: i.typeKey, value: i.value })) },
          metadata: { duplicatesReviewed: dto.duplicatesReviewed, identityIncomplete: dto.identityIncomplete },
        });
        return { ...summarize(row!), rowVersion: row!.rowVersion, identifiers: ids.identifiers.map((i) => ({ type: i.typeKey, value: i.value })) };
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e, IDENTIFIER_TAKEN);
    }
  }

  async update(id: string, dto: UpdatePatientDto) {
    const p = this.ctx.requirePrincipal();
    const { required } = await this.rules();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(patient).where(eq(patient.id, id)).for('update').limit(1);
        if (!before) throw notFound('Patient');
        staleIf(before.rowVersion !== dto.rowVersion);
        const { rowVersion: _rv, ...changes } = dto;
        const merged = { ...before, ...changes };
        if (!merged.identityIncomplete) {
          const idCount = (await tx.select({ id: patientIdentifier.id }).from(patientIdentifier).where(eq(patientIdentifier.patientId, id))).length;
          this.fail([], this.checkRequired(required, { ...merged, identifierCount: idCount }));
        }
        const [after] = await tx
          .update(patient)
          .set({ ...changes, address: (changes.address ?? before.address) as Record<string, string>, updatedBy: p.userId, rowVersion: before.rowVersion + 1 })
          .where(eq(patient.id, id))
          .returning();
        const changed = Object.keys(changes).filter((k) => JSON.stringify((before as Record<string, unknown>)[k]) !== JSON.stringify((after as Record<string, unknown>)[k]));
        await this.audit.record(tx, {
          action: 'patient.updated',
          category: 'change',
          resourceType: 'patient',
          resourceId: id,
          oldValue: Object.fromEntries(changed.map((k) => [k, (before as Record<string, unknown>)[k]])),
          newValue: Object.fromEntries(changed.map((k) => [k, (after as Record<string, unknown>)[k]])),
        });
        return { ...summarize(after!), rowVersion: after!.rowVersion };
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  async replaceIdentifiers(id: string, input: IdentifierInput[], rowVersion: number) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { types } = await this.rules();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(patient).where(eq(patient.id, id)).for('update').limit(1);
        if (!before) throw notFound('Patient');
        staleIf(before.rowVersion !== rowVersion);
        const ids = this.checkIdentifiers(types, input, { identityIncomplete: before.identityIncomplete });
        this.fail(ids.problems, []);
        const old = await tx.select().from(patientIdentifier).where(eq(patientIdentifier.patientId, id)).orderBy(asc(patientIdentifier.typeKey));
        // Identifiers are demographic data: one removed from the set is deleted; the audit
        // row below keeps the old value.
        for (const o of old) {
          const next = ids.identifiers.find((i) => i.typeKey === o.typeKey);
          if (!next) await tx.delete(patientIdentifier).where(eq(patientIdentifier.id, o.id));
          else if (next.normalizedValue !== o.normalizedValue || next.value !== o.value) {
            await tx.update(patientIdentifier).set({ value: next.value, normalizedValue: next.normalizedValue, enforceUnique: next.enforceUnique }).where(eq(patientIdentifier.id, o.id));
          }
        }
        for (const n of ids.identifiers) {
          if (!old.some((o) => o.typeKey === n.typeKey)) await tx.insert(patientIdentifier).values({ ...n, organizationId: tenantId, patientId: id, createdBy: p.userId });
        }
        const [after] = await tx.update(patient).set({ updatedBy: p.userId, rowVersion: before.rowVersion + 1 }).where(eq(patient.id, id)).returning();
        await this.audit.record(tx, {
          action: 'patient.identifiers_changed',
          category: 'change',
          resourceType: 'patient',
          resourceId: id,
          oldValue: old.map((o) => ({ type: o.typeKey, value: o.value })),
          newValue: ids.identifiers.map((i) => ({ type: i.typeKey, value: i.value })),
        });
        return { identifiers: ids.identifiers.map((i) => ({ type: i.typeKey, value: i.value })), rowVersion: after!.rowVersion };
      });
    } catch (e) {
      rethrowDbGuard(e, IDENTIFIER_TAKEN);
    }
  }

  // ---- search / view --------------------------------------------------------------------------

  /** FR-PAT-002: name, MRN, any identifier, phone, date of birth — one box. */
  async search(q: string | undefined, limit: number) {
    return this.db.withTenant(async (tx) => {
      let rows: PatientRow[];
      if (!q) {
        rows = await tx.select().from(patient).where(ne(patient.status, 'inactive')).orderBy(desc(patient.updatedAt)).limit(limit);
      } else {
        const lower = q.toLowerCase();
        const norm = normalizeIdentifier(q);
        rows = await tx
          .select()
          .from(patient)
          .where(patientMatch(q))
          .orderBy(
            sql`(lower(${patient.mrn}) = ${lower}) desc`,
            sql`exists (select 1 from patient_identifier pi where pi.patient_id = ${patient.id} and pi.normalized_value = ${norm}) desc`,
            sql`similarity(${patient.nameSearch}, ${lower}) desc`,
            desc(patient.updatedAt),
          )
          .limit(limit);
      }
      await logRead(this.audit, tx, 'patient.searched', 'patient', undefined, { results: rows.length, mode: q ? 'query' : 'recent' });
      return rows.map(summarize);
    });
  }

  private canReadClinical(p: Principal) {
    return hasAny(p, 'clinical.read', 'prescriptions.read');
  }

  async get(id: string) {
    const p = this.ctx.requirePrincipal();
    const limited = !p.permissions.has('patients.read');
    const requiredConsents = await this.config.get<ConsentKind[]>('patients.required_consents');
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select().from(patient).where(eq(patient.id, id)).limit(1);
      if (!row) throw notFound('Patient');
      const identifiers = (await tx.select().from(patientIdentifier).where(eq(patientIdentifier.patientId, id)).orderBy(asc(patientIdentifier.typeKey))).map((i) => ({ type: i.typeKey, value: i.value }));
      const clinical = this.canReadClinical(p);
      const allergies = clinical ? (await tx.select().from(allergy).where(and(eq(allergy.patientId, id), eq(allergy.status, 'active'))).orderBy(asc(allergy.substance))).map(allergyView) : undefined;
      await logRead(this.audit, tx, 'patient.viewed', 'patient', id, { clinical, limited });
      return {
        ...summarize(row),
        ...(limited ? {} : { email: row.email, address: row.address }),
        identifiers,
        registeredSiteId: row.siteId,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
        rowVersion: row.rowVersion,
        ...(clinical ? { allergyStatus: row.allergyStatus, allergies } : {}),
        // FR-PAT-008: required consents not in force (or given to an older form) — flagged, never blocking.
        consentAttention: (await consentStates(tx, id, requiredConsents)).filter((c) => c.attention).map((c) => c.kind),
      };
    });
  }

  // ---- allergies (FR-PAT-006) ----------------------------------------------------------------

  async listAllergies(patientId: string, includeInactive: boolean) {
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ id: patient.id, allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!row) throw notFound('Patient');
      const rows = await tx.select().from(allergy).where(includeInactive ? eq(allergy.patientId, patientId) : and(eq(allergy.patientId, patientId), eq(allergy.status, 'active'))).orderBy(desc(allergy.recordedAt));
      await logRead(this.audit, tx, 'patient.allergies_viewed', 'patient', patientId);
      return { allergyStatus: row.allergyStatus, allergies: rows.map(allergyView) };
    });
  }

  async addAllergy(patientId: string, dto: { category: AllergyRow['category']; substance: string; reaction: string | null; severity: AllergyRow['severity']; source: AllergyRow['source']; notedOn?: string | null }) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id, allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, patientId)).for('update').limit(1);
      if (!pt) throw notFound('Patient');
      const [row] = await tx.insert(allergy).values({ ...dto, notedOn: dto.notedOn ?? null, organizationId: tenantId, patientId, status: 'active', recordedBy: p.userId, updatedBy: p.userId }).returning();
      if (pt.allergyStatus !== 'recorded') await tx.update(patient).set({ allergyStatus: 'recorded', updatedBy: p.userId }).where(eq(patient.id, patientId));
      await this.audit.record(tx, { action: 'allergy.recorded', category: 'change', resourceType: 'allergy', resourceId: row!.id, newValue: allergyView(row!), metadata: { patientId, allergyStatusBefore: pt.allergyStatus } });
      return allergyView(row!);
    });
  }

  async updateAllergy(patientId: string, allergyId: string, dto: Partial<Omit<AllergyRow, 'id'>>) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      // Patient first (same lock order as recording an allergy and "none known").
      const [pt] = await tx.select({ allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, patientId)).for('update').limit(1);
      if (!pt) throw notFound('Patient');
      const [before] = await tx.select().from(allergy).where(and(eq(allergy.id, allergyId), eq(allergy.patientId, patientId))).for('update').limit(1);
      if (!before) throw notFound('Allergy');
      if (before.status === 'entered_in_error') throw new ConflictException({ code: 'ALLERGY_ENTERED_IN_ERROR', message: 'An entry marked as entered in error is kept as it was; record a new allergy instead' });
      const [after] = await tx.update(allergy).set({ ...dto, updatedBy: p.userId }).where(eq(allergy.id, allergyId)).returning();
      // An active allergy and "no known allergies" cannot both be true.
      if (after!.status === 'active' && pt.allergyStatus !== 'recorded') await tx.update(patient).set({ allergyStatus: 'recorded', updatedBy: p.userId }).where(eq(patient.id, patientId));
      await this.audit.record(tx, { action: 'allergy.updated', category: 'change', resourceType: 'allergy', resourceId: allergyId, oldValue: allergyView(before), newValue: allergyView(after!), metadata: { patientId } });
      return allergyView(after!);
    });
  }

  /** "No known allergies" is an answer, distinct from "never asked" (prescribing gate). */
  async markNoKnownAllergies(patientId: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ allergyStatus: patient.allergyStatus }).from(patient).where(eq(patient.id, patientId)).for('update').limit(1);
      if (!pt) throw notFound('Patient');
      const active = await tx.select({ id: allergy.id }).from(allergy).where(and(eq(allergy.patientId, patientId), eq(allergy.status, 'active'))).limit(1);
      if (active.length) throw new ConflictException({ code: 'ALLERGIES_ACTIVE', message: 'This patient has active allergies; set them inactive or entered in error first' });
      await tx.update(patient).set({ allergyStatus: 'no_known', updatedBy: p.userId }).where(eq(patient.id, patientId));
      await this.audit.record(tx, { action: 'allergy.none_known', category: 'change', resourceType: 'patient', resourceId: patientId, oldValue: { allergyStatus: pt.allergyStatus }, newValue: { allergyStatus: 'no_known' } });
      return { allergyStatus: 'no_known' as const };
    });
  }

  // ---- medical history (FR-CLN-014) ----------------------------------------------------------

  async listHistory(patientId: string) {
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!row) throw notFound('Patient');
      const rows = await tx.select().from(patientHistory).where(and(eq(patientHistory.patientId, patientId), ne(patientHistory.status, 'entered_in_error'))).orderBy(asc(patientHistory.kind), desc(patientHistory.recordedAt));
      await logRead(this.audit, tx, 'patient.history_viewed', 'patient', patientId);
      return rows;
    });
  }

  async addHistory(patientId: string, dto: { kind: (typeof patientHistory.$inferInsert)['kind']; description: string; onset: string | null }) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    return this.db.withTenant(async (tx) => {
      const [row] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!row) throw notFound('Patient');
      const [h] = await tx.insert(patientHistory).values({ ...dto, organizationId: tenantId, patientId, status: 'active', recordedBy: p.userId, updatedBy: p.userId }).returning();
      await this.audit.record(tx, { action: 'history.recorded', category: 'change', resourceType: 'patient_history', resourceId: h!.id, newValue: h, metadata: { patientId } });
      return h!;
    });
  }

  async updateHistory(patientId: string, entryId: string, dto: Record<string, unknown>) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [before] = await tx.select().from(patientHistory).where(and(eq(patientHistory.id, entryId), eq(patientHistory.patientId, patientId))).for('update').limit(1);
      if (!before) throw notFound('History entry');
      if (before.status === 'entered_in_error') throw new ConflictException({ code: 'HISTORY_ENTERED_IN_ERROR', message: 'An entry marked as entered in error is kept as it was' });
      const [after] = await tx.update(patientHistory).set({ ...dto, updatedBy: p.userId }).where(eq(patientHistory.id, entryId)).returning();
      await this.audit.record(tx, { action: 'history.updated', category: 'change', resourceType: 'patient_history', resourceId: entryId, oldValue: before, newValue: after, metadata: { patientId } });
      return after!;
    });
  }
}
