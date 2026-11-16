import { ConflictException, Controller, Get, HttpCode, Inject, Injectable, Logger, NotFoundException, Post, Query, Res, ServiceUnavailableException } from '@nestjs/common';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import type { FastifyReply } from 'fastify';
import { desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { dataExportEnabled } from '../config/env.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { ZipStream, type ZipFileInfo } from '../common/zip-stream.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { appUser, auditEvent, organization } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';

/**
 * Full data export (FR-PLT-015, BR-026): the clinic takes ALL its data away at any time, in
 * documented open formats — one CSV (or JSON Lines) file per table, a schema.json describing
 * every table and column with its keys, a README, a manifest and SHA-256 sums. Read in one
 * REPEATABLE READ snapshot (every table as of the same instant), streamed as a ZIP (nothing
 * held in memory), through row-level security AND an explicit tenant filter. Credentials are
 * left out: password hashes, MFA secrets and recovery codes, session and reset tokens, and the
 * outgoing e-mail queue (it carries sign-in links). Each export is audited before it starts.
 */

/** Tables never exported: they hold credentials, not clinic data. */
const EXCLUDED_TABLES: Record<string, string> = {
  auth_token: 'password-reset, MFA and e-mail verification tokens',
  mfa_recovery_code: 'MFA recovery codes (hashed)',
  user_session: 'sign-in sessions (token hashes)',
  email_outbox: 'the outgoing e-mail queue (messages carry sign-in and reset links)',
};
/** Columns never exported. */
const EXCLUDED_COLUMNS: Record<string, string[]> = {
  app_user: ['password_hash', 'mfa_secret_enc', 'mfa_pending_secret_enc'],
};
const DESCRIPTIONS: Record<string, string> = {
  organization: 'The clinic (one row)',
  site: 'Sites (branches) of the clinic',
  app_user: 'User accounts (no passwords or MFA secrets)',
  role: 'Roles',
  role_permission: 'Permissions of each role',
  user_role: 'Roles granted to users (optionally per site)',
  practitioner: 'Practitioner registry: profession and licence',
  config_setting: 'Configuration values with their effective dates (history)',
  audit_event: 'Audit trail of the clinic',
  patient: 'Patient register',
  patient_identifier: 'Patient identifiers (national id, passport…)',
  patient_history: 'Medical, surgical, family and social history',
  allergy: 'Allergies',
  patient_payer: 'Patients’ enrolments with payers',
  consent_form: 'Consent form texts, versioned',
  patient_consent: 'Patients’ consent decisions',
  encounter: 'Visits (encounters)',
  encounter_version: 'Signed versions of encounters',
  encounter_addendum: 'Addenda to signed encounters',
  encounter_diagnosis: 'Diagnoses of encounters',
  encounter_procedure: 'Procedures of encounters',
  vital_sign: 'Vital signs',
  prescription: 'Prescriptions',
  diagnostic_test: 'Catalog of laboratory and radiology tests (with LOINC codes)',
  diagnostic_test_analyte: 'Measures of each catalog test: unit and reference range',
  partner_lab: 'Outside laboratories an order can be sent to',
  diagnostic_order: 'Laboratory and radiology orders of visits, with their steps and who read the result',
  diagnostic_result: 'Result lines of orders: value, unit, reference range and flag',
  diagnostic_attachment: 'Outside PDF reports attached to orders (file content as hex text)',
  prescription_item: 'Prescription lines',
  queue_ticket: 'Queue tickets',
  appointment: 'Appointments',
  appointment_event: 'Appointment history',
  schedule_session: 'Practitioner schedule sessions',
  schedule_block: 'Schedule blocks',
  medication: 'Drug and supply catalog',
  code_system: 'Code sets the clinic imported itself',
  code: 'Codes of the code sets the clinic imported',
  system_code_favourite: "Users' favourite codes of the code sets bundled with UCMS",
  billing_service: 'Service catalog',
  tariff: 'Prices with their validity (minor units)',
  invoice: 'Invoices (amounts in minor units of their currency)',
  invoice_line: 'Invoice lines',
  payment: 'Payments, deposits and refunds',
  cashier_closing: 'Cashier closings',
  payer: 'Payers (insurers, TPAs, corporate clients)',
  payer_contract: 'Payer contracts',
  payer_claim: 'Claims to payers',
  goods_receipt: 'Stock receipts',
  goods_receipt_line: 'Stock receipt lines',
  stock_batch: 'Stock batches',
  stock_movement: 'Stock movements',
  stock_adjustment: 'Stock adjustments',
  stock_adjustment_line: 'Stock adjustment lines',
  dispense: 'Dispensings',
  dispense_line: 'Dispensing lines',
  data_import: 'Master data imports',
  legal_acceptance: 'Terms and data processing agreement acceptances',
};

interface ColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
}
interface TableInfo {
  name: string;
  tenantColumn: string;
  columns: ColumnInfo[];
  excludedColumns: string[];
  primaryKey: string[];
  /** `external`: the referenced table is shared reference data of UCMS, not in the export. */
  foreignKeys: { columns: string[]; references: { table: string; columns: string[]; external?: true } }[];
}

