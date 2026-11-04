import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appClient, countAs, countScoped, listPlatformTables, listTenantTables, migratorClient } from '../support/db.js';
import { getHarness, type Harness } from '../support/app.js';

/**
 * G-1 / G-2 / BR-031 / BR-032 — database level, as the application role.
 * These tests talk to PostgreSQL directly to prove the guarantees hold even if every
 * line of application code were wrong.
 */
describe('row level security at the database (G-1, G-2, BR-031, BR-032)', () => {
  let h: Harness;
  let app: pg.Client;
  let mig: pg.Client;

  beforeAll(async () => {
    h = await getHarness();
    app = appClient();
    mig = migratorClient();
    await app.connect();
    await mig.connect();
  });
  afterAll(async () => {
    await app.end();
    await mig.end();
    await h.close();
  });

  it('BR-031: application role is NOSUPERUSER and NOBYPASSRLS; migrator too', async () => {
    const r = await mig.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('ucms_app','ucms_migrator') ORDER BY rolname`,
    );
    expect(r.rows.map((x) => x.rolname)).toEqual(['ucms_app', 'ucms_migrator']);
    for (const row of r.rows) {
      expect(row.rolsuper, `${row.rolname} rolsuper`).toBe(false);
      expect(row.rolbypassrls, `${row.rolname} rolbypassrls`).toBe(false);
    }
  });

  it('the API connects as ucms_app (not as the migrator, not as a superuser)', async () => {
    const r = await app.query<{ u: string }>('SELECT current_user AS u');
    expect(r.rows[0]!.u).toBe('ucms_app');
  });

  it('every table with organization_id has RLS ENABLED and FORCED with a tenant_isolation policy', async () => {
    const tables = await listTenantTables(mig);
    expect(tables.length).toBeGreaterThanOrEqual(3);
    const r = await mig.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean; policies: number }>(`
      SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
             (SELECT count(*) FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'tenant_isolation')::int AS policies
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind IN ('r','p')`);
    const byName = new Map(r.rows.map((x) => [x.relname, x]));
    const problems: string[] = [];
    for (const t of tables) {
      const row = byName.get(t.table);
      if (!row) problems.push(`${t.table}: not found`);
      else if (!row.relrowsecurity) problems.push(`${t.table}: RLS not enabled`);
      else if (!row.relforcerowsecurity) problems.push(`${t.table}: RLS not FORCED`);
      else if (row.policies !== 1) problems.push(`${t.table}: expected 1 tenant_isolation policy, found ${row.policies}`);
    }
    expect(problems, `Run SELECT app.enable_tenant_rls('<table>') in the migration:\n  ${problems.join('\n  ')}`).toEqual([]);
  });

  it('G-2 / BR-032: with NO tenant context every tenant table returns zero rows', async () => {
    const tables = await listTenantTables(mig);
    for (const t of tables) {
      expect(await countAs(app, t.table), `${t.table} without context`).toBe(0);
    }
  });

  it('G-2: after RESET (empty string) the context still counts as missing', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', '', true)`);
    const r = await app.query<{ n: string }>('SELECT count(*)::text AS n FROM organization');
    await app.query('ROLLBACK');
    expect(Number(r.rows[0]!.n)).toBe(0);
  });

  it('G-1: with tenant A context only A rows are visible, and vice versa', async () => {
    const tables = await listTenantTables(mig);
    // Core tables must have rows for both tenants, otherwise "zero leaks" proves nothing.
    const mustHaveRows = new Set(['organization', 'site', 'tenant_entitlement', 'app_user', 'role', 'role_permission', 'user_role', 'user_session', 'organization_security_policy']);
    for (const t of tables) {
      for (const tenant of [h.tenantA, h.tenantB]) {
        await app.query('BEGIN');
        await app.query(`select set_config('app.tenant_id', $1, true)`, [tenant.id]);
        const rows = await app.query<{ owner: string }>(`SELECT ${t.column}::text AS owner FROM ${t.table}`);
        await app.query('COMMIT');
        if (mustHaveRows.has(t.table)) expect(rows.rowCount, `${t.table} rows for ${tenant.slug}`).toBeGreaterThan(0);
        expect(rows.rows.every((r) => r.owner === tenant.id), `${t.table}: stray rows visible to ${tenant.slug}`).toBe(true);
      }
    }
  });

  it('FORCE RLS: even the schema owner (ucms_migrator) reads zero tenant rows — no policy grants it', async () => {
    // Rows exist (A and B were provisioned above), yet the owner role sees none. This is why
    // cross-tenant platform work (metering, WS-7) needs its own role + explicit policy, never
    // a BYPASSRLS shortcut.
    const tables = await listTenantTables(mig);
    for (const t of tables) {
      const n = Number((await mig.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${t.table}`)).rows[0]!.n);
      expect(n, `${t.table} visible to migrator`).toBe(0);
    }
  });

  it('organization_directory (RLS-exempt) exposes only slug/id/status — nothing else', async () => {
    const cols = await mig.query<{ column_name: string }>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'organization_directory' ORDER BY 1`);
    expect(cols.rows.map((c) => c.column_name)).toEqual(['organization_id', 'slug', 'status', 'updated_at']);
    await app.query('BEGIN');
    await expect(app.query(`INSERT INTO organization_directory (slug, organization_id, status) VALUES ('x', gen_random_uuid(), 'active')`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });

  it('audit_event is append-only for the app role: UPDATE and DELETE are refused (BR-012)', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
    await expect(app.query(`UPDATE audit_event SET action = 'tampered' WHERE organization_id = $1`, [h.tenantA.id])).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
    await expect(app.query(`DELETE FROM audit_event WHERE organization_id = $1`, [h.tenantA.id])).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });

  it('WITH CHECK: tenant A cannot insert a row that claims to belong to tenant B', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
    await expect(
      app.query(`INSERT INTO site (organization_id, code, name) VALUES ($1, 'EVIL', 'cross-tenant write')`, [h.tenantB.id]),
    ).rejects.toMatchObject({ code: '42501' }); // insufficient_privilege: new row violates row-level security policy
    await app.query('ROLLBACK');
  });

  it('tenant A cannot update or delete tenant B rows (affects 0 rows, no error leak)', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
    const upd = await app.query(`UPDATE organization SET name = 'pwned' WHERE id = $1`, [h.tenantB.id]);
    const del = await app.query(`DELETE FROM site WHERE organization_id = $1`, [h.tenantB.id]);
    await app.query('ROLLBACK');
    expect(upd.rowCount).toBe(0);
    expect(del.rowCount).toBe(0);
  });

  it('BR-030: transaction-local context does not survive the transaction (pool safety)', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantA.id]);
    await app.query('COMMIT');
    const r = await app.query<{ v: string | null }>(`SELECT current_setting('app.tenant_id', true) AS v`);
    expect(r.rows[0]!.v ?? '').toBe('');
    expect(await countAs(app, 'organization')).toBe(0);
  });

  it('ucms_app cannot call the DDL helper app.enable_tenant_rls', async () => {
    await app.query('BEGIN');
    await expect(app.query(`SELECT app.enable_tenant_rls('site')`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });

  it('ucms_app cannot alter schema (no CREATE on public)', async () => {
    await app.query('BEGIN');
    await expect(app.query(`CREATE TABLE leak_attempt (id int)`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });

  // ---- WS-5 platform scope ---------------------------------------------------

  it('platform-scope tables: RLS forced; zero rows without scope and under ANY tenant context', async () => {
    const tables = await listPlatformTables(mig);
    expect(tables).toEqual(expect.arrayContaining(['disposable_email_domain', 'platform_audit_event', 'platform_email_outbox', 'signup_request']));
    const flags = await mig.query<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname = ANY($1)`,
      [tables],
    );
    for (const f of flags.rows) expect([f.relname, f.relrowsecurity, f.relforcerowsecurity]).toEqual([f.relname, true, true]);
    for (const t of tables) {
      expect(await countScoped(app, t), `${t} without scope`).toBe(0);
      expect(await countScoped(app, t, { tenantId: h.tenantB.id }), `${t} under tenant B`).toBe(0);
    }
    // …and the rows do exist: tenant B was created through self sign-up.
    expect(await countScoped(app, 'signup_request', { platform: true })).toBeGreaterThan(0);
    expect(await countScoped(app, 'platform_audit_event', { platform: true })).toBeGreaterThan(0);
  });

  it('platform audit and legal texts are append-only for the app role', async () => {
    await app.query('BEGIN');
    await app.query(`select set_config('app.platform_scope', 'platform', true)`);
    await expect(app.query(`UPDATE platform_audit_event SET action = 'tampered'`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
    await app.query('BEGIN');
    await expect(app.query(`UPDATE legal_document_text SET body = 'rewritten'`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
    await app.query('BEGIN');
    await app.query(`select set_config('app.tenant_id', $1, true)`, [h.tenantB.id]);
    await expect(app.query(`DELETE FROM legal_acceptance`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });

  it('ucms_app cannot call the DDL helper app.enable_platform_rls', async () => {
    await app.query('BEGIN');
    await expect(app.query(`SELECT app.enable_platform_rls('site')`)).rejects.toMatchObject({ code: '42501' });
    await app.query('ROLLBACK');
  });
});
