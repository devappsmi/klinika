#!/usr/bin/env node
/**
 * BR-030 / BR-031 static guard — runs in CI and in `pnpm check:tenant-rules`.
 *
 * Fails the build when application code contains:
 *   1. Session-level tenant context (`SET app.tenant_id`, `set_config(..., false)`).
 *      Only `SET LOCAL` / `set_config(..., true)` inside an explicit transaction is allowed.
 *   2. A direct `pool.query(` / `db.execute(` outside the TenantDb layer — every clinic-data
 *      query must go through `TenantDb.withTenant()` so the context is always set.
 *   3. Role definitions carrying SUPERUSER or BYPASSRLS for the application role.
 *
 * This is deliberately a plain script, not an ESLint plugin: it has to be readable by the
 * person who gets paged when it fires.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

// fileURLToPath, not URL.pathname: on Windows (D:\SOURCE CODE\UCMS) the pathname is
// "/D:/SOURCE%20CODE/UCMS/", which no fs call can open.
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SCAN_DIRS = ['apps/api/src', 'apps/api/db', 'apps/api/test'];
const ALLOWLIST = new Set([
  // The one place allowed to set tenant context.
  'apps/api/src/db/tenant-db.ts',
  // The one place allowed to open raw (non-tenant) connections: migrations + bootstrap.
  'apps/api/src/db/migrate.ts',
  'apps/api/src/db/bootstrap.ts',
  // Loads the bundled code sets (shared reference data, no clinic rows) as the migrator.
  'apps/api/src/db/codesets.ts',
  'apps/api/src/db/pool.ts',
  // Test harness needs raw access to seed two tenants and to prove fail-closed behaviour.
  'apps/api/test/support/db.ts',
]);

const RULES = [
  {
    id: 'BR-030/session-set',
    re: /\bSET\s+(?!LOCAL\b)(?:SESSION\s+)?app\./i,
    msg: 'Session-level SET of app.* is forbidden. Use SET LOCAL / set_config(name, value, true) inside a transaction.',
  },
  {
    id: 'BR-030/set_config-session',
    re: /set_config\s*\(\s*['"`]app\.[^,]+,\s*[^,]+,\s*false\s*\)/i,
    msg: 'set_config(..., false) is session-level. Pass true (transaction-local).',
  },
  {
    id: 'BR-030/raw-query',
    re: /\b(?:pool|client)\.query\s*\(/,
    msg: 'Raw pool/client query outside TenantDb. Clinic data must be read via TenantDb.withTenant().',
    skipAllowlisted: true,
  },
  {
    id: 'BR-030/raw-drizzle',
    re: /\b(?:db|drizzle)\.(?:execute|select|insert|update|delete)\s*\(/,
    msg: 'Raw Drizzle query outside TenantDb. Clinic data must be read via TenantDb.withTenant() (use the tx it hands you).',
    skipAllowlisted: true,
  },
  {
    id: 'BR-031/bypassrls',
    // Case-sensitive on purpose: SQL keywords are written in caps; prose may say "superuser".
    re: /\b(?:SUPERUSER|BYPASSRLS)\b(?!\s*=)/,
    msg: 'Application role must never have SUPERUSER or BYPASSRLS.',
    // Only flag when granting, not when checking/negating.
    accept: (line) => /\bNO(?:SUPERUSER|BYPASSRLS)\b/i.test(line) || /rolsuper|rolbypassrls|pg_roles|--|\*|\/\//.test(line),
  },
];

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const s = statSync(p);
    if (s.isDirectory()) {
      if (name === 'node_modules' || name === 'dist') continue;
      walk(p, out);
    } else if (/\.(ts|mts|js|mjs|sql)$/.test(name)) {
      out.push(p);
    }
  }
  return out;
}

let failures = 0;
for (const dir of SCAN_DIRS) {
  let files = [];
  try {
    files = walk(join(ROOT, dir));
  } catch (err) {
    // A directory that cannot be read means nothing was checked: fail, never pass silently.
    console.error(`✖ cannot scan ${dir}: ${err.message}`);
    process.exit(1);
  }
  for (const file of files) {
    const rel = relative(ROOT, file).replaceAll('\\', '/');
    const allowlisted = ALLOWLIST.has(rel);
    const lines = readFileSync(file, 'utf8').split('\n');
    lines.forEach((line, i) => {
      for (const rule of RULES) {
        if (rule.skipAllowlisted && allowlisted) continue;
        if (!rule.re.test(line)) continue;
        if (rule.accept && rule.accept(line)) continue;
        // Allow explicit, reviewed exceptions on the same line.
        if (/tenant-rules-ignore/.test(line)) continue;
        failures++;
        console.error(`${rel}:${i + 1}  [${rule.id}] ${rule.msg}\n    ${line.trim()}`);
      }
    });
  }
}

if (failures) {
  console.error(`\n✖ ${failures} tenant-rule violation(s). See BRD v1.3 §7 BR-030..BR-032.`);
  process.exit(1);
}
console.log('✔ tenant rules: no violations');