/** Shared reference data that clinic rows may point at (not clinic data, not exported). */
const SHARED_TABLES: Record<string, string> = {
  system_code: 'a code of the code sets bundled with UCMS (ICD-10 …); a diagnosis also carries the code, its set@version and its text',
};

const ident = (n: string) => {
  if (!/^[a-z_][a-z0-9_]*$/.test(n)) throw new Error(`unexpected identifier ${n}`);
  return `"${n}"`;
};
const FETCH = 2000;

/**
 * The tables to export: every table of the clinic's data — row-level security enabled AND
 * forced, with a tenant column — not a partition (a partitioned table is read whole), minus
 * the credential tables. A table without forced RLS is never read here.
 */
async function discover(tx: Tx): Promise<TableInfo[]> {
  const tables = await tx.execute<{ name: string; tenant_column: string }>(sql`
    select c.relname as name, case when c.relname = 'organization' then 'id' else 'organization_id' end as tenant_column
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
       and c.relrowsecurity and c.relforcerowsecurity
       and (c.relname = 'organization' or exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'organization_id' and not a.attisdropped))
     order by c.relname`);
  const cols = await tx.execute<{ table: string; name: string; type: string; nullable: boolean; pos: number }>(sql`
    select c.relname as table, a.attname as name, format_type(a.atttypid, a.atttypmod) as type, not a.attnotnull as nullable, a.attnum as pos
      from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
     order by c.relname, a.attnum`);
  const cons = await tx.execute<{ table: string; type: string; cols: string[]; ref_table: string | null; ref_cols: string[] | null }>(sql`
    select c.relname as table, k.contype as type,
           array(select a.attname from unnest(k.conkey) with ordinality u(n, i) join pg_attribute a on a.attrelid = k.conrelid and a.attnum = u.n order by u.i)::text[] as cols,
           r.relname as ref_table,
           case when k.contype = 'f' then array(select a.attname from unnest(k.confkey) with ordinality u(n, i) join pg_attribute a on a.attrelid = k.confrelid and a.attnum = u.n order by u.i)::text[] end as ref_cols
      from pg_constraint k join pg_class c on c.oid = k.conrelid join pg_namespace n on n.oid = c.relnamespace
      left join pg_class r on r.oid = k.confrelid
     where n.nspname = 'public' and k.contype in ('p', 'f') and k.conparentid = 0
     order by c.relname, k.conname`);
  return tables.rows
    .filter((t) => !(t.name in EXCLUDED_TABLES))
    .map((t) => {
      const excluded = EXCLUDED_COLUMNS[t.name] ?? [];
      const all = cols.rows.filter((c) => c.table === t.name);
      const own = cons.rows.filter((k) => k.table === t.name);
      return {
        name: t.name,
        tenantColumn: t.tenant_column,
        columns: all.filter((c) => !excluded.includes(c.name)).map((c) => ({ name: c.name, type: c.type, nullable: c.nullable })),
        excludedColumns: excluded.filter((x) => all.some((c) => c.name === x)),
        primaryKey: own.find((k) => k.type === 'p')?.cols ?? [],
        foreignKeys: own
          .filter((k) => k.type === 'f' && k.ref_table && !(k.ref_table in EXCLUDED_TABLES))
          .map((k) => ({ columns: k.cols, references: { table: k.ref_table!, columns: k.ref_cols ?? [], ...(k.ref_table! in SHARED_TABLES ? { external: true as const } : {}) } })),
      };
    });
}

