/**
 * Forward-only SQL migration runner (FR-CLD-009, BR-033).
 *
 *   pnpm db:migrate                 → DATABASE (MIGRATOR_DATABASE_URL)
 *   pnpm db:migrate --target test   → TEST_MIGRATOR_DATABASE_URL
 *
 * - Each file in db/migrations/*.sql runs once, in a transaction, as ucms_migrator.
 * - A checksum mismatch on an already-applied file aborts: edit by adding a file.
 * - A file whose first line is `-- no-transaction` runs outside a transaction.
 * - Exported `runMigrations()` is reused by the test harness.
 * - Then the bundled code sets are loaded (src/db/codesets.ts).
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = resolve(here, '../../db/migrations');

interface MigrationFile {
  name: string;
  sql: string;
  checksum: string;
  noTransaction: boolean;
}

export function loadMigrationFiles(dir = MIGRATIONS_DIR): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => /^\d{4}_.+\.sql$/.test(f))
    .sort()
    .map((name) => {
      const sql = readFileSync(join(dir, name), 'utf8');
      return {
        name,
        sql,
        checksum: createHash('sha256').update(sql).digest('hex'),
        noTransaction: /^--\s*no-transaction\b/.test(sql),
      };
    });
}

export interface MigrateResult {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(connectionString: string, opts: { log?: (m: string) => void } = {}): Promise<MigrateResult> {
  const log = opts.log ?? (() => {});
  const client = new pg.Client({ connectionString });
  await client.connect();
  const result: MigrateResult = { applied: [], skipped: [] };
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name        text PRIMARY KEY,
        checksum    text NOT NULL,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);
    // Serialise concurrent runners (two replicas starting at once).
    await client.query('SELECT pg_advisory_lock(727001)');

    const appliedRows = await client.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations');
    const applied = new Map(appliedRows.rows.map((r) => [r.name, r.checksum]));

    for (const m of loadMigrationFiles()) {
      const prev = applied.get(m.name);
      if (prev) {
        if (prev !== m.checksum) {
          throw new Error(`Migration ${m.name} was modified after being applied (checksum mismatch). Add a new migration instead.`);
        }
        result.skipped.push(m.name);
        continue;
      }
      log(`applying ${m.name}${m.noTransaction ? ' (no transaction)' : ''}`);
      if (m.noTransaction) {
        await client.query(m.sql);
        await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [m.name, m.checksum]);
      } else {
        await client.query('BEGIN');
        try {
          await client.query(m.sql);
          await client.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [m.name, m.checksum]);
          await client.query('COMMIT');
        } catch (e) {
          await client.query('ROLLBACK');
          throw e;
        }
      }
      result.applied.push(m.name);
    }
    await client.query('SELECT pg_advisory_unlock(727001)');
  } finally {
    await client.end();
  }
  return result;
}

/** Drops and recreates schemas — test databases only. Refuses on anything not named *_test. */
export async function resetDatabase(connectionString: string): Promise<void> {
  const dbName = new URL(connectionString).pathname.replace(/^\//, '');
  if (!/_test$/.test(dbName)) throw new Error(`resetDatabase refused: "${dbName}" does not end with _test`);
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS app CASCADE');
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
    await client.query('GRANT USAGE ON SCHEMA public TO ucms_app');
  } finally {
    await client.end();
  }
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const { getEnv } = await import('../config/env.js');
  const env = getEnv();
  const target = process.argv.includes('--target') ? process.argv[process.argv.indexOf('--target') + 1] : 'main';
  const url = target === 'test' ? env.TEST_MIGRATOR_DATABASE_URL : env.MIGRATOR_DATABASE_URL;
  if (!url) throw new Error(`No migrator URL for target "${target}"`);
  const { loadBundledCodeSets } = await import('./codesets.js');
  runMigrations(url, { log: console.log })
    .then((r) => console.log(`migrate: ${r.applied.length} applied, ${r.skipped.length} already applied`))
    // The code sets bundled with UCMS (0014, OD-05): loaded once, skipped when unchanged.
    .then(() => loadBundledCodeSets(url, { log: console.log }))
    .then((c) => console.log(`code sets: ${c.loaded.length} loaded, ${c.skipped.length} already loaded`))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
