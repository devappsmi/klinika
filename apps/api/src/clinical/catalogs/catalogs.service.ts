import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { ConfigService } from '../../configuration/config.service.js';
import { BUNDLED_CODE_SET_KEYS } from '../../db/codesets.js';
import { code, codeFavourite, codeSystem, medication, systemCode, systemCodeFavourite, systemCodeSystem, type MedicationRow } from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { notFound, rethrowDbGuard } from '../clinical-common.js';

const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

export const MedicationSchema = z.object({
  name: z.string().trim().min(1).max(200),
  genericName: OptText(200),
  form: OptText(60),
  strength: OptText(60),
  dispenseUnit: OptText(30),
  defaultRoute: OptText(40),
  externalCode: OptText(60),
  externalSystem: OptText(60),
  /** FR-PHM-001: a drug or a consumable (BMHP). */
  itemType: z.enum(['drug', 'consumable']).optional(),
  /** FR-PHM-008: alert at or below this usable stock per site (dispense units); null = no alert. */
  minStock: z.number().min(0).max(1_000_000).nullable().optional().refine((v) => v == null || /^\d+(\.\d{1,3})?$/.test(String(v)), 'at most 3 decimals').transform((v) => (v === undefined ? undefined : v === null ? null : String(v))),
});
export const UpdateMedicationSchema = MedicationSchema.partial().extend({ active: z.boolean().optional() });

export const CodeSystemSchema = z.object({
  kind: z.enum(['diagnosis', 'procedure']),
  // The keys of the sets bundled with UCMS are reserved: a clinic set named icd10_who@2019
  // would read exactly like the bundled one on every diagnosis, claim and report.
  key: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9._-]{1,40}$/)
    .refine((k) => !(BUNDLED_CODE_SET_KEYS as readonly string[]).includes(k), 'this key belongs to a code set bundled with UCMS'),
  name: z.string().trim().min(1).max(200),
  version: z.string().trim().min(1).max(40),
});
/** One batch of an import (the browser splits a CSV into batches; FR-CLN-011, FR-ADM-016). */
export const CodeBatchSchema = z.object({
  rows: z.array(z.object({ code: z.string(), display: z.string() })).min(1).max(2000),
});

const MED_EXISTS = { medication_identity_uq: { code: 'MEDICATION_EXISTS', message: 'This medication (name, strength, form) is already in the catalog' } };
const SYSTEM_EXISTS = { code_system_organization_id_key_version_key: { code: 'CODE_SYSTEM_EXISTS', message: 'This code set and version is already imported' } };

const medView = (m: MedicationRow) => ({
  id: m.id,
  name: m.name,
  genericName: m.genericName,
  form: m.form,
  strength: m.strength,
  dispenseUnit: m.dispenseUnit,
  defaultRoute: m.defaultRoute,
  externalCode: m.externalCode,
  externalSystem: m.externalSystem,
  itemType: m.itemType,
  minStock: m.minStock === null ? null : Number(m.minStock),
  active: m.active,
});

/** One hit of a code search or a favourite: a clinic code or a code of a bundled set. */
export interface CodeHit {
  id: string;
  code: string;
  display: string;
  system: string;
  systemName: string;
  version: string;
  /** Bundled sets: no codes under it (the most specific level). Clinic sets: unknown (null). */
  leaf: boolean | null;
  source: 'clinic' | 'bundled';
}

/** LIKE pattern text: the user's %, _ and \ match themselves. */
const likeText = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** The bundled sets the clinic codes with, in its order (configuration clinical.bundled_code_sets). */
export async function enabledBundledSets(config: ConfigService, tx: Tx): Promise<string[]> {
  return config.getIn<string[]>(tx, 'clinical.bundled_code_sets');
}

/**
 * A bundled code as of today: the code with the same set key and code in the CURRENT version
 * of a set the clinic codes with — so a favourite or a diagnosis coded with an older edition
 * keeps working after a new edition ships. Null when the clinic does not use the set or the
 * new edition dropped the code.
 */
