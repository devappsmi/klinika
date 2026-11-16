import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import type { AuditService } from '../audit/audit.service.js';
import { pgCode } from '../db/pg-errors.js';
import { appUser, encounter, rolePermission, site, userRole } from '../db/schema.js';
import type { Tx } from '../db/tenant-db.js';
import type { Principal } from '../tenant/tenant-context.js';

/** The constraint a PostgreSQL error names, whether pg threw it or drizzle wrapped it. */
export function pgConstraint(e: unknown): string | undefined {
  const err = e as { constraint?: unknown; cause?: { constraint?: unknown } } | null;
  const c = err?.constraint ?? err?.cause?.constraint;
  return typeof c === 'string' ? c : undefined;
}

function pgMessage(e: unknown): string {
  const err = e as { message?: unknown; cause?: { message?: unknown } } | null;
  const m = err?.cause?.message ?? err?.message;
  return typeof m === 'string' ? m : '';
}

/**
 * Turns database guards into API answers:
 *  - lock triggers (SQLSTATE UC001, message "CODE: text") → 409 with that code;
 *  - unique constraints the caller names → 409 with the mapped code.
 * Anything else is rethrown untouched.
 */
export function rethrowDbGuard(e: unknown, uniques: Record<string, { code: string; message: string }> = {}): never {
  if (pgCode(e) === 'UC001') {
    const msg = pgMessage(e);
    const [codePart, ...rest] = msg.split(':');
    const code = /^[A-Z_]+$/.test(codePart?.trim() ?? '') ? codePart!.trim() : 'RECORD_LOCKED';
    throw new ConflictException({ code, message: rest.join(':').trim() || msg });
  }
  // A named unique index or exclusion constraint (overlapping intervals) the caller explains.
  if (['23505', '23P01'].includes(pgCode(e) ?? '')) {
    const hit = uniques[pgConstraint(e) ?? ''];
    if (hit) throw new ConflictException(hit);
  }
  // Two transactions waited on each other (or a serialization conflict): nothing was written.
  if (['40P01', '40001'].includes(pgCode(e) ?? '')) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: 'Another change happened at the same moment; try again' });
  if (pgCode(e) === '23P01') throw new ConflictException({ code: 'OVERLAP', message: 'This overlaps another record in time' });
  // A foreign key that points nowhere in this tenant (an id from elsewhere, or a typo).
  if (pgCode(e) === '23503') throw new BadRequestException({ code: 'REFERENCE_INVALID', message: 'A referenced record does not exist' });
  // A value the database cannot store (an impossible date, a range beyond a CHECK): the
  // request is wrong, not the server.
  if (['22007', '22008', '23514', '22021'].includes(pgCode(e) ?? '')) throw new BadRequestException({ code: 'INPUT_INVALID', message: 'A value is out of range' });
  throw e;
}

/**
 * Every change to an open encounter's content — its note, diagnoses, procedures, vital signs,
 * prescriptions, the allergy acknowledgement — moves the encounter's row version, so signing
 * with an old version means "you have not seen what you are signing" (EX-014). The caller
 * holds the encounter row lock already.
 */
export async function bumpEncounter(tx: Tx, encounterId: string, userId: string): Promise<number> {
  const [r] = await tx.update(encounter).set({ rowVersion: sql`${encounter.rowVersion} + 1`, updatedBy: userId }).where(eq(encounter.id, encounterId)).returning({ rowVersion: encounter.rowVersion });
  return r!.rowVersion;
}

/** An active user whose role lets them sign an encounter — who a patient can be booked to see. */
export async function canSignEncounters(tx: Tx, userId: string): Promise<boolean> {
  return userHolds(tx, userId, 'clinical.finalize');
}

/** An active user of this tenant whose roles grant `permission`. */
export async function userHolds(tx: Tx, userId: string, permission: string): Promise<boolean> {
  const [u] = await tx
    .select({ status: appUser.status, holds: sql<boolean>`exists (select 1 from ${userRole} ur join ${rolePermission} rp on rp.role_id = ur.role_id where ur.user_id = ${userId} and rp.permission = ${permission})` })
    .from(appUser)
    .where(eq(appUser.id, userId))
    .limit(1);
  return !!u && u.status === 'active' && u.holds;
}

