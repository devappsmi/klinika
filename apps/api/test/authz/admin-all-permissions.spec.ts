import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLE_TEMPLATES } from '../../src/authz/permissions.js';
import { getHarness, type Harness } from '../support/app.js';
import { appClient, migratorClient } from '../support/db.js';
import { ENDPOINTS } from '../tenant-isolation/registry.js';

/**
 * The Clinic Administrator can do everything every other role can do (PO decision, 15 Nov 2026).
 * Three things have to hold: the role template (new clinics), the backfill migration (clinics that
 * exist), and — what matters in the end — no route refuses the administrator for lack of a permission
 * and the work of each role really goes through.
 */
describe('the Clinic Administrator holds every permission', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const MIGRATION = join(import.meta.dirname, '../../db/migrations/0015_clinic_admin_all_permissions.sql');
  const template = (key: string) => new Set(ROLE_TEMPLATES.find((t) => t.key === key)!.permissions as string[]);

  it('the role template holds the whole catalog, so a permission added later reaches the administrator of new clinics', () => {
    const admin = template('clinic_admin');
    expect([...admin].sort()).toEqual([...PERMISSIONS].sort());
    for (const t of ROLE_TEMPLATES) for (const p of t.permissions) expect(admin.has(p), `${t.key}: ${p}`).toBe(true);
  });

  it('a clinic provisioned now: the administrator’s session holds every permission and MFA is still mandatory', async () => {
    const me = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' });
    expect(me.statusCode).toBe(200);
    expect((me.json() as { permissions: string[] }).permissions).toEqual([...PERMISSIONS].sort());
    const roles = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/roles' });
    const adminRole = (roles.json() as { key: string; mfaRequired: boolean }[]).find((r) => r.key === 'clinic_admin');
    expect(adminRole?.mfaRequired).toBe(true);
  });

  it('no route refuses the administrator for lack of a permission', async () => {
    const refused: string[] = [];
    for (const ep of ENDPOINTS.filter((e) => e.scope === 'tenant' && e.sweep !== false && e.request)) {
      const res = await h.as(h.tenantA.admin, ep.request!(h.tenantA, h.tenantB));
      if (res.statusCode === 403 && (res.json() as { code?: string }).code === 'FORBIDDEN') refused.push(`${ep.method} ${ep.url}`);
    }
    expect(refused).toEqual([]);
  });

  it('the administrator does the work of the other roles: registration, queue, doctor, pharmacy, cashier, reports', async () => {
    const as = (opts: Parameters<Harness['as']>[1]) => h.as(h.tenantA.admin, opts);

    // Registration / receptionist: register a patient, check them in.
    const reg = await as({ method: 'POST', url: '/v1/patients', payload: { givenName: 'Admin', familyName: `Did${h.tenantA.marker}`, sex: 'female', dateOfBirth: '1992-02-02', duplicatesReviewed: true } });
    expect(reg.statusCode, reg.body).toBe(201);
    const patientId = (reg.json() as { id: string }).id;
    const ticket = await as({ method: 'POST', url: '/v1/queue', payload: { patientId } });
    expect(ticket.statusCode, ticket.body).toBe(201);

    // Doctor: read clinical content, record an allergy, take over the visit.
    expect((await as({ method: 'GET', url: `/v1/encounters/${h.tenantA.clinical.encounterId}` })).statusCode).toBe(200);
    const allergy = await as({ method: 'POST', url: `/v1/patients/${patientId}/allergies`, payload: { category: 'medication', substance: 'Penicillin', reaction: 'Rash', severity: 'severe' } });
    expect(allergy.statusCode, allergy.body).toBe(201);
    const visit = await as({ method: 'POST', url: '/v1/encounters', payload: { patientId, queueTicketId: (ticket.json() as { id: string }).id } });
    expect(visit.statusCode, visit.body).toBe(201);

    // Pharmacy and cashier: their worklists and records.
    expect((await as({ method: 'GET', url: '/v1/pharmacy/worklist' })).statusCode).toBe(200);
    expect((await as({ method: 'GET', url: `/v1/invoices/${h.tenantA.billing.invoiceId}` })).statusCode).toBe(200);

    // Emergency access, which only clinicians had.
    expect((await as({ method: 'POST', url: '/v1/break-glass', payload: { reason: 'Administrator covers an unattended emergency', minutes: 5 } })).statusCode).toBe(201);

    // The dashboard shows every role's section at once.
    const dash = (await as({ method: 'GET', url: '/v1/dashboard' })).json() as Record<string, unknown>;
    for (const section of ['front', 'clinical', 'pharmacy', 'cashier', 'finance']) expect(dash[section], section).toBeDefined();
  });

  it('the backfill migration restores the permissions of a clinic that existed before it (and removes nothing)', async () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const named = [...sql.matchAll(/\('([a-z_.]+)'\)/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(0);
    for (const p of named) expect(PERMISSIONS as readonly string[], p).toContain(p);

    // A clinic from before: the administrator without the clinical, pharmacy, cashier and report permissions.
    const gone = ['clinical.read', 'clinical.write', 'clinical.finalize', 'prescriptions.read', 'pharmacy.read', 'pharmacy.dispense', 'billing.payment.record', 'billing.closing', 'reports.aggregate', 'reports.own_activity', 'vitals.write'];
    const app = appClient();
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
      await app.query(`DELETE FROM role_permission WHERE permission = ANY($1) AND role_id = (SELECT id FROM role WHERE key = 'clinic_admin')`, [gone]);
      await app.query('COMMIT');
    } finally {
      await app.end();
    }
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/encounters/${h.tenantA.clinical.encounterId}` })).statusCode).toBe(403); // the old state
    const before = ((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).json() as { permissions: string[] }).permissions;
    expect(before).not.toContain('clinical.read');

    const mig = migratorClient();
    await mig.connect();
    try {
      await mig.query('BEGIN');
      await mig.query(sql);
      await mig.query('COMMIT');
      // Row-level security is forced again on both tables once the file has run.
      const forced = await mig.query<{ relname: string; relforcerowsecurity: boolean }>(`SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('role', 'role_permission') AND relkind = 'r'`);
      for (const r of forced.rows) expect(r.relforcerowsecurity, r.relname).toBe(true);
    } finally {
      await mig.end();
    }
    const after = ((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).json() as { permissions: string[] }).permissions;
    expect(after).toEqual([...PERMISSIONS].sort()); // everything back, nothing else added
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/encounters/${h.tenantA.clinical.encounterId}` })).statusCode).toBe(200);

    // Another clinic's administrator was not needed: the file also reaches every tenant, and a second run changes nothing.
    const again = migratorClient();
    await again.connect();
    try {
      await again.query('BEGIN');
      await again.query(sql);
      await again.query('COMMIT');
    } finally {
      await again.end();
    }
    expect(((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/auth/me' })).json() as { permissions: string[] }).permissions).toEqual([...PERMISSIONS].sort());
  });
});
