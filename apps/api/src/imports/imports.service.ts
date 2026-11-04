import { BadRequestException, ConflictException, ForbiddenException, HttpException, Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AuditService, type AuditInput } from '../audit/audit.service.js';
import type { Permission } from '../authz/permissions.js';
import { BillingContextService } from '../billing/billing-context.js';
import { insertPrice } from '../billing/catalog.js';
import { logRead, resolveSite } from '../clinical/clinical-common.js';
import { normalizeIdentifier, PatientsService, summarize } from '../clinical/patients/patients.service.js';
import type { IdentifierType } from '../configuration/config-catalog.js';
import { appUser, billingService, dataImport, medication, patient, patientIdentifier, payer, practitioner, site } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { buildXlsx } from '../reports/xlsx.js';
import { TenantContext, type Principal } from '../tenant/tenant-context.js';
import { CODE_SET_COLUMNS, COLUMNS, MAX_FILE_BYTES, MAX_ROWS, NEEDS, normalizeHeader, parseCell, type Column, type ImportEntity } from './import-specs.js';
import { FileProblem, readTable } from './tabular.js';

export interface Issue {
  /** The spreadsheet row (header = 1); null for the file as a whole. */
  row: number | null;
  column: string | null;
  code: string;
  params?: Record<string, unknown>;
}
interface Row {
  line: number;
  v: Record<string, unknown>;
  /** Columns whose cell could not be read (already reported; not reported again as missing). */
  bad: Set<string>;
}
interface Check {
  errors: Issue[];
  warnings: Issue[];
  /** What a commit does, prepared by the check (ids resolved, values normalized). */
  apply: (tx: Tx, importId: string) => Promise<Record<string, number>>;
}
interface Rules {
  currency: string;
  currencyDecimals: number;
  taxKeys: Set<string>;
  identifierTypes: IdentifierType[];
  requiredFields: string[];
}

const REPORT_LIMIT = 500;
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const s = (v: unknown) => (v === null || v === undefined ? null : String(v));
/** Pairs of values as one JSON parameter, joined in SQL with jsonb_to_recordset. */
const json = (rows: unknown[]) => JSON.stringify(rows);

/** Which column a missing required patient field is reported under. */
const FIELD_COLUMN: Record<string, string> = { given_name: 'given_name', family_name: 'family_name', date_of_birth: 'date_of_birth', sex: 'sex', phone: 'phone', address: 'address_line1', name: 'given_name' };

/**
 * Master data import (FR-ADM-016): a CSV or .xlsx file of patients, practitioners, services,
 * prices, drugs or payers is checked row by row (format, the clinic's rules, duplicates in the
 * file and in the clinic) into a report of errors and warnings, then committed all or nothing:
 * a file with one error creates nothing. The file's SHA-256 ties the commit to the file checked;
 * warnings (possible duplicate patients…) must be accepted. Every record created is audited as
 * if entered by hand, and the import itself is kept in history (data_import).
 */
