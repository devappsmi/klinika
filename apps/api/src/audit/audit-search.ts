import { and, desc, eq, gte, lt, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { appUser, auditEvent } from '../db/schema.js';
import type { Tx } from '../db/tenant-db.js';

export const AUDIT_CATEGORIES = ['auth', 'authz', 'change', 'read', 'break_glass', 'platform', 'legal'] as const;
export const AUDIT_DEFAULT_DAYS = 30;
export const AUDIT_MAX_RANGE_DAYS = 366;
export const AUDIT_EXPORT_MAX_ROWS = 10_000;

export const AuditSearchSchema = z
  .object({
    actorUserId: z.string().uuid().optional(),
    actorEmail: z.string().trim().toLowerCase().email().optional(),
    category: z.enum(AUDIT_CATEGORIES).optional(),
    /** Exact action, or a prefix ending in "*" (e.g. "auth.*"). */
    action: z.string().max(100).regex(/^[a-z0-9_.]+\*?$/).optional(),
    resourceType: z.string().max(100).optional(),
    resourceId: z.string().max(200).optional(),
    outcome: z.enum(['success', 'denied', 'failure']).optional(),
    from: z.coerce.date().optional(),
    to: z.coerce.date().optional(),
    limit: z.coerce.number().int().min(1).max(500).default(100),
    /** Opaque keyset cursor from the previous page's `x-next-cursor` header. */
    before: z.string().max(200).optional(),
  })
  .transform((f) => {
    // ALWAYS a bounded time range: the planner prunes monthly partitions on it (hpf AC-5).
    const to = f.to ?? new Date();
    const from = f.from ?? new Date(to.getTime() - AUDIT_DEFAULT_DAYS * 86_400_000);
    return { ...f, from, to };
  })
  .refine((f) => f.from < f.to, { message: 'from must be before to', path: ['from'] })
  .refine((f) => f.to.getTime() - f.from.getTime() <= AUDIT_MAX_RANGE_DAYS * 86_400_000, { message: `range is limited to ${AUDIT_MAX_RANGE_DAYS} days`, path: ['from'] });

export type AuditSearch = z.infer<typeof AuditSearchSchema>;

export function encodeCursor(at: string, id: string): string {
  return Buffer.from(`${at}|${id}`, 'utf8').toString('base64url');
}

function decodeCursor(c: string): { at: string; id: string } | undefined {
  const [at, id] = Buffer.from(c, 'base64url').toString('utf8').split('|');
  if (!at || !id || !/^[0-9a-f-]{36}$/.test(id) || Number.isNaN(Date.parse(at))) return undefined;
  return { at, id };
}

export const AUDIT_SEARCH_COLUMNS = {
  id: auditEvent.id,
  occurredAt: auditEvent.occurredAt,
  /** Full-precision timestamp as text for the keyset cursor (JS Dates drop microseconds). */
  cursorAt: sql<string>`${auditEvent.occurredAt}::text`.as('cursor_at'),
  actorUserId: auditEvent.actorUserId,
  actorType: auditEvent.actorType,
  actorEmail: appUser.email,
  actorName: appUser.displayName,
  action: auditEvent.action,
  category: auditEvent.category,
  resourceType: auditEvent.resourceType,
  resourceId: auditEvent.resourceId,
  outcome: auditEvent.outcome,
  oldValue: auditEvent.oldValue,
  newValue: auditEvent.newValue,
  metadata: auditEvent.metadata,
  requestId: auditEvent.requestId,
  ip: auditEvent.ip,
  breakGlassId: auditEvent.breakGlassId,
};

/**
 * The search query, built on a drizzle select source: the request's transaction, or a
 * connection-less QueryBuilder (the partition test EXPLAINs exactly this SQL). Filters AND.
 */
export function buildAuditSearch(source: Pick<Tx, 'select'>, f: AuditSearch, limit: number) {
  const conds: SQL[] = [gte(auditEvent.occurredAt, f.from), lt(auditEvent.occurredAt, f.to)];
  if (f.actorUserId) conds.push(eq(auditEvent.actorUserId, f.actorUserId));
  if (f.actorEmail) conds.push(sql`${auditEvent.actorUserId} IN (SELECT ${appUser.id} FROM ${appUser} WHERE ${appUser.email} = ${f.actorEmail})`);
  if (f.category) conds.push(eq(auditEvent.category, f.category));
  if (f.action) conds.push(f.action.endsWith('*') ? sql`${auditEvent.action} LIKE ${f.action.slice(0, -1).replace(/[%_]/g, '\\$&') + '%'}` : eq(auditEvent.action, f.action));
  if (f.resourceType) conds.push(eq(auditEvent.resourceType, f.resourceType));
  if (f.resourceId) conds.push(eq(auditEvent.resourceId, f.resourceId));
  if (f.outcome) conds.push(eq(auditEvent.outcome, f.outcome));
  const cur = f.before ? decodeCursor(f.before) : undefined;
  if (cur) conds.push(sql`(${auditEvent.occurredAt}, ${auditEvent.id}) < (${cur.at}::timestamptz, ${cur.id}::uuid)`);
  return source
    .select(AUDIT_SEARCH_COLUMNS)
    .from(auditEvent)
    .leftJoin(appUser, eq(appUser.id, auditEvent.actorUserId))
    .where(and(...conds))
    .orderBy(desc(auditEvent.occurredAt), desc(auditEvent.id))
    .limit(limit);
}

export type AuditRow = {
  id: string;
  occurredAt: Date;
  cursorAt: string;
  actorUserId: string | null;
  actorType: string;
  actorEmail: string | null;
  actorName: string | null;
  action: string;
  category: string;
  resourceType: string | null;
  resourceId: string | null;
  outcome: string;
  oldValue: unknown;
  newValue: unknown;
  metadata: Record<string, unknown>;
  requestId: string | null;
  ip: string | null;
  breakGlassId: string | null;
};

/**
 * Clinical content in the audit trail (RBAC §3.1). The trail records note text, allergies,
 * vital signs and prescriptions as old/new values; a reader without clinical.read (the Clinic
 * Manager; the Clinic Administrator holds it since 15 Nov 2026) sees that the change happened,
 * by whom, to which record and which fields — never the clinical values themselves. A reader who
 * does hold clinical.read gets the values, and that read is itself recorded (AuditService.search).
 */
const CLINICAL_ACTION = /^(encounter|diagnosis|procedure|vitals|allergy|history|prescription|order)\./;
const SAFE_METADATA = new Set(['patientId', 'encounterId', 'queueTicketId', 'panelId', 'version', 'results', 'mine', 'status', 'kind', 'licenceWarning', 'allergyOverride', 'allergyMatches', 'matches']);

const fieldsOf = (v: unknown) => (v && typeof v === 'object' ? (Array.isArray(v) ? { redacted: true, entries: v.length } : { redacted: true, fields: Object.keys(v) }) : v === null || v === undefined ? v : { redacted: true });

/** How many of these rows carry clinical values (the ones redactClinical would blank for a reader without clinical.read). */
export const clinicalRowCount = (rows: { action: string }[]) => rows.filter((r) => CLINICAL_ACTION.test(r.action)).length;

export function redactClinical<T extends Pick<AuditRow, 'action' | 'oldValue' | 'newValue' | 'metadata'>>(rows: T[], canReadClinical: boolean): T[] {
  if (canReadClinical) return rows;
  return rows.map((r) =>
    CLINICAL_ACTION.test(r.action)
      ? { ...r, oldValue: fieldsOf(r.oldValue), newValue: fieldsOf(r.newValue), metadata: Object.fromEntries(Object.entries(r.metadata ?? {}).filter(([k]) => SAFE_METADATA.has(k))) }
      : r,
  );
}

export const AUDIT_CSV_COLUMNS = ['occurredAt', 'category', 'action', 'outcome', 'actorType', 'actorEmail', 'actorName', 'resourceType', 'resourceId', 'oldValue', 'newValue', 'metadata', 'ip', 'requestId', 'breakGlassId'] as const;