/**
 * Site the record belongs to (BR-002). Free Core is single-site, so the default site is the
 * answer almost always; a requested site must exist, be active, and be one the user may use.
 */
export async function resolveSite(tx: Tx, p: Principal, requested?: string | null): Promise<string> {
  const rows = await tx.select({ id: site.id, isDefault: site.isDefault, status: site.status }).from(site).where(eq(site.status, 'active'));
  const allowed = rows.filter((s) => p.siteIds === null || p.siteIds.includes(s.id));
  if (requested) {
    if (!rows.some((s) => s.id === requested)) throw new NotFoundException({ code: 'SITE_NOT_FOUND', message: 'Site not found' });
    if (!allowed.some((s) => s.id === requested)) throw new ForbiddenException({ code: 'SITE_FORBIDDEN', message: 'You do not work at this site' });
    return requested;
  }
  const pick = allowed.find((s) => s.isDefault) ?? allowed[0];
  if (!pick) throw new ForbiddenException({ code: 'SITE_FORBIDDEN', message: 'You are not assigned to an active site' });
  return pick.id;
}

/** Next value of a per-tenant counter; row-locked, so concurrent callers never share a number. */
export async function nextCounter(tx: Tx, organizationId: string, scope: string, period = ''): Promise<number> {
  const r = await tx.execute<{ value: string }>(sql`
    insert into org_counter (organization_id, scope, period, value) values (${organizationId}, ${scope}, ${period}, 1)
    on conflict (organization_id, scope, period) do update set value = org_counter.value + 1
    returning value`);
  return Number(r.rows[0]!.value);
}

/**
 * A site's time zone: its own when the site sets one, otherwise the clinic's configured zone
 * (`localization.timezone`, which may itself be overridden per site) — one rule for queue,
 * appointments and encounters' service dates.
 */
export async function siteTimeZone(tx: Tx, siteId: string, configured: string): Promise<string> {
  const [s] = await tx.select({ tz: site.timezone }).from(site).where(eq(site.id, siteId)).limit(1);
  return s?.tz ?? configured;
}

/** The service date (YYYY-MM-DD) "today" in a time zone. */
export function todayIn(timeZone: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (t: string) => parts.find((x) => x.type === t)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Read-access log (FR-ADM-005, G-6): who opened which clinical record, when. Written inside
 * the same transaction as the read, so a read that happened is a read that was logged.
 * Metadata never carries clinical content or search values — only what kind of read it was.
 */
export function logRead(audit: AuditService, tx: Tx, action: string, resourceType: string, resourceId: string | undefined, metadata: Record<string, unknown> = {}) {
  return audit.record(tx, { action, category: 'read', resourceType, resourceId, metadata });
}

/** Optimistic locking (EX-014): the caller must send the version it read. */
export function staleIf(cond: boolean): void {
  if (cond) throw new ConflictException({ code: 'STALE_RECORD', message: 'Someone else changed this record. Reload it and apply your change again.' });
}

export const notFound = (what: string) => new NotFoundException({ code: `${what.toUpperCase()}_NOT_FOUND`, message: `${what} not found` });

export function hasAny(p: Principal, ...perms: string[]): boolean {
  return perms.some((x) => p.permissions.has(x));
}

/** Plain "Given Family", or a placeholder for a patient whose identity is not known yet. */
export function displayName(row: { givenName: string | null; familyName: string | null; mrn: string }): string {
  const n = [row.givenName, row.familyName].filter(Boolean).join(' ').trim();
  return n || `Unidentified (${row.mrn})`;
}


/** The sites the caller may see records of (all of the clinic's for an account without a site restriction). */
export async function visibleSiteIds(tx: Tx, p: Principal): Promise<string[]> {
  const sites = (await tx.select({ id: site.id }).from(site)).map((x) => x.id);
  return p.siteIds === null ? sites : sites.filter((id) => p.siteIds!.includes(id));
}