@Injectable()
export class ImportsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PatientsService) private readonly patients: PatientsService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  // ---- what can be imported ------------------------------------------------------------------

  private can(p: Principal, entity: ImportEntity) {
    return NEEDS[entity].every((perm: Permission) => p.permissions.has(perm));
  }

  private async rules(): Promise<Rules> {
    const [b, r] = await Promise.all([this.billing.load(), this.patients.rules()]);
    return { currency: b.currency, currencyDecimals: b.currencyDecimals, taxKeys: new Set(b.taxes.filter((t) => t.active).map((t) => t.key)), identifierTypes: r.types.filter((t) => t.active), requiredFields: r.required };
  }

  /** The patient file carries one column per identifier type the clinic uses. */
  private columns(entity: ImportEntity, rules: Rules): Column[] {
    if (entity !== 'patients') return COLUMNS[entity];
    const req = new Set(rules.requiredFields);
    return [
      ...COLUMNS.patients.map((c) => (req.has(c.key) ? { ...c, note: [c.note, 'required by the clinic unless identity_incomplete'].filter(Boolean).join('; ') } : c)),
      ...rules.identifierTypes.map((t): Column => ({ key: `identifier.${t.key}`, type: 'text', max: 100, example: '', note: [t.label, t.required ? 'required by the clinic' : null, t.unique ? 'unique' : null, t.pattern ? `format ${t.pattern}` : null].filter(Boolean).join('; ') })),
    ];
  }

  async overview() {
    const p = this.ctx.requirePrincipal();
    const rules = await this.rules();
    return this.db.withTenant(async (tx) => {
      const history = await tx
        .select({ id: dataImport.id, entity: dataImport.entity, fileName: dataImport.fileName, fileSha256: dataImport.fileSha256, rowCount: dataImport.rowCount, created: dataImport.created, importedAt: dataImport.importedAt, importedByName: appUser.displayName })
        .from(dataImport)
        .innerJoin(appUser, eq(appUser.id, dataImport.importedBy))
        .orderBy(desc(dataImport.importedAt))
        .limit(50);
      return {
        maxRows: MAX_ROWS,
        maxBytes: MAX_FILE_BYTES,
        currency: rules.currency,
        currencyDecimals: rules.currencyDecimals,
        entities: (Object.keys(COLUMNS) as ImportEntity[]).map((entity) => ({ entity, allowed: this.can(p, entity), columns: this.columns(entity, rules) })),
        codeSets: { columns: CODE_SET_COLUMNS, allowed: p.permissions.has('config.manage') },
        history,
      };
    });
  }

  // ---- templates --------------------------------------------------------------------------------

  async template(entity: ImportEntity | 'code_sets', format: 'csv' | 'xlsx') {
    const rules = await this.rules();
    const cols = entity === 'code_sets' ? CODE_SET_COLUMNS : this.columns(entity, rules);
    const fileName = `ucms-import-${entity.replace('_', '-')}.${format}`;
    if (format === 'csv') return { fileName, contentType: 'text/csv; charset=utf-8', body: Buffer.from(`﻿${cols.map((c) => c.key).join(',')}\r\n`, 'utf8') };
    const describe = (c: Column) => {
      const base: Record<Column['type'], string> = {
        text: `text${c.max ? ` (up to ${c.max} characters)` : ''}`,
        enum: `one of: ${(c.values ?? []).join(', ')}`,
        date: 'date YYYY-MM-DD (or an Excel date)',
        bool: 'yes or no',
        money: `amount in ${rules.currency} (${rules.currencyDecimals} decimals at most)`,
        decimal: 'number (3 decimals at most)',
        email: 'e-mail address',
        code: 'code: letters, digits, . _ - (up to 40)',
        key: 'key: lowercase letters, digits and _',
        country: 'two-letter country code',
      };
      return [base[c.type], c.default !== undefined ? `empty = ${c.default}` : null].filter(Boolean).join('; ');
    };
    const body = buildXlsx(
      [
        // Every column as Text: Excel keeps a 16-digit id, a leading zero and a typed date as typed.
        { name: 'Data', rows: [cols.map((c) => c.key)], boldRows: [0], widths: cols.map((c) => Math.min(40, Math.max(12, c.key.length + 2))), textColumns: true },
        { name: 'Columns', rows: [['column', 'required', 'format', 'example', 'note'], ...cols.map((c) => [c.key, c.required ? 'yes' : '', describe(c), c.example, c.note ?? ''])], boldRows: [0], widths: [24, 10, 48, 28, 60] },
      ],
      rules.currencyDecimals,
    );
    return { fileName, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body };
  }

  // ---- check and commit -------------------------------------------------------------------------

  /** The file read into rows of values by column, with the problems found reading it. */
  private read(entity: ImportEntity, buf: Buffer, rules: Rules) {
    if (!buf.length) throw new BadRequestException({ code: 'FILE_EMPTY', message: 'The file is empty' });
    if (buf.length > MAX_FILE_BYTES) throw new BadRequestException({ code: 'FILE_TOO_LARGE', message: `The file is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB`, params: { maxBytes: MAX_FILE_BYTES } });
    let table;
    try {
      table = readTable(buf, MAX_ROWS);
    } catch (e) {
      if (e instanceof FileProblem) throw new BadRequestException({ code: e.code, message: e.message, params: e.params });
      throw e;
    }
    const cols = this.columns(entity, rules);
    const byKey = new Map(cols.map((c) => [c.key, c]));
    const index = new Map<string, number>();
    const unknown: string[] = [];
    const duplicated: string[] = [];
    table.headers.forEach((h, i) => {
      const k = normalizeHeader(h);
      if (!k) return;
      if (!byKey.has(k)) unknown.push(h);
      else if (index.has(k)) duplicated.push(k);
      else index.set(k, i);
    });
    if (duplicated.length) throw new BadRequestException({ code: 'COLUMNS_DUPLICATED', message: `Columns appear twice: ${duplicated.join(', ')}`, params: { columns: duplicated } });
    const missing = cols.filter((c) => c.required && !index.has(c.key)).map((c) => c.key);
    if (missing.length || !index.size) throw new BadRequestException({ code: 'COLUMNS_MISSING', message: `Required columns are missing: ${(missing.length ? missing : cols.filter((c) => c.required).map((c) => c.key)).join(', ') || 'no known column'}`, params: { columns: missing } });
    const errors: Issue[] = [];
    const warnings: Issue[] = unknown.length ? [{ row: null, column: null, code: 'COLUMNS_IGNORED', params: { columns: unknown.join(', ') } }] : [];
    const rows: Row[] = table.rows.map((r) => {
      const v: Record<string, unknown> = {};
      const bad = new Set<string>();
      for (const c of cols) {
        const i = index.get(c.key);
        // A column the file does not have is empty in every row (its default applies).
        const res = parseCell(c, i === undefined ? '' : (r.cells[i] ?? ''), rules.currencyDecimals);
        if (res.ok) v[c.key] = res.value;
        else {
          bad.add(c.key);
          errors.push({ row: r.line, column: c.key, code: res.code, params: res.params });
        }
      }
      return { line: r.line, v, bad };
    });
    return { format: table.format, rows, errors, warnings, present: [...index.keys()] };
  }

  private async check(tx: Tx, entity: ImportEntity, rows: Row[], present: string[], rules: Rules, p: Principal): Promise<Check> {
    switch (entity) {
      case 'patients':
        return this.checkPatients(tx, rows, rules, p);
      case 'practitioners':
        return this.checkPractitioners(tx, rows, present, p);
      case 'services':
        return this.checkServices(tx, rows, rules, p);
      case 'tariffs':
        return this.checkTariffs(tx, rows, rules, p);
      case 'drugs':
        return this.checkDrugs(tx, rows, present, rules, p);
      case 'payers':
        return this.checkPayers(tx, rows, p);
    }
  }

  private report(entity: ImportEntity, fileName: string, hash: string, format: string, rows: number, errors: Issue[], warnings: Issue[]) {
    const order = (a: Issue, b: Issue) => (a.row ?? 0) - (b.row ?? 0);
    return {
      entity,
      fileName,
      sha256: hash,
      format,
      rows,
      ready: errors.length === 0,
      errorCount: errors.length,
      warningCount: warnings.length,
      errors: [...errors].sort(order).slice(0, REPORT_LIMIT),
      warnings: [...warnings].sort(order).slice(0, REPORT_LIMIT),
    };
  }

  private guard(entity: ImportEntity) {
    const p = this.ctx.requirePrincipal();
    if (!this.can(p, entity)) throw new ForbiddenException({ code: 'IMPORT_FORBIDDEN', message: `Importing ${entity} needs: ${NEEDS[entity].join(', ')}`, params: { needs: NEEDS[entity] } });
    return p;
  }

  async validate(entity: ImportEntity, fileName: string, buf: Buffer) {
    const p = this.guard(entity);
    const rules = await this.rules();
    const hash = sha256(buf);
    const read = this.read(entity, buf, rules);
    return this.db.withTenant(async (tx) => {
      const c = await this.check(tx, entity, read.rows, read.present, rules, p);
      const warnings = [...read.warnings, ...c.warnings, ...(await this.alreadyImported(tx, entity, hash))];
      const errors = [...read.errors, ...c.errors];
      // Possible duplicates name existing patients: the check is a read of the register.
      await logRead(this.audit, tx, 'data.import_checked', 'data_import', undefined, { entity, fileName, sha256: hash, rows: read.rows.length, errors: errors.length, warnings: warnings.length });
      return this.report(entity, fileName, hash, read.format, read.rows.length, errors, warnings);
    });
  }

  private async alreadyImported(tx: Tx, entity: ImportEntity, hash: string): Promise<Issue[]> {
    const [prev] = await tx.select({ at: dataImport.importedAt }).from(dataImport).where(and(eq(dataImport.entity, entity), eq(dataImport.fileSha256, hash))).orderBy(desc(dataImport.importedAt)).limit(1);
    return prev ? [{ row: null, column: null, code: 'ALREADY_IMPORTED', params: { at: prev.at.toISOString() } }] : [];
  }

  async commit(entity: ImportEntity, fileName: string, buf: Buffer, opts: { sha256: string; acceptWarnings: boolean }) {
    const p = this.guard(entity);
    const hash = sha256(buf);
    if (hash !== opts.sha256) throw new BadRequestException({ code: 'IMPORT_FILE_CHANGED', message: 'This is not the file that was checked: check it again before importing' });
    const rules = await this.rules();
    const read = this.read(entity, buf, rules);
    const importId = randomUUID();
    try {
      return await this.db.withTenant(async (tx) => {
        const c = await this.check(tx, entity, read.rows, read.present, rules, p);
        const errors = [...read.errors, ...c.errors];
        const warnings = [...read.warnings, ...c.warnings, ...(await this.alreadyImported(tx, entity, hash))];
        const report = this.report(entity, fileName, hash, read.format, read.rows.length, errors, warnings);
        if (errors.length) throw new ConflictException({ code: 'IMPORT_INVALID', message: 'The file has errors: nothing was imported', report });
        if (warnings.length && !opts.acceptWarnings) throw new ConflictException({ code: 'IMPORT_WARNINGS', message: 'The file has warnings to accept before importing', report });
        const created = await c.apply(tx, importId);
        await tx.insert(dataImport).values({ id: importId, organizationId: this.ctx.require().tenantId, entity, fileName, fileSha256: hash, rowCount: read.rows.length, created, importedBy: p.userId });
        await this.audit.record(tx, { action: 'data.imported', category: 'change', resourceType: 'data_import', resourceId: importId, newValue: { entity, fileName, sha256: hash, rows: read.rows.length, created }, metadata: { warningsAccepted: warnings.length } });
        return { importId, entity, rows: read.rows.length, created };
      });
    } catch (e) {
      if (e instanceof HttpException) throw e;
      // A record created by someone else meanwhile (a unique key): nothing was imported.
      const pg = e as { code?: string; constraint?: string; cause?: { code?: string; constraint?: string } };
      const code = pg.code ?? pg.cause?.code;
      if (code === '23505' || code === '23503' || code === '23514' || code === 'P0001') throw new ConflictException({ code: 'IMPORT_FAILED', message: 'The clinic data changed while importing: nothing was imported; check the file again', params: { constraint: pg.constraint ?? pg.cause?.constraint ?? null } });
      throw e;
    }
  }

  // ---- patients -----------------------------------------------------------------------------

  private async checkPatients(tx: Tx, rows: Row[], rules: Rules, p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const tenantId = this.ctx.require().tenantId;
    const sites = await tx.select({ id: site.id, code: site.code, status: site.status }).from(site);
    const allowed = new Map(sites.filter((x) => x.status === 'active' && (p.siteIds === null || p.siteIds.includes(x.id))).map((x) => [x.code.toLowerCase(), x.id]));
    const known = new Set(sites.map((x) => x.code.toLowerCase()));
    const defaultSite = rows.some((r) => !r.v.site_code) ? await resolveSite(tx, p) : null;

    const prepared = rows.map((r) => {
      const v = r.v;
      const identityIncomplete = v.identity_incomplete === true;
      const identifiers = rules.identifierTypes.filter((t) => v[`identifier.${t.key}`]).map((t) => ({ type: t.key, value: String(v[`identifier.${t.key}`]) }));
      const address = { line1: s(v.address_line1), line2: s(v.address_line2), city: s(v.city), region: s(v.region), postalCode: s(v.postal_code), country: s(v.country) };
      const ids = this.patients.checkIdentifiers(rules.identifierTypes, identifiers, { identityIncomplete });
      for (const pr of ids.problems) errors.push({ row: r.line, column: pr.field.replace(/^identifiers\./, 'identifier.'), code: pr.code });
      const missing = identityIncomplete ? [] : this.patients.checkRequired(rules.requiredFields, { givenName: s(v.given_name), familyName: s(v.family_name), dateOfBirth: s(v.date_of_birth), sex: s(v.sex) ?? 'unknown', phone: s(v.phone), address, identifierCount: identifiers.length });
      for (const f of missing) {
        if (f === 'identifier') errors.push({ row: r.line, column: null, code: 'PATIENT_IDENTIFIER_REQUIRED' });
        else if (!r.bad.has(FIELD_COLUMN[f] ?? '')) errors.push({ row: r.line, column: FIELD_COLUMN[f] ?? null, code: f === 'name' ? 'PATIENT_NAME_REQUIRED' : 'PATIENT_FIELD_REQUIRED' });
      }
      let siteId = defaultSite;
      if (v.site_code) {
        siteId = allowed.get(String(v.site_code).toLowerCase()) ?? null;
        if (!siteId) errors.push({ row: r.line, column: 'site_code', code: known.has(String(v.site_code).toLowerCase()) ? 'SITE_NOT_ALLOWED' : 'UNKNOWN_SITE' });
      }
      return { r, identityIncomplete, ids: ids.identifiers, address, siteId };
    });

    // Identifiers: unique in the file and in the clinic (types marked unique); otherwise a warning.
    const seen = new Map<string, number>();
    for (const x of prepared) {
      for (const i of x.ids) {
        const k = `${i.typeKey}\u0000${i.normalizedValue}`;
        const other = seen.get(k);
        if (other !== undefined && i.enforceUnique) errors.push({ row: x.r.line, column: `identifier.${i.typeKey}`, code: 'DUPLICATE_IN_FILE', params: { otherRow: other } });
        else if (other === undefined) seen.set(k, x.r.line);
      }
    }
    const idPairs = prepared.flatMap((x) => x.ids.map((i) => ({ t: i.typeKey, n: i.normalizedValue })));
    if (idPairs.length) {
      const found = await tx.execute<{ t: string; n: string; enforce_unique: boolean; mrn: string }>(sql`
        select pi.type_key as t, pi.normalized_value as n, pi.enforce_unique, p.mrn
          from ${patientIdentifier} pi join ${patient} p on p.id = pi.patient_id
          join (select distinct t, n from jsonb_to_recordset(${json(idPairs)}::jsonb) as v(t text, n text)) v on v.t = pi.type_key and v.n = pi.normalized_value`);
      const taken = new Map(found.rows.map((f) => [`${f.t}\u0000${f.n}`, f]));
      for (const x of prepared) {
        for (const i of x.ids) {
          const f = taken.get(`${i.typeKey}\u0000${i.normalizedValue}`);
          if (!f) continue;
          if (f.enforce_unique && i.enforceUnique) errors.push({ row: x.r.line, column: `identifier.${i.typeKey}`, code: 'IDENTIFIER_TAKEN', params: { mrn: f.mrn } });
          else warnings.push({ row: x.r.line, column: `identifier.${i.typeKey}`, code: 'POSSIBLE_DUPLICATE', params: { mrn: f.mrn, reason: 'identifier' } });
        }
      }
    }

    // Possible duplicates (BR-004): the same name and birth date, or the same phone — in the file or in the clinic.
    const nameOf = (v: Record<string, unknown>) => `${s(v.given_name) ?? ''} ${s(v.family_name) ?? ''}`.toLowerCase();
    const inFile = new Map<string, number>();
    for (const x of prepared) {
      if (!x.r.v.date_of_birth || !nameOf(x.r.v).trim()) continue;
      const k = `${nameOf(x.r.v).trim()}\u0000${x.r.v.date_of_birth}`;
      const other = inFile.get(k);
      if (other !== undefined) warnings.push({ row: x.r.line, column: null, code: 'POSSIBLE_DUPLICATE_IN_FILE', params: { otherRow: other } });
      else inFile.set(k, x.r.line);
    }
    const byName = prepared.filter((x) => x.r.v.date_of_birth && nameOf(x.r.v).trim()).map((x) => ({ i: x.r.line, dob: x.r.v.date_of_birth, name: nameOf(x.r.v) }));
    const byPhone = prepared.map((x) => ({ i: x.r.line, d: String(x.r.v.phone ?? '').replace(/\D/g, '') })).filter((x) => x.d.length >= 6);
    const matches = new Map<number, Map<string, string>>();
    const addMatch = (line: number, mrn: string, reason: string) => (matches.get(line) ?? matches.set(line, new Map()).get(line)!).set(mrn, reason);
    if (byName.length) {
      const r = await tx.execute<{ i: number; mrn: string }>(sql`
        select v.i, p.mrn from jsonb_to_recordset(${json(byName)}::jsonb) as v(i int, dob date, name text)
          join ${patient} p on p.date_of_birth = v.dob and similarity(p.name_search, v.name) > 0.45
         where p.status <> 'inactive'`);
      for (const m of r.rows) addMatch(Number(m.i), m.mrn, 'name_and_birth_date');
    }
    if (byPhone.length) {
      const r = await tx.execute<{ i: number; mrn: string }>(sql`
        select v.i, p.mrn from jsonb_to_recordset(${json(byPhone)}::jsonb) as v(i int, d text)
          join ${patient} p on regexp_replace(coalesce(p.phone, ''), '[^0-9]', '', 'g') = v.d
         where p.status <> 'inactive'`);
      for (const m of r.rows) if (!matches.get(Number(m.i))?.has(m.mrn)) addMatch(Number(m.i), m.mrn, 'phone');
    }
    for (const [line, m] of matches) warnings.push({ row: line, column: null, code: 'POSSIBLE_DUPLICATE', params: { mrn: [...m.keys()].slice(0, 3).join(', '), reason: [...new Set(m.values())].join(', ') } });

    return {
      errors,
      warnings,
      apply: async (tx2, importId) => {
        // MRNs for the whole file at once, in file order.
        const n = prepared.length;
        const r = await tx2.execute<{ value: string }>(sql`
          insert into org_counter (organization_id, scope, period, value) values (${tenantId}, 'mrn', '', ${n})
          on conflict (organization_id, scope, period) do update set value = org_counter.value + ${n}
          returning value`);
        const first = Number(r.rows[0]!.value) - n + 1;
        const audits: AuditInput[] = [];
        for (let start = 0; start < n; start += 500) {
          const chunk = prepared.slice(start, start + 500);
          const inserted = await tx2
            .insert(patient)
            .values(chunk.map((x, k) => ({
              organizationId: tenantId,
              siteId: x.siteId!,
              mrn: `MRN-${String(first + start + k).padStart(6, '0')}`,
              givenName: s(x.r.v.given_name),
              familyName: s(x.r.v.family_name),
              sex: (s(x.r.v.sex) ?? 'unknown') as 'female' | 'male' | 'other' | 'unknown',
              dateOfBirth: s(x.r.v.date_of_birth),
              birthDateEstimated: x.r.v.birth_date_estimated === true,
              phone: s(x.r.v.phone),
              email: s(x.r.v.email),
              address: Object.fromEntries(Object.entries(x.address).filter(([, val]) => val !== null)) as Record<string, string>,
              identityIncomplete: x.identityIncomplete,
              allergyStatus: 'unknown' as const,
              status: 'active' as const,
              createdBy: p.userId,
              updatedBy: p.userId,
              rowVersion: 1,
            })))
            .returning();
          const byMrn = new Map(inserted.map((row) => [row.mrn, row]));
          const idRows = chunk.flatMap((x, k) => {
            const row = byMrn.get(`MRN-${String(first + start + k).padStart(6, '0')}`)!;
            return x.ids.map((i) => ({ ...i, organizationId: tenantId, patientId: row.id, createdBy: p.userId }));
          });
          for (let j = 0; j < idRows.length; j += 1000) await tx2.insert(patientIdentifier).values(idRows.slice(j, j + 1000));
          chunk.forEach((x, k) => {
            const row = byMrn.get(`MRN-${String(first + start + k).padStart(6, '0')}`)!;
            audits.push({ action: 'patient.created', category: 'change', resourceType: 'patient', resourceId: row.id, newValue: { ...summarize(row), identifiers: x.ids.map((i) => ({ type: i.typeKey, value: i.value })) }, metadata: { importId, row: x.r.line, identityIncomplete: x.identityIncomplete } });
          });
        }
        await this.audit.recordMany(tx2, audits);
        return { patients: n };
      },
    };
  }

  // ---- practitioners --------------------------------------------------------------------------

  private async checkPractitioners(tx: Tx, rows: Row[], present: string[], p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    const emails = [...new Set(rows.map((r) => s(r.v.email)?.toLowerCase()).filter((e): e is string => Boolean(e)))];
    const users = emails.length ? await tx.select({ id: appUser.id, email: appUser.email }).from(appUser).where(inArray(sql`lower(${appUser.email})`, emails)) : [];
    const byEmail = new Map(users.map((u) => [u.email.toLowerCase(), u.id]));
    const seen = new Map<string, number>();
    const plan: { line: number; userId: string; v: Record<string, unknown> }[] = [];
    for (const r of rows) {
      const e = s(r.v.email)?.toLowerCase();
      if (!e) continue;
      const other = seen.get(e);
      if (other !== undefined) {
        errors.push({ row: r.line, column: 'email', code: 'DUPLICATE_IN_FILE', params: { otherRow: other } });
        continue;
      }
      seen.set(e, r.line);
      const userId = byEmail.get(e);
      if (!userId) errors.push({ row: r.line, column: 'email', code: 'UNKNOWN_USER' });
      else plan.push({ line: r.line, userId, v: r.v });
    }
    return {
      errors,
      warnings: [],
      apply: async (tx2, importId) => {
        const tenantId = this.ctx.require().tenantId;
        const before = plan.length ? await tx2.select().from(practitioner).where(inArray(practitioner.userId, plan.map((x) => x.userId))) : [];
        const old = new Map(before.map((b) => [b.userId, b]));
        const audits: AuditInput[] = [];
        for (const x of plan) {
          // Only what the file has: a file without licence columns keeps the licences on record.
          const dto = {
            profession: x.v.profession as (typeof practitioner.$inferInsert)['profession'],
            ...(present.includes('license_number') ? { licenseNumber: s(x.v.license_number) } : {}),
            ...(present.includes('license_issuer') ? { licenseIssuer: s(x.v.license_issuer) } : {}),
            ...(present.includes('license_expires_on') ? { licenseExpiresOn: s(x.v.license_expires_on) } : {}),
          };
          const [after] = await tx2
            .insert(practitioner)
            .values({ organizationId: tenantId, userId: x.userId, ...dto, updatedBy: p.userId })
            .onConflictDoUpdate({ target: [practitioner.organizationId, practitioner.userId], set: { ...dto, updatedBy: p.userId } })
            .returning();
          audits.push({ action: 'practitioner.updated', category: 'change', resourceType: 'app_user', resourceId: x.userId, oldValue: old.get(x.userId) ?? null, newValue: after, metadata: { importId, row: x.line } });
        }
        await this.audit.recordMany(tx2, audits);
        return { practitioners: plan.length, updated: plan.filter((x) => old.has(x.userId)).length };
      },
    };
  }

  // ---- services, prices, drugs, payers ---------------------------------------------------------

  /** Now as the database sees it: prices start then (never back-dated, BR-009). */
  private async now(tx: Tx) {
    return new Date((await tx.execute<{ now: string | Date }>(sql`select now() as now`)).rows[0]!.now);
  }

  private taxCheck(rows: Row[], rules: Rules, errors: Issue[]) {
    for (const r of rows) if (r.v.tax_key && !rules.taxKeys.has(String(r.v.tax_key))) errors.push({ row: r.line, column: 'tax_key', code: 'UNKNOWN_TAX' });
  }

  /** One key per row (lower-cased): a key twice in the file, or already in the clinic, is an error. */
  private uniqueKeys(rows: Row[], keyOf: (r: Row) => string | null, column: string, existing: Set<string>, errors: Issue[]) {
    const seen = new Map<string, number>();
    for (const r of rows) {
      const k = keyOf(r);
      if (k === null) continue;
      const other = seen.get(k);
      if (other !== undefined) errors.push({ row: r.line, column, code: 'DUPLICATE_IN_FILE', params: { otherRow: other } });
      else if (existing.has(k)) errors.push({ row: r.line, column, code: 'ALREADY_EXISTS' });
      seen.set(k, other ?? r.line);
    }
  }

  private async checkServices(tx: Tx, rows: Row[], rules: Rules, p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    const codes = rows.map((r) => s(r.v.code)?.toLowerCase()).filter((c): c is string => Boolean(c));
    const existing = codes.length ? await tx.select({ code: sql<string>`lower(${billingService.code})` }).from(billingService).where(inArray(sql`lower(${billingService.code})`, codes)) : [];
    this.uniqueKeys(rows, (r) => s(r.v.code)?.toLowerCase() ?? null, 'code', new Set(existing.map((e) => e.code)), errors);
    this.taxCheck(rows, rules, errors);
    for (const r of rows) if (!r.v.procedure_system !== !r.v.procedure_code) errors.push({ row: r.line, column: r.v.procedure_code ? 'procedure_system' : 'procedure_code', code: 'PROCEDURE_PAIR' });
    const procs = await tx.select({ k: sql<string>`lower(${billingService.procedureSystem}) || ' ' || lower(${billingService.procedureCode})` }).from(billingService).where(and(eq(billingService.active, true), sql`${billingService.procedureCode} is not null`));
    this.uniqueKeys(rows, (r) => (r.v.procedure_system && r.v.procedure_code ? `${String(r.v.procedure_system).toLowerCase()} ${String(r.v.procedure_code).toLowerCase()}` : null), 'procedure_code', new Set(procs.map((x) => x.k)), errors);
    return {
      errors,
      warnings: [],
      apply: async (tx2, importId) => {
        const tenantId = this.ctx.require().tenantId;
        const now = await this.now(tx2);
        const audits: AuditInput[] = [];
        let prices = 0;
        for (let start = 0; start < rows.length; start += 500) {
          const chunk = rows.slice(start, start + 500);
          const inserted = await tx2
            .insert(billingService)
            .values(chunk.map((r) => ({ organizationId: tenantId, code: String(r.v.code), name: String(r.v.name), category: r.v.category as (typeof billingService.$inferInsert)['category'], unit: s(r.v.unit), taxKey: s(r.v.tax_key), procedureSystem: s(r.v.procedure_system), procedureCode: s(r.v.procedure_code), addToEveryEncounter: r.v.add_to_every_encounter === true, active: true, createdBy: p.userId, updatedBy: p.userId })))
            .returning();
          const byCode = new Map(inserted.map((row) => [row.code.toLowerCase(), row]));
          for (const r of chunk) {
            const row = byCode.get(String(r.v.code).toLowerCase())!;
            audits.push({ action: 'billing.service_created', category: 'change', resourceType: 'billing_service', resourceId: row.id, newValue: row, metadata: { importId, row: r.line } });
            if (typeof r.v.price === 'number') {
              await insertPrice(tx2, this.audit, { organizationId: tenantId, userId: p.userId, itemKind: 'service', itemId: row.id, priceList: 'self_pay', priceMinor: r.v.price, currency: rules.currency, currencyDecimals: rules.currencyDecimals, from: now, note: null, metadata: { importId, row: r.line } });
              prices++;
            }
          }
        }
        await this.audit.recordMany(tx2, audits);
        return { services: rows.length, prices };
      },
    };
  }

  private async checkTariffs(tx: Tx, rows: Row[], rules: Rules, p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    const warnings: Issue[] = [];
    const codes = [...new Set(rows.map((r) => s(r.v.service_code)?.toLowerCase()).filter((c): c is string => Boolean(c)))];
    const services = codes.length ? await tx.select({ id: billingService.id, code: billingService.code, active: billingService.active }).from(billingService).where(inArray(sql`lower(${billingService.code})`, codes)) : [];
    const byCode = new Map(services.map((x) => [x.code.toLowerCase(), x]));
    const lists = new Set(['self_pay', ...(await tx.select({ k: payer.priceList }).from(payer)).map((x) => x.k)]);
    const plan: { line: number; serviceId: string; priceList: string; priceMinor: number }[] = [];
    const seen = new Map<string, number>();
    for (const r of rows) {
      const code = s(r.v.service_code)?.toLowerCase();
      if (!code) continue;
      const svc = byCode.get(code);
      const list = String(r.v.price_list ?? 'self_pay');
      const k = `${code}\u0000${list}`;
      const other = seen.get(k);
      if (other !== undefined) errors.push({ row: r.line, column: 'service_code', code: 'DUPLICATE_IN_FILE', params: { otherRow: other } });
      else seen.set(k, r.line);
      if (!svc) errors.push({ row: r.line, column: 'service_code', code: 'UNKNOWN_SERVICE' });
      else {
        if (!svc.active) warnings.push({ row: r.line, column: 'service_code', code: 'SERVICE_INACTIVE' });
        if (!lists.has(list)) warnings.push({ row: r.line, column: 'price_list', code: 'PRICE_LIST_UNUSED' });
        if (typeof r.v.price === 'number') plan.push({ line: r.line, serviceId: svc.id, priceList: list, priceMinor: r.v.price });
      }
    }
    return {
      errors,
      warnings,
      apply: async (tx2, importId) => {
        const tenantId = this.ctx.require().tenantId;
        const now = await this.now(tx2);
        for (const x of plan) await insertPrice(tx2, this.audit, { organizationId: tenantId, userId: p.userId, itemKind: 'service', itemId: x.serviceId, priceList: x.priceList, priceMinor: x.priceMinor, currency: rules.currency, currencyDecimals: rules.currencyDecimals, from: now, note: null, metadata: { importId, row: x.line } });
        return { prices: plan.length };
      },
    };
  }

  private async checkDrugs(tx: Tx, rows: Row[], present: string[], rules: Rules, p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    // A drug's price and tax decide what invoices charge: configuration, as on the price list screen.
    if (!p.permissions.has('config.manage')) {
      for (const col of ['price', 'tax_key']) if (present.includes(col) && rows.some((r) => r.v[col] !== null && r.v[col] !== undefined)) errors.push({ row: null, column: col, code: 'CONFIG_PERMISSION' });
    }
    const identity = (v: Record<string, unknown>) => [s(v.name), s(v.strength), s(v.form)].map((x) => (x ?? '').toLowerCase()).join('\u001f');
    const existing = await tx.select({ k: sql<string>`lower(${medication.name}) || chr(31) || lower(coalesce(${medication.strength}, '')) || chr(31) || lower(coalesce(${medication.form}, ''))` }).from(medication);
    this.uniqueKeys(rows, (r) => (r.v.name ? identity(r.v) : null), 'name', new Set(existing.map((e) => e.k)), errors);
    this.taxCheck(rows, rules, errors);
    return {
      errors,
      warnings: [],
      apply: async (tx2, importId) => {
        const tenantId = this.ctx.require().tenantId;
        const now = await this.now(tx2);
        const audits: AuditInput[] = [];
        let prices = 0;
        for (let start = 0; start < rows.length; start += 500) {
          const chunk = rows.slice(start, start + 500);
          const inserted = await tx2
            .insert(medication)
            .values(chunk.map((r) => ({ organizationId: tenantId, name: String(r.v.name), genericName: s(r.v.generic_name), form: s(r.v.form), strength: s(r.v.strength), dispenseUnit: s(r.v.dispense_unit), defaultRoute: s(r.v.default_route), externalCode: s(r.v.external_code), externalSystem: s(r.v.external_system), itemType: (s(r.v.item_type) ?? 'drug') as 'drug' | 'consumable', minStock: typeof r.v.min_stock === 'number' ? String(r.v.min_stock) : null, taxKey: s(r.v.tax_key), active: true, createdBy: p.userId, updatedBy: p.userId })))
            .returning();
          const byIdentity = new Map(inserted.map((row) => [identity({ name: row.name, strength: row.strength, form: row.form }), row]));
          for (const r of chunk) {
            const row = byIdentity.get(identity(r.v))!;
            audits.push({ action: 'medication.created', category: 'change', resourceType: 'medication', resourceId: row.id, newValue: row, metadata: { importId, row: r.line } });
            if (typeof r.v.price === 'number') {
              await insertPrice(tx2, this.audit, { organizationId: tenantId, userId: p.userId, itemKind: 'medication', itemId: row.id, priceList: 'self_pay', priceMinor: r.v.price, currency: rules.currency, currencyDecimals: rules.currencyDecimals, from: now, note: null, metadata: { importId, row: r.line } });
              prices++;
            }
          }
        }
        await this.audit.recordMany(tx2, audits);
        return { drugs: rows.length, prices };
      },
    };
  }

  private async checkPayers(tx: Tx, rows: Row[], p: Principal): Promise<Check> {
    const errors: Issue[] = [];
    const codes = rows.map((r) => s(r.v.code)?.toLowerCase()).filter((c): c is string => Boolean(c));
    const existing = codes.length ? await tx.select({ code: sql<string>`lower(${payer.code})` }).from(payer).where(inArray(sql`lower(${payer.code})`, codes)) : [];
    this.uniqueKeys(rows, (r) => s(r.v.code)?.toLowerCase() ?? null, 'code', new Set(existing.map((e) => e.code)), errors);
    return {
      errors,
      warnings: [],
      apply: async (tx2, importId) => {
        const tenantId = this.ctx.require().tenantId;
        const inserted = [];
        for (let start = 0; start < rows.length; start += 500) {
          inserted.push(...(await tx2
          .insert(payer)
          .values(rows.slice(start, start + 500).map((r) => ({ organizationId: tenantId, code: String(r.v.code), name: String(r.v.name), kind: r.v.kind as (typeof payer.$inferInsert)['kind'], priceList: String(r.v.price_list ?? 'self_pay'), contactName: s(r.v.contact_name), phone: s(r.v.phone), email: s(r.v.email), address: s(r.v.address), note: s(r.v.note), active: true, createdBy: p.userId, updatedBy: p.userId })))
          .returning()));
        }
        const line = new Map(rows.map((r) => [String(r.v.code).toLowerCase(), r.line]));
        await this.audit.recordMany(tx2, inserted.map((row) => ({ action: 'billing.payer_created', category: 'change', resourceType: 'payer', resourceId: row.id, newValue: row, metadata: { importId, row: line.get(row.code.toLowerCase()) } })));
        return { payers: inserted.length };
      },
    };
  }
}
