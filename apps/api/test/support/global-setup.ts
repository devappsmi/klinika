/**
 * Vitest globalSetup: reset the *_test database and apply all migrations once per run.
 * Runs in the main process before workers start.
 */
import './setup-env.js';
import { rmSync } from 'node:fs';
import { loadBundledCodeSets } from '../../src/db/codesets.js';
import { resetDatabase, runMigrations } from '../../src/db/migrate.js';
import { STAFF_BOOTSTRAP_FILE } from './app.js';

export default async function globalSetup(): Promise<void> {
  const url = process.env.TEST_MIGRATOR_DATABASE_URL!;
  await resetDatabase(url);
  const r = await runMigrations(url);
  const t0 = Date.now();
  const c = await loadBundledCodeSets(url);
  // The bootstrap platform admin is created by the first spec file of THIS run.
  rmSync(STAFF_BOOTSTRAP_FILE, { force: true });
  // eslint-disable-next-line no-console
  console.log(`[test db] migrations applied: ${r.applied.join(', ') || '(none)'}; code sets loaded: ${c.loaded.join(', ')} in ${Date.now() - t0} ms`);
}
