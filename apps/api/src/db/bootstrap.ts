/**
 * One-time server bootstrap: creates roles and databases.
 *
 *   pnpm db:bootstrap
 *
 * Needs BOOTSTRAP_DATABASE_URL (a superuser) — the ONLY time a superuser touches UCMS.
 * Role passwords are taken from MIGRATOR_DATABASE_URL / DATABASE_URL so .env stays the
 * single source of truth. Idempotent: safe to re-run.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { getEnv } from '../config/env.js';

const here = dirname(fileURLToPath(import.meta.url));

function passwordOf(url: string): string {
  const u = new URL(url);
  if (!u.password) throw new Error(`No password in ${u.protocol}//${u.username}@${u.host}`);
  return decodeURIComponent(u.password);
}

function dbNameOf(url: string): string {
  return new URL(url).pathname.replace(/^\//, '');
}

/** PostgreSQL literal quoting, equivalent to psql's :'var'. */
function literal(v: string): string {
  return `'${v.replaceAll("'", "''")}'`;
}

async function ensureDatabase(client: pg.Client, name: string): Promise<void> {
  const r = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [name]); // tenant-rules-ignore: bootstrap
  if (r.rowCount === 0) {
    // CREATE DATABASE cannot run inside a transaction block or with bind params.
    await client.query(`CREATE DATABASE ${pg.escapeIdentifier(name)} OWNER ucms_migrator`); // tenant-rules-ignore: bootstrap
    console.log(`  created database ${name}`);
  } else {
    await client.query(`ALTER DATABASE ${pg.escapeIdentifier(name)} OWNER TO ucms_migrator`); // tenant-rules-ignore: bootstrap
    console.log(`  database ${name} exists`);
  }
}

async function main(): Promise<void> {
  const env = getEnv();
  if (!env.BOOTSTRAP_DATABASE_URL) throw new Error('BOOTSTRAP_DATABASE_URL is required for db:bootstrap');

  const sqlTemplate = readFileSync(resolve(here, '../../db/bootstrap.sql'), 'utf8');
  const sql = sqlTemplate
    .replaceAll(":'migrator_password'", literal(passwordOf(env.MIGRATOR_DATABASE_URL)))
    .replaceAll(":'app_password'", literal(passwordOf(env.DATABASE_URL)));

  const client = new pg.Client({ connectionString: env.BOOTSTRAP_DATABASE_URL });
  await client.connect();
  try {
    console.log('bootstrap: roles');
    await client.query(sql); // tenant-rules-ignore: bootstrap

    console.log('bootstrap: databases');
    const names = new Set<string>([dbNameOf(env.DATABASE_URL)]);
    if (env.TEST_DATABASE_URL) names.add(dbNameOf(env.TEST_DATABASE_URL));
    for (const name of names) await ensureDatabase(client, name);

    // Verify BR-031 right here, not only in tests.
    const roles = await client.query<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>(
      `SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('ucms_app','ucms_migrator')`,
    ); // tenant-rules-ignore: bootstrap
    for (const r of roles.rows) {
      if (r.rolsuper || r.rolbypassrls) throw new Error(`Role ${r.rolname} has SUPERUSER/BYPASSRLS — refusing (BR-031)`);
      console.log(`  role ${r.rolname}: superuser=${r.rolsuper} bypassrls=${r.rolbypassrls}`);
    }
    console.log('bootstrap: done. Next: pnpm db:migrate');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
