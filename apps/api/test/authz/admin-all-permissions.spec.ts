import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PERMISSIONS, ROLE_TEMPLATES } from '../../src/authz/permissions.js';
import { getHarness, type Harness, type Tenant } from '../support/app.js';
import { appClient, migratorClient } from '../support/db.js';
import { LEGACY_ADMIN_PERMISSIONS as LEGACY_ADMIN } from '../support/legacy-admin.js';
import { ENDPOINTS } from '../tenant-isolation/registry.js';

/**
 * The Clinic Administrator can do everything every other role can do (PO decision, 15 Nov 2026).
 * Three things have to hold: the role template (new clinics), the backfill migrations (clinics that
 * exist), and — what matters in the end — no route refuses the administrator for lack of a permission
 * and the work of each role really goes through.
 */
const MIGRATIONS = join(import.meta.dirname, '../../db/migrations');
const MIGRATION = join(MIGRATIONS, '0015_clinic_admin_all_permissions.sql');

describe('the Clinic Administrator holds every permission', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await getHarness();
  });
  afterAll(async () => h.close());

  const template = (key: string) => new Set(ROLE_TEMPLATES.find((t) => t.key === key)!.permissions as string[]);
  const permissionsOf = async (t: Tenant) => ((await h.as(t.admin, { method: 'GET', url: '/v1/auth/me' })).json() as { permissions: string[] }).permissions;

  it('the role template holds the whole catalog, so a permission added later reaches the administrator of new clinics', () => {
    const admin = template('clinic_admin');
    expect([...admin].sort()).toEqual([...PERMISSIONS].sort());
    for (const t of ROLE_TEMPLATES) for (const p of t.permissions) expect(admin.has(p), `${t.key}: ${p}`).toBe(true);
  });

  it('every permission of the catalog is granted to existing clinics by a migration (a new permission without one fails here)', () => {
    // The clinics that exist do not get the template again: each permission needs a migration that grants it to their clinic_admin
    // role, as 0015 did for the whole catalog. This is the check CLAUDE.md rule 12 points at.
    const granted = new Set<string>();
    for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql'))) {
      const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
      if (!sql.includes("'clinic_admin'")) continue;
      for (const m of sql.matchAll(/'([a-z_]+\.[a-z_.]+)'/g)) granted.add(m[1]!);
    }
    const missing = PERMISSIONS.filter((p) => !granted.has(p));
    expect(missing, `no migration grants these to the clinic_admin role of existing clinics: ${missing.join(', ')}`).toEqual([]);
  });

  it('the migration names only catalog permissions and carries the description of the template', () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const named = [...sql.matchAll(/^\s*\('([a-z_.]+)'\),?$/gm)].map((m) => m[1]!);
    expect(named.length).toBe(PERMISSIONS.length);
    for (const p of named) expect(PERMISSIONS as readonly string[], p).toContain(p);
    const description = ROLE_TEMPLATES.find((t) => t.key === 'clinic_admin')!.description;
    expect(sql).toContain(`SET description = '${description.replace(/'/g, "''")}'`);
  });

  it('a clinic provisioned now: the administrator’s session holds every permission and MFA is still mandatory', async () => {
    expect(await permissionsOf(h.tenantA)).toEqual([...PERMISSIONS].sort());
    const roles = await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/roles' });
    const adminRole = (roles.json() as { key: string; mfaRequired: boolean }[]).find((r) => r.key === 'clinic_admin');
    expect(adminRole?.mfaRequired).toBe(true);
  });

  it('no route refuses the administrator: not for a permission, not for a gate, and no route is missing', async () => {
    const GATES = new Set(['FORBIDDEN', 'PASSWORD_CHANGE_REQUIRED', 'MFA_ENROLLMENT_REQUIRED', 'LEGAL_ACCEPTANCE_REQUIRED', 'CSRF_HEADER_MISSING']);
    const sweep = ENDPOINTS.filter((e) => e.scope === 'tenant' && e.sweep !== false && e.request);
    expect(sweep.length).toBeGreaterThan(150); // the registry is the list of routes: a shrinking sweep would prove less
    const refused: string[] = [];
    for (const ep of sweep) {
      const res = await h.as(h.tenantA.admin, ep.request!(h.tenantA, h.tenantB));
      let body: { code?: string; message?: string } = {};
      try {
        body = res.body ? JSON.parse(res.body) : {}; // some routes answer 204 or a CSV
      } catch {
        /* not JSON: nothing to read a code from */
      }
      if (res.statusCode === 403 && GATES.has(body.code ?? '')) refused.push(`${ep.method} ${ep.url}: ${body.code}`);
      if (res.statusCode === 404 && /^Route /.test(body.message ?? '')) refused.push(`${ep.method} ${ep.url}: no such route (builder URL wrong)`);
    }
    expect(refused).toEqual([]);
  });

  it('the administrator does the work of the other roles, writes included', async () => {
    const t = h.tenantA;
    const as = (opts: Parameters<Harness['as']>[1]) => h.as(t.admin, opts);

    // Registration / receptionist: register a patient, check them in.
    const reg = await as({ method: 'POST', url: '/v1/patients', payload: { givenName: 'Admin', familyName: `Did${t.marker}`, sex: 'female', dateOfBirth: '1992-02-02', duplicatesReviewed: true } });
    expect(reg.statusCode, reg.body).toBe(201);
    const patientId = (reg.json() as { id: string }).id;
    const ticket = await as({ method: 'POST', url: '/v1/queue', payload: { patientId } });
    expect(ticket.statusCode, ticket.body).toBe(201);

    // Doctor: take over the visit, write it, sign it. (Licence enforcement is off by default.)
    const visit = await as({ method: 'POST', url: '/v1/encounters', payload: { patientId, queueTicketId: (ticket.json() as { id: string }).id } });
    expect(visit.statusCode, visit.body).toBe(201);
    const e = (visit.json() as { id: string; rowVersion: number });
    const note = await as({ method: 'PATCH', url: `/v1/encounters/${e.id}`, payload: { chiefComplaint: 'Headache', note: { objective: 'Alert, afebrile', plan: 'Rest, fluids' }, rowVersion: e.rowVersion } });
    expect(note.statusCode, note.body).toBe(200);
    const dx = await as({ method: 'POST', url: `/v1/encounters/${e.id}/diagnoses`, payload: { display: 'Tension headache' } });
    expect(dx.statusCode, dx.body).toBe(201);
    const signed = await as({ method: 'POST', url: `/v1/encounters/${e.id}/finalize`, payload: { rowVersion: (dx.json() as { rowVersion: number }).rowVersion } });
    expect(signed.statusCode, signed.body).toBe(200);
    expect(await as({ method: 'GET', url: `/v1/encounters/${e.id}` }).then((r) => (r.json() as { encounter: { status: string } }).encounter.status)).toBe('finalized');

    // Pharmacy: dispense from the seeded prescription (one unit).
    const dispense = await as({ method: 'POST', url: `/v1/pharmacy/prescriptions/${t.pharmacy.prescriptionId}/dispense`, payload: { requestId: randomUUID(), allergiesReviewed: true, lines: [{ prescriptionItemId: t.pharmacy.prescriptionItemId, batchId: t.pharmacy.batchId, quantity: 1 }] } });
    expect(dispense.statusCode, dispense.body).toBe(201);

    // Cashier: take a payment, then refund it — the administrator authorizes and, naming no cashier, pays it out of its own drawer.
    const pay = await as({ method: 'POST', url: `/v1/invoices/${t.billing.invoiceId}/payments`, payload: { amountMinor: 1, method: 'cash', idempotencyKey: `adm-${randomUUID()}` } });
    expect(pay.statusCode, pay.body).toBe(201);
    const refund = await as({ method: 'POST', url: `/v1/payments/${(pay.json() as { id: string }).id}/refund`, payload: { amountMinor: 1, reason: 'Administrator test', idempotencyKey: `adm-${randomUUID()}` } });
    expect(refund.statusCode, refund.body).toBe(201);

    // Reports of every kind, and the dashboard with every section.
    expect((await as({ method: 'GET', url: '/v1/reports/revenue' })).statusCode).toBe(200);
    expect((await as({ method: 'GET', url: '/v1/reports/visits' })).statusCode).toBe(200);
    const dash = (await as({ method: 'GET', url: '/v1/dashboard' })).json() as Record<string, unknown>;
    for (const section of ['front', 'clinical', 'pharmacy', 'cashier', 'finance']) expect(dash[section], section).toBeDefined();

    // Emergency access, which only clinicians had. (End any session the sweep above left open: one at a time.)
    await as({ method: 'DELETE', url: '/v1/break-glass/mine' });
    expect((await as({ method: 'POST', url: '/v1/break-glass', payload: { reason: 'Administrator covers an unattended emergency', minutes: 5 } })).statusCode).toBe(201);
  });

  it('the administrator reading clinical values through the audit viewer is itself recorded (a reader without clinical access gets them redacted and nothing is recorded)', async () => {
    const t = h.tenantA;
    // The doctor leaves clinical values in the trail.
    const created = await h.as(t.staff, { method: 'POST', url: '/v1/patients', payload: { givenName: 'Trail', familyName: `Values${t.marker}`, sex: 'male', dateOfBirth: '1980-01-01', duplicatesReviewed: true } });
    expect(created.statusCode, created.body).toBe(201);
    const pid = (created.json() as { id: string }).id;
    const added = await h.as(t.doctor, { method: 'POST', url: `/v1/patients/${pid}/allergies`, payload: { category: 'medication', substance: 'Audit-trail-substance', severity: 'mild' } });
    expect(added.statusCode, added.body).toBe(201);

    const viewed = async (actorUserId: string) => {
      const r = await h.as(t.admin, { method: 'GET', url: `/v1/audit-events?category=read&action=audit.clinical_viewed&actorUserId=${actorUserId}&limit=50` });
      return (r.json() as { metadata: { rows: number } }[]).length;
    };
    const before = await viewed(t.admin.userId);
    const seen = await h.as(t.admin, { method: 'GET', url: '/v1/audit-events?limit=100' }); // the newest 100 rows include the allergy just recorded
    expect(seen.body).toContain('Audit-trail-substance'); // the administrator holds clinical.read: the values come through
    expect(await viewed(t.admin.userId)).toBeGreaterThan(before);
    const rows = ((await h.as(t.admin, { method: 'GET', url: `/v1/audit-events?category=read&action=audit.clinical_viewed&actorUserId=${t.admin.userId}&limit=50` })).json() as { metadata: { rows: number } }[]);
    expect(rows[0]!.metadata.rows).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain('Audit-trail-substance'); // the record says how many rows, never what was in them
  });

  it('the backfill migration restores clinics that existed before it, in every tenant, and removes nothing', async () => {
    const sql = readFileSync(MIGRATION, 'utf8');
    const stripped = PERMISSIONS.filter((p) => !LEGACY_ADMIN.has(p)); // every permission the old template did not have
    expect(stripped.length).toBeGreaterThan(15);
    const roleCounts = async (t: Tenant) => {
      const app = appClient();
      await app.connect();
      try {
        await app.query('BEGIN');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
        const r = await app.query<{ key: string; n: string }>(`SELECT r.key, count(rp.permission) AS n FROM role r LEFT JOIN role_permission rp ON rp.role_id = r.id GROUP BY r.key ORDER BY r.key`);
        await app.query('COMMIT');
        return Object.fromEntries(r.rows.map((x) => [x.key, Number(x.n)]));
      } finally {
        await app.end();
      }
    };
    const strip = async (t: Tenant) => {
      const app = appClient();
      await app.connect();
      try {
        await app.query('BEGIN');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [t.id]);
        await app.query(`DELETE FROM role_permission WHERE permission = ANY($1) AND role_id = (SELECT id FROM role WHERE key = 'clinic_admin')`, [stripped]);
        await app.query(`UPDATE role SET description = 'Configures the clinic: users, roles, localization, regulatory parameters, tariffs, payers. MFA mandatory.' WHERE key = 'clinic_admin'`);
        await app.query('COMMIT');
      } finally {
        await app.end();
      }
    };

    // Two clinics "from before": the administrator of each holds what the old template gave it, with the old description.
    const othersBefore = { a: await roleCounts(h.tenantA), b: await roleCounts(h.tenantB) };
    for (const t of [h.tenantA, h.tenantB]) await strip(t);
    expect((await permissionsOf(h.tenantA)).sort()).toEqual([...LEGACY_ADMIN].sort());
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/encounters/${h.tenantA.clinical.encounterId}` })).statusCode).toBe(403); // the old state

    const run = async () => {
      const mig = migratorClient();
      await mig.connect();
      try {
        await mig.query('BEGIN');
        await mig.query(sql);
        await mig.query('COMMIT');
        // Row-level security is forced again on both tables once the file has run.
        const forced = await mig.query<{ relname: string; relforcerowsecurity: boolean }>(`SELECT relname, relforcerowsecurity FROM pg_class WHERE relname IN ('role', 'role_permission') AND relkind = 'r'`);
        expect(forced.rows.length).toBe(2);
        for (const r of forced.rows) expect(r.relforcerowsecurity, r.relname).toBe(true);
      } finally {
        await mig.end();
      }
    };
    await run();
    for (const t of [h.tenantA, h.tenantB]) {
      expect(await permissionsOf(t)).toEqual([...PERMISSIONS].sort()); // both tenants: everything back, nothing else added
      const roles = ((await h.as(t.admin, { method: 'GET', url: '/v1/roles' })).json() as { key: string; description: string }[]).find((r) => r.key === 'clinic_admin');
      expect(roles?.description).toBe(ROLE_TEMPLATES.find((r) => r.key === 'clinic_admin')!.description);
    }
    expect((await h.as(h.tenantA.admin, { method: 'GET', url: `/v1/encounters/${h.tenantA.clinical.encounterId}` })).statusCode).toBe(200);
    // Nothing was taken from any other role, and the administrator role is the only one that grew.
    const after = { a: await roleCounts(h.tenantA), b: await roleCounts(h.tenantB) };
    for (const [side, before] of Object.entries(othersBefore) as ['a' | 'b', Record<string, number>][]) {
      for (const [key, n] of Object.entries(before)) if (key !== 'clinic_admin') expect(after[side][key], `${side}/${key}`).toBe(n);
      expect(after[side].clinic_admin).toBe(PERMISSIONS.length);
    }

    // Idempotent: a second run changes nothing, and a description a clinic wrote itself is not overwritten.
    const app = appClient();
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
      await app.query(`UPDATE role SET description = 'Our own words.' WHERE key = 'clinic_admin'`);
      await app.query('COMMIT');
    } finally {
      await app.end();
    }
    await run();
    expect(await permissionsOf(h.tenantA)).toEqual([...PERMISSIONS].sort());
    const own = ((await h.as(h.tenantA.admin, { method: 'GET', url: '/v1/roles' })).json() as { key: string; description: string }[]).find((r) => r.key === 'clinic_admin');
    expect(own?.description).toBe('Our own words.');
  });
});