export async function currentBundledCode(tx: Tx, enabled: string[], systemCodeId: string, kind?: 'diagnosis' | 'procedure') {
  const r = await tx.execute<{ id: string; code: string; display: string; key: string; version: string; kind: 'diagnosis' | 'procedure' }>(sql`
    select cur.id, cur.code, cur.display, cs.key, cs.version, cs.kind
      from system_code sc
      join system_code_system s on s.id = sc.system_id
      join system_code_system cs on cs.key = s.key and cs.current
      join system_code cur on cur.system_id = cs.id and cur.code = sc.code
     where sc.id = ${systemCodeId} and cs.key = any(${sql.param(enabled)}::text[])${kind ? sql` and cs.kind = ${kind}` : sql``}`);
  return r.rows[0] ?? null;
}

/**
 * Clinic-managed catalogs: medications (FR-RX-001) and coding catalogs (FR-CLN-011).
 * Diagnosis code sets are bundled with UCMS (OD-05: ICD-10 WHO 2019, ICD-10-CM; migration
 * 0014) and chosen per clinic; a clinic may still import sets of its own (e.g. procedures).
 */
@Injectable()
export class CatalogsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  // ---- medications ----------------------------------------------------------------------
  async listMedications(q: string | undefined, includeInactive: boolean, limit: number) {
    return this.db.withTenant(async (tx) => {
      const where = [];
      if (!includeInactive) where.push(eq(medication.active, true));
      if (q) where.push(sql`(${medication.nameSearch} like ${`%${q.toLowerCase()}%`} or similarity(${medication.nameSearch}, ${q.toLowerCase()}) > 0.3)`);
      const rows = await tx
        .select()
        .from(medication)
        .where(where.length ? and(...where) : undefined)
        .orderBy(q ? sql`similarity(${medication.nameSearch}, ${q.toLowerCase()}) desc` : asc(medication.name), asc(medication.name))
        .limit(limit);
      return rows.map(medView);
    });
  }

  async createMedication(dto: z.infer<typeof MedicationSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [m] = await tx.insert(medication).values({ ...dto, organizationId: tenantId, active: true, createdBy: p.userId, updatedBy: p.userId }).returning();
        await this.audit.record(tx, { action: 'medication.created', category: 'change', resourceType: 'medication', resourceId: m!.id, newValue: medView(m!) });
        return medView(m!);
      });
    } catch (e) {
      rethrowDbGuard(e, MED_EXISTS);
    }
  }

  async updateMedication(id: string, dto: z.infer<typeof UpdateMedicationSchema>) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(medication).where(eq(medication.id, id)).for('update').limit(1);
        if (!before) throw notFound('Medication');
        const [after] = await tx.update(medication).set({ ...dto, updatedBy: p.userId }).where(eq(medication.id, id)).returning();
        await this.audit.record(tx, { action: 'medication.updated', category: 'change', resourceType: 'medication', resourceId: id, oldValue: medView(before), newValue: medView(after!) });
        return medView(after!);
      });
    } catch (e) {
      rethrowDbGuard(e, MED_EXISTS);
    }
  }

  // ---- coding catalogs --------------------------------------------------------------------
  async listCodeSystems() {
    return this.db.withTenant((tx) => tx.select().from(codeSystem).orderBy(asc(codeSystem.kind), asc(codeSystem.name), desc(codeSystem.importedAt)));
  }

  async createCodeSystem(dto: z.infer<typeof CodeSystemSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [s] = await tx.insert(codeSystem).values({ ...dto, organizationId: tenantId, active: true, codeCount: 0, importedBy: p.userId }).returning();
        await this.audit.record(tx, { action: 'code_system.created', category: 'change', resourceType: 'code_system', resourceId: s!.id, newValue: s });
        return s!;
      });
    } catch (e) {
      rethrowDbGuard(e, SYSTEM_EXISTS);
    }
  }

  /** Validates every row; imports the valid ones and reports the rest (FR-ADM-016). Re-importing a code updates its text. */
  async importCodes(systemId: string, rows: { code: string; display: string }[]) {
    const tenantId = this.ctx.require().tenantId;
    const errors: { row: number; reason: string }[] = [];
    const valid = new Map<string, string>();
    rows.forEach((r, i) => {
      const c = r.code.trim();
      const d = r.display.trim().replace(/\s+/g, ' ');
      if (!c || c.length > 40) errors.push({ row: i + 1, reason: 'code missing or longer than 40 characters' });
      else if (!d || d.length > 500) errors.push({ row: i + 1, reason: 'description missing or longer than 500 characters' });
      else if (valid.has(c)) errors.push({ row: i + 1, reason: `code ${c} appears twice in this batch` });
      else valid.set(c, d);
    });
    return this.db.withTenant(async (tx) => {
      const [s] = await tx.select().from(codeSystem).where(eq(codeSystem.id, systemId)).for('update').limit(1);
      if (!s) throw notFound('Code system');
      const values = [...valid].map(([c, d]) => ({ organizationId: tenantId, codeSystemId: systemId, code: c, display: d }));
      // Chunked so one statement never carries more than ~10k parameters.
      for (let i = 0; i < values.length; i += 500) {
        await tx.insert(code).values(values.slice(i, i + 500)).onConflictDoUpdate({ target: [code.codeSystemId, code.code], set: { display: sql`excluded.display` } });
      }
      const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(code).where(eq(code.codeSystemId, systemId))) as [{ n: number }];
      await tx.update(codeSystem).set({ codeCount: n }).where(eq(codeSystem.id, systemId));
      await this.audit.record(tx, { action: 'code_system.imported', category: 'change', resourceType: 'code_system', resourceId: systemId, metadata: { imported: values.length, rejected: errors.length, total: n } });
      return { imported: values.length, rejected: errors.length, errors: errors.slice(0, 100), total: n };
    });
  }

  async setCodeSystemActive(systemId: string, active: boolean) {
    return this.db.withTenant(async (tx) => {
      const [before] = await tx.select().from(codeSystem).where(eq(codeSystem.id, systemId)).limit(1);
      if (!before) throw notFound('Code system');
      const [after] = await tx.update(codeSystem).set({ active }).where(eq(codeSystem.id, systemId)).returning();
      await this.audit.record(tx, { action: 'code_system.updated', category: 'change', resourceType: 'code_system', resourceId: systemId, oldValue: { active: before.active }, newValue: { active } });
      return after!;
    });
  }

  /** The code sets bundled with UCMS (current versions), and whether this clinic codes with each. */
  async listBundledCodeSystems() {
    return this.db.withTenant(async (tx) => {
      const enabled = await enabledBundledSets(this.config, tx);
      const rows = await tx.select().from(systemCodeSystem).where(and(eq(systemCodeSystem.current, true), inArray(systemCodeSystem.kind, ['diagnosis', 'procedure']))).orderBy(asc(systemCodeSystem.kind), asc(systemCodeSystem.name));
      // position: where the set stands in the clinic's order (ties in search follow it).
      return rows.map((r) => ({ id: r.id, kind: r.kind, key: r.key, name: r.name, version: r.version, publisher: r.publisher, licence: r.licence, codeCount: r.codeCount, loadedAt: r.loadedAt, enabled: enabled.includes(r.key), position: enabled.includes(r.key) ? enabled.indexOf(r.key) : null }));
    });
  }

  /**
   * Search the clinic's active catalogs and the bundled sets it codes with, of one kind.
   * Order: the exact code (case and dot ignored: "j069" = J06.9), codes starting with it,
   * texts containing every word (3+ characters typed), shorter texts first; on a tie the
   * clinic's own code first, then the bundled sets in the clinic's order. When that leaves
   * room and the query is words (not a code), the closest texts follow (typos: "diabtes",
   * "hipertensi"): nearest first through each set's GiST index, so the cost is bounded.
   * Each bundled set is searched through its own partial indexes (src/db/codesets.ts).
   */
  async searchCodes(kind: 'diagnosis' | 'procedure', q: string, limit: number): Promise<CodeHit[]> {
    const lower = q.toLowerCase().replace(/\s+/g, ' ').trim();
    // The query as a code: case, dots and spaces ignored ("j06 9" and "J06.9" find J06.9).
    const compact = lower.replace(/[.\s]/g, '');
    const words = lower.split(' ').filter(Boolean).slice(0, 8);
    const textual = lower.length >= 3;
    const looksLikeCode = /^[a-z]\d/.test(compact);
    // Closest texts only for words a person typed: not for a code, not for punctuation.
    const typoSearch = lower.length >= 4 && !looksLikeCode && /[\p{L}\p{N}]{3}/u.test(lower);
    type Row = { id: string; code: string; display: string; system: string; system_name: string; version: string; leaf: boolean | null; source: 'clinic' | 'bundled' };
    const arm = (codeCol: string, searchCol: string) => {
      const codeKey = sql`replace(lower(${sql.raw(codeCol)}), '.', '')`;
      const prefix = compact ? sql`${codeKey} like ${`${likeText(compact)}%`}` : sql`false`;
      const all = textual ? sql.join(words.map((w) => sql`${sql.raw(searchCol)} like ${`%${likeText(w)}%`}`), sql` and `) : sql`false`;
      return { exact: sql`(${codeKey} = ${compact})`, prefix: sql`(${prefix})`, words: sql`(${all})` };
    };
    const view = (h: Row): CodeHit => ({ id: h.id, code: h.code, display: h.display, system: h.system, systemName: h.system_name, version: h.version, leaf: h.leaf, source: h.source });
    return this.db.withTenant(async (tx) => {
      // A search is a keystroke: it never holds a connection for long.
      await tx.execute(sql`select set_config('statement_timeout', '3000', true)`);
      const enabled = await enabledBundledSets(this.config, tx);
      const sets = (await tx
        .select({ id: systemCodeSystem.id, key: systemCodeSystem.key, name: systemCodeSystem.name, version: systemCodeSystem.version })
        .from(systemCodeSystem)
        .where(and(eq(systemCodeSystem.kind, kind), eq(systemCodeSystem.current, true)))).filter((x) => enabled.includes(x.key)).sort((a, b) => enabled.indexOf(a.key) - enabled.indexOf(b.key));
      const c = arm('c.code', 'c.search');
      const b = arm('sc.code', 'sc.search');
      // One arm per bundled set, each bound to its system_id so its partial indexes apply.
      const bundledArm = (fn: (s: (typeof sets)[number], pos: number) => ReturnType<typeof sql>) => sets.map((x, i) => sql` union all ${fn(x, i + 1)}`);
      const main = await tx.execute<Row>(sql`
        select id, code, display, system, system_name, version, leaf, source from (
          select c.id, c.code, c.display, cs.key as system, cs.name as system_name, cs.version, null::boolean as leaf, 'clinic' as source, 0 as pos,
                 ${c.exact} as exact, ${c.prefix} as prefix, ${c.words} as words
            from code c join code_system cs on cs.id = c.code_system_id
           where cs.kind = ${kind} and cs.active and (${c.prefix} or ${c.words})
          ${sql.join(bundledArm((x, pos) => sql`
          select sc.id, sc.code, sc.display, ${x.key}::text, ${x.name}::text, ${x.version}::text, sc.leaf, 'bundled', ${pos}::int, ${b.exact}, ${b.prefix}, ${b.words}
            from system_code sc
           where sc.system_id = ${x.id} and (${b.prefix} or ${b.words})`), sql``)}
        ) hits
        order by exact desc, prefix desc, words desc, pos, length(display), code, system
        limit ${limit}`);
      const hits = main.rows.map(view);
      if (hits.length >= limit || !typoSearch) return hits;
      // Typos: the nearest texts by word similarity (≥ 0.5: about one wrong letter in a word).
      const room = limit - hits.length;
      // Each set yields its nearest candidates by distance alone (a KNN index scan stops early);
      // ties are then ordered here, so a few more candidates than needed are taken.
      const pool = Math.min(200, room * 4);
      const seen = sql.param(hits.map((h) => h.id));
      // Clinic sets have a GIN index only: filter through it at the same threshold first.
      await tx.execute(sql`select set_config('pg_trgm.word_similarity_threshold', '0.5', true)`);
      const near = await tx.execute<Row>(sql`
        select id, code, display, system, system_name, version, leaf, source from (
          (select c.id, c.code, c.display, cs.key as system, cs.name as system_name, cs.version, null::boolean as leaf, 'clinic' as source, 0 as pos, ${lower} <<-> c.search as dist
             from code c join code_system cs on cs.id = c.code_system_id
            where cs.kind = ${kind} and cs.active and ${lower} <% c.search and not (c.id = any(${seen}::uuid[]))
            order by ${lower} <<-> c.search limit ${pool})
          ${sql.join(bundledArm((x, pos) => sql`
          (select sc.id, sc.code, sc.display, ${x.key}::text, ${x.name}::text, ${x.version}::text, sc.leaf, 'bundled', ${pos}::int, ${lower} <<-> sc.search
             from system_code sc
            where sc.system_id = ${x.id} and not (sc.id = any(${seen}::uuid[]))
            order by ${lower} <<-> sc.search limit ${pool})`), sql``)}
        ) near
        where dist <= 0.5
        order by dist, pos, length(display), code, system
        limit ${room}`);
      return hits.concat(near.rows.map(view));
    });
  }

  /**
   * The user's favourite codes of a kind: active clinic sets, and bundled sets the clinic codes
   * with — shown as the code of the CURRENT edition (a favourite survives a new edition).
   */
  async favourites(kind: 'diagnosis' | 'procedure'): Promise<CodeHit[]> {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const enabled = await enabledBundledSets(this.config, tx);
      const r = await tx.execute<{ id: string; code: string; display: string; system: string; system_name: string; version: string; leaf: boolean | null; source: 'clinic' | 'bundled' }>(sql`
        select c.id, c.code, c.display, cs.key as system, cs.name as system_name, cs.version, null::boolean as leaf, 'clinic' as source
          from code_favourite f join code c on c.id = f.code_id join code_system cs on cs.id = c.code_system_id
         where f.user_id = ${p.userId} and cs.kind = ${kind} and cs.active
        union
        select cur.id, cur.code, cur.display, cs.key, cs.name, cs.version, cur.leaf, 'bundled'
          from system_code_favourite f
          join system_code fc on fc.id = f.system_code_id
          join system_code_system fs on fs.id = fc.system_id
          join system_code_system cs on cs.key = fs.key and cs.current
          join system_code cur on cur.system_id = cs.id and cur.code = fc.code
         where f.user_id = ${p.userId} and cs.kind = ${kind} and cs.key = any(${sql.param(enabled)}::text[])
        order by code, system`);
      return r.rows.map((h) => ({ id: h.id, code: h.code, display: h.display, system: h.system, systemName: h.system_name, version: h.version, leaf: h.leaf, source: h.source }));
    });
  }

  /**
   * A favourite is a clinic code or a bundled code; a bundled one is kept as the code of the
   * current edition (an older edition's id — e.g. from a diagnosis — is mapped to it).
   * Removing works on any edition of the code, and whatever happened to its set since.
   */
  async setFavourite(codeId: string, on: boolean) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    return this.db.withTenant(async (tx) => {
      const [c] = await tx.select({ id: code.id }).from(code).where(eq(code.id, codeId)).limit(1);
      if (c) {
        if (on) await tx.insert(codeFavourite).values({ organizationId: tenantId, userId: p.userId, codeId }).onConflictDoNothing();
        else await tx.delete(codeFavourite).where(and(eq(codeFavourite.userId, p.userId), eq(codeFavourite.codeId, codeId)));
        return { codeId, favourite: on };
      }
      if (!on) {
        // Every edition of the same set key + code.
        await tx.execute(sql`
          delete from system_code_favourite f
           using system_code fc, system_code_system fs, system_code tc, system_code_system ts
           where f.user_id = ${p.userId} and fc.id = f.system_code_id and fs.id = fc.system_id
             and tc.id = ${codeId} and ts.id = tc.system_id and fs.key = ts.key and fc.code = tc.code`);
        return { codeId, favourite: false };
      }
      const cur = await currentBundledCode(tx, await enabledBundledSets(this.config, tx), codeId);
      if (!cur) throw notFound('Code');
      await tx.insert(systemCodeFavourite).values({ organizationId: tenantId, userId: p.userId, systemCodeId: cur.id }).onConflictDoNothing();
      return { codeId: cur.id, favourite: true };
    });
  }

  static badKind(kind: string): never {
    throw new BadRequestException({ code: 'VALIDATION_FAILED', message: `Unknown catalog kind ${kind}` });
  }
}
