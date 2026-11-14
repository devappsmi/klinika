/**
 * Raw database helpers for the harness. This file is allow-listed by
 * scripts/check-tenant-rules.mjs because proving fail-closed behaviour requires
 * issuing queries with NO tenant context — exactly what application code may never do.
 */
import pg from 'pg';

export function appClient(): pg.Client {
  return new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
}

export function migratorClient(): pg.Client {
  return new pg.Client({ connectionString: process.env.TEST_MIGRATOR_DATABASE_URL });
}

/**
 * A second, EMPTY test database (name must end in _test) for the cases that need a server with no clinic at
 * all: the shared test database always holds the harness's tenants. Created through BOOTSTRAP_DATABASE_URL
 * (the same superuser connection `pnpm db:bootstrap` uses; CI and .env.example provide it), owned by the
 * migrator like the others. Returns the app and migrator URLs for it; the caller migrates it.
 */
export async function ensureScratchDatabase(name: string): Promise<{ appUrl: string; migratorUrl: string }> {
  if (!/_test$/.test(name)) throw new Error(`scratch database "${name}" must end with _test`);
  const bootstrap = process.env.BOOTSTRAP_DATABASE_URL;
  if (!bootstrap) throw new Error('BOOTSTRAP_DATABASE_URL is required to create the scratch test database (see .env.example)');
  const admin = new pg.Client({ connectionString: bootstrap });
  await admin.connect();
  try {
    const exists = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]);
    if (exists.rowCount === 0) await admin.query(`CREATE DATABASE ${pg.escapeIdentifier(name)} OWNER ucms_migrator`);
  } finally {
    await admin.end();
  }
  const withName = (url: string) => {
    const u = new URL(url);
    u.pathname = `/${name}`;
    return u.toString();
  };
  return { appUrl: withName(process.env.TEST_DATABASE_URL!), migratorUrl: withName(process.env.TEST_MIGRATOR_DATABASE_URL!) };
}

/** One raw query as the migrator on any test database (for counting rows in the scratch database). */
export async function queryOn<T extends pg.QueryResultRow = Record<string, unknown>>(connectionString: string, text: string): Promise<T[]> {
  const c = new pg.Client({ connectionString });
  await c.connect();
  try {
    return (await c.query<T>(text)).rows;
  } finally {
    await c.end();
  }
}

export interface TenantTable {
  table: string;
  column: string;
}

/**
 * Tenant-column tables deliberately outside RLS. Each needs a reason here AND in its
 * migration comment; anything else with organization_id must be RLS-protected.
 */
export const RLS_EXEMPT_TABLES: Record<string, string> = {
  organization_directory: 'slug → tenant lookup for login; no clinical or personal data; read-only for the app role (migration 0002)',
};

/** Every public table carrying a tenant column — the set RLS must cover. */
export async function listTenantTables(client: pg.Client): Promise<TenantTable[]> {
  const r = await client.query<{ table_name: string; column_name: string }>(`
    SELECT c.table_name, c.column_name
    FROM information_schema.columns c
    JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public'
      AND t.table_type = 'BASE TABLE'
      AND c.column_name = 'organization_id'
    ORDER BY c.table_name`);
  const tables = r.rows.filter((x) => !(x.table_name in RLS_EXEMPT_TABLES)).map((x) => ({ table: x.table_name, column: x.column_name }));
  // organization is the tenant root: its tenant column is its own id.
  tables.push({ table: 'organization', column: 'id' });
  return tables;
}

/** Count rows visible to the app role, optionally inside a tenant-bound transaction. */
export async function countAs(client: pg.Client, table: string, tenantId?: string): Promise<number> {
  await client.query('BEGIN');
  try {
    if (tenantId) await client.query(`select set_config('app.tenant_id', $1, true)`, [tenantId]);
    const r = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${pg.escapeIdentifier(table)}`);
    await client.query('COMMIT');
    return Number(r.rows[0]!.n);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}

/** Tables protected by the platform-scope policy (migration 0004). */
export async function listPlatformTables(client: pg.Client): Promise<string[]> {
  const r = await client.query<{ relname: string }>(`
    SELECT DISTINCT c.relname FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND p.polname = 'platform_scope' ORDER BY 1`);
  return r.rows.map((x) => x.relname);
}

/** Count rows as the app role with platform scope and/or a tenant bound for the transaction. */
export async function countScoped(client: pg.Client, table: string, opts: { platform?: boolean; tenantId?: string; where?: string; params?: unknown[] } = {}): Promise<number> {
  await client.query('BEGIN');
  try {
    if (opts.platform) await client.query(`select set_config('app.platform_scope', 'platform', true)`);
    if (opts.tenantId) await client.query(`select set_config('app.tenant_id', $1, true)`, [opts.tenantId]);
    const r = await client.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${pg.escapeIdentifier(table)}${opts.where ? ` WHERE ${opts.where}` : ''}`, opts.params ?? []);
    await client.query('COMMIT');
    return Number(r.rows[0]!.n);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  }
}