/** The rows of one table, as CSV or JSON Lines text, read through a cursor in the snapshot. */
async function* tableText(tx: Tx, t: TableInfo, format: 'csv' | 'jsonl', counter: { rows: number }): AsyncGenerator<string> {
  const cols = t.columns.map((c) => ident(c.name));
  const order = t.primaryKey.length ? ` order by ${t.primaryKey.map((k) => `t.${ident(k)}`).join(', ')}` : '';
  // Defense in depth: row-level security already limits the rows to this clinic; say it again.
  const from = `from public.${ident(t.name)} t where t.${ident(t.tenantColumn)} = app.current_tenant_id()${order}`;
  const select =
    format === 'csv'
      ? `select ${t.columns.map((c) => `to_json(t.${ident(c.name)}) #>> '{}' as ${ident(c.name)}`).join(', ')} ${from}`
      : `select row_to_json(x)::text as j from (select ${cols.map((c) => `t.${c}`).join(', ')} ${from}) x`;
  const cursor = `export_${t.name}`;
  await tx.execute(sql.raw(`declare ${ident(cursor)} no scroll cursor for ${select}`));
  if (format === 'csv') yield `${t.columns.map((c) => c.name).join(',')}\r\n`;
  // A binary column (an outside PDF report, up to 5 MB, twice that as hex text) is read one row at a time: a batch of 2000
  // of them would not fit in memory.
  const batch = t.columns.some((c) => c.type === 'bytea') ? 1 : FETCH;
  for (;;) {
    const r = await tx.execute<Record<string, string | null>>(sql.raw(`fetch ${batch} from ${ident(cursor)}`));
    if (!r.rows.length) break;
    counter.rows += r.rows.length;
    yield format === 'csv'
      ? r.rows.map((row) => `${t.columns.map((c) => (row[c.name] === null ? '' : row[c.name] === '' ? '""' : rawCsv(row[c.name]!))).join(',')}\r\n`).join('')
      : r.rows.map((row) => `${row.j}\n`).join('');
  }
  await tx.execute(sql.raw(`close ${ident(cursor)}`));
}

/** An export is a faithful copy: no formula guard (csvCell's leading quote would alter values). */
function rawCsv(s: string): string {
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

function readme(meta: { clinic: string; exportedAt: string; format: 'csv' | 'jsonl'; tables: { name: string; rows: number }[] }): string {
  const fmt =
    meta.format === 'csv'
      ? [
          '- One CSV file per table in `tables/` (RFC 4180, UTF-8, comma-separated, CRLF line ends, a header row with the column names).',
          '- An **empty cell is NULL**; an empty text is written `""`. Values are exactly as stored: no spreadsheet formula guard is added.',
          '- Booleans are `true`/`false`. Dates are `YYYY-MM-DD`; timestamps are ISO 8601 in UTC (`2026-10-25T03:04:05.123+00:00`).',
          '- JSON columns (addresses, settings, audit values) and arrays are written as JSON text. Columns the database computes (search keys) are left out.',
          '- Binary columns (the PDF reports attached to orders) are written as hexadecimal text starting with `\\x`.',
        ]
      : [
          '- One JSON Lines file per table in `tables/` (UTF-8): one JSON object per line, keys = column names, NULL = `null`.',
          '- Dates are `YYYY-MM-DD`; timestamps are ISO 8601 in UTC; numeric values are JSON numbers written exactly as stored.',
        ];
  return [
    `# UCMS data export — ${meta.clinic}`,
    '',
    `Exported at ${meta.exportedAt} (UTC). Every table was read in one consistent snapshot of that instant.`,
    '',
    '## Files',
    '',
    ...fmt,
    '- `schema.json` describes every table: its columns with their PostgreSQL types and nullability, the primary key and the foreign keys (which table and columns each references).',
    '- `manifest.json` lists every file with its row count, size and SHA-256; `SHA256SUMS` holds the same sums for `sha256sum -c SHA256SUMS`.',
    '',
    '## Conventions',
    '',
    '- Ids are UUIDs. `organization_id` is the clinic; most tables reference rows of others by id (see `schema.json`).',
    '- Money is stored as an integer number of **minor units** (cents, sen…) with the currency and its number of decimals next to it (e.g. `total_minor` with `currency` and `currency_decimals`).',
    '- Clinical, financial and audit records are not deleted: corrections, voids, withdrawals and new versions are rows of their own, with who and when.',
    ...Object.entries(SHARED_TABLES).map(([t, what]) => `- A column referencing \`${t}\` (marked \`external\` in \`schema.json\`) points at ${what}. That table is the same for every clinic and is not part of this export.`),
    '',
    '## Not included',
    '',
    ...Object.entries(EXCLUDED_TABLES).map(([t, why]) => `- \`${t}\`: ${why}.`),
    ...Object.entries(EXCLUDED_COLUMNS).map(([t, c]) => `- \`${t}\`: the columns ${c.map((x) => `\`${x}\``).join(', ')} (credentials).`),
    '',
    '## Tables',
    '',
    '| Table | Rows | Content |',
    '|---|---:|---|',
    ...meta.tables.map((t) => `| \`${t.name}\` | ${t.rows} | ${DESCRIPTIONS[t.name] ?? ''} |`),
    '',
  ].join('\n');
}

@Injectable()
export class DataExportService {
  private readonly log = new Logger('data-export');
  /** Exports streaming now in this API instance (each holds a database connection). */
  private static active = 0;
  private static readonly MAX_ACTIVE = 2;
  /** A download that takes no data for this long is abandoned and its connection given back. */
  static STALL_MS = 60_000;

  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async overview() {
    return this.db.withTenant(async (tx) => {
      const tables = await discover(tx);
      const recent = await tx
        .select({ at: auditEvent.occurredAt, metadata: auditEvent.metadata, by: appUser.displayName })
        .from(auditEvent)
        .leftJoin(appUser, eq(appUser.id, auditEvent.actorUserId))
        .where(eq(auditEvent.action, 'data.exported'))
        .orderBy(desc(auditEvent.occurredAt))
        .limit(10);
      return {
        tables: tables.map((t) => ({ name: t.name, description: DESCRIPTIONS[t.name] ?? null, columns: t.columns.length })),
        excluded: Object.keys(EXCLUDED_TABLES),
        // Held by an export streaming now (on any API instance)?
        running: !(await tx.execute<{ free: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${`data_export:${this.ctx.require().tenantId}`})) as free`)).rows[0]?.free,
        recent: recent.map((r) => ({ at: r.at, by: r.by, format: (r.metadata as { format?: string }).format ?? null })),
      };
    });
  }

  /** The archive as a stream; the snapshot transaction lives as long as the download. */
  async archive(format: 'csv' | 'jsonl'): Promise<{ fileName: string; stream: PassThrough }> {
    const tenantId = this.ctx.require().tenantId;
    // Each export holds one database connection while it streams: a few at a time per instance.
    if (DataExportService.active >= DataExportService.MAX_ACTIVE) throw new ServiceUnavailableException({ code: 'EXPORT_BUSY', message: 'Other exports are running: try again in a few minutes' });
    DataExportService.active++;
    let released = false;
    const release = () => {
      if (!released) DataExportService.active--;
      released = true;
    };
    try {
      const [org] = await this.db.withTenant((tx) => tx.select({ name: organization.name, slug: organization.slug }).from(organization).limit(1));
      const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z').replace('T', '-');
      const stream = new PassThrough({ highWaterMark: 1024 * 1024 });
      const write = async (b: Buffer) => {
        if (stream.destroyed) throw new Error('download closed');
        if (!stream.write(b)) {
          // A client that stops reading gives the connection back after a while, not never.
          let timer: NodeJS.Timeout | undefined;
          const stalled = new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('download stalled')), DataExportService.STALL_MS);
          });
          try {
            await Promise.race([once(stream, 'drain'), once(stream, 'close'), stalled]);
          } finally {
            clearTimeout(timer);
          }
        }
        if (stream.destroyed) throw new Error('download closed');
      };
      let begun = false;
      let started!: () => void;
      let refused!: (e: unknown) => void;
      const ready = new Promise<void>((resolve, reject) => {
        started = resolve;
        refused = reject;
      });
      void this.db
        .withTenantSnapshot(async (tx) => {
          // One export of a clinic at a time, across every API instance.
          const lock = await tx.execute<{ locked: boolean }>(sql`select pg_try_advisory_xact_lock(hashtext(${`data_export:${tenantId}`})) as locked`);
          if (!lock.rows[0]?.locked) throw new ConflictException({ code: 'EXPORT_RUNNING', message: 'An export of this clinic is already running: wait for it to finish' });
          // Whatever happens on the Node side, PostgreSQL ends this transaction if it is left idle.
          await tx.execute(sql`select set_config('idle_in_transaction_session_timeout', ${String(DataExportService.STALL_MS * 2)}, true)`);
          // Audited before a byte leaves, in its own committed transaction: an export that fails
          // half-way is still on record.
          await this.db.withTenant((a) => this.audit.record(a, { action: 'data.exported', category: 'read', resourceType: 'organization', resourceId: tenantId, metadata: { format } }));
          begun = true;
          started();
          const zip = new ZipStream(write);
          const exportedAt = new Date((await tx.execute<{ now: string | Date }>(sql`select now() as now`)).rows[0]!.now).toISOString();
          const tables = await discover(tx);
          const files: (ZipFileInfo & { rows: number | null; table?: string })[] = [];
          const ext = format === 'csv' ? 'csv' : 'jsonl';
          for (const t of tables) {
            const counter = { rows: 0 };
            const info = await zip.file(`tables/${t.name}.${ext}`, tableText(tx, t, format, counter));
            files.push({ ...info, rows: counter.rows, table: t.name });
          }
          const rowsOf = new Map(files.map((f) => [f.table, f.rows ?? 0]));
          const schema = {
            format: format === 'csv' ? 'CSV (RFC 4180, UTF-8, header row; empty cell = NULL)' : 'JSON Lines (UTF-8)',
            exportedAt,
            tables: tables.map((t) => ({ name: t.name, file: `tables/${t.name}.${ext}`, description: DESCRIPTIONS[t.name] ?? null, rows: rowsOf.get(t.name) ?? 0, primaryKey: t.primaryKey, columns: t.columns, foreignKeys: t.foreignKeys, excludedColumns: t.excludedColumns })),
            excludedTables: Object.entries(EXCLUDED_TABLES).map(([name, reason]) => ({ name, reason })),
          };
          files.push({ ...(await zip.file('schema.json', [JSON.stringify(schema, null, 2)])), rows: null });
          files.push({ ...(await zip.file('README.md', [readme({ clinic: org?.name ?? '', exportedAt, format, tables: tables.map((t) => ({ name: t.name, rows: rowsOf.get(t.name) ?? 0 })) })])), rows: null });
          const manifest = { clinic: { name: org?.name ?? null, slug: org?.slug ?? null }, exportedAt, format, files: files.map(({ path, rows, bytes, sha256 }) => ({ path, rows, bytes, sha256 })) };
          await zip.file('manifest.json', [JSON.stringify(manifest, null, 2)]);
          await zip.file('SHA256SUMS', [files.map((f) => `${f.sha256}  ${f.path}\n`).join('')]);
          await zip.finish();
        })
        .then(() => stream.end())
        .catch((e: Error) => {
          if (!begun) return refused(e);
          this.log.error({ event: 'data_export.failed', tenantId }, e.message);
          stream.destroy(e);
        })
        .finally(release);
      await ready;
      return { fileName: `ucms-export-${org?.slug ?? 'clinic'}-${stamp}.zip`, stream };
    } catch (e) {
      release();
      throw e;
    }
  }
}

const Format = new ZodValidationPipe(z.object({ format: z.enum(['csv', 'jsonl']).default('csv') }));

/**
 * Switched off (DATA_EXPORT=off, the default): an onRequest hook (create-app.ts) answers 404
 * before sign-in and permission checks; this is the second lock, in the handlers themselves.
 */
function assertOffered(): void {
  if (!dataExportEnabled()) throw new NotFoundException({ code: 'FEATURE_OFF', message: 'Full data export is not offered on this server' });
}

@Controller('v1/data-export')
export class DataExportController {
  constructor(@Inject(DataExportService) private readonly svc: DataExportService) {}

  @Get()
  @RequirePermission('data.export')
  overview() {
    assertOffered();
    return this.svc.overview();
  }

  /** POST (with the CSRF header) although it changes nothing: it is audited and heavy. */
  @Post()
  @HttpCode(200)
  @RequirePermission('data.export')
  async archive(@Query(Format) q: { format: 'csv' | 'jsonl' }, @Res({ passthrough: true }) reply: FastifyReply) {
    assertOffered();
    const a = await this.svc.archive(q.format);
    void reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${a.fileName}"`).header('cache-control', 'no-store');
    return a.stream;
  }
}

