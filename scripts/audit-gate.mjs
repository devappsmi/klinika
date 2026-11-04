#!/usr/bin/env node
// Dependency audit gate (WS-6 · hnv). Fails on any high/critical advisory that is not in
// security/audit-allowlist.json, and on any allowlist entry past its expiry, so accepted
// risk is explicit, reasoned and time-boxed instead of `pnpm audit || true`.
//
//   node scripts/audit-gate.mjs            (runs `pnpm audit --json`)
//   node scripts/audit-gate.mjs report.json (reads a saved report)
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BLOCKING = new Set(['high', 'critical']);

function loadReport() {
  if (process.argv[2]) return JSON.parse(readFileSync(process.argv[2], 'utf8'));
  let out;
  try {
    out = execFileSync('pnpm', ['audit', '--json'], { cwd: root, encoding: 'utf8', maxBuffer: 64 << 20, stdio: ['ignore', 'pipe', 'inherit'] });
  } catch (e) {
    // pnpm audit exits non-zero when it finds anything; the JSON is still on stdout.
    out = e.stdout;
    if (!out) throw e;
  }
  return JSON.parse(out);
}

const report = loadReport();
const allow = JSON.parse(readFileSync(resolve(root, 'security/audit-allowlist.json'), 'utf8')).entries;
const today = new Date().toISOString().slice(0, 10);
const failures = [];

for (const e of allow) {
  if (!e.id || !e.reason || !e.expires) failures.push(`allowlist entry ${JSON.stringify(e.id)} needs id, reason and expires`);
  else if (e.expires < today) failures.push(`allowlist entry ${e.id} (${e.module}) expired on ${e.expires} — re-review it`);
}

const seen = new Set();
for (const a of Object.values(report.advisories ?? {})) {
  if (!BLOCKING.has(a.severity)) continue;
  const id = a.github_advisory_id ?? String(a.id);
  seen.add(id);
  const ok = allow.find((e) => e.id === id && e.module === a.module_name && e.expires >= today);
  const paths = [...new Set((a.findings ?? []).flatMap((f) => f.paths ?? []))];
  if (ok) console.log(`accepted  ${a.severity.padEnd(8)} ${a.module_name} ${id} — until ${ok.expires}`);
  else failures.push(`${a.severity} ${a.module_name} ${id}: ${a.title}\n    ${a.url}\n    via ${paths.slice(0, 3).join(', ')}`);
}
for (const e of allow) if (!seen.has(e.id)) console.log(`note      allowlist entry ${e.id} (${e.module}) no longer matches anything — remove it`);

const counts = report.metadata?.vulnerabilities ?? {};
console.log(`audit: ${Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ')}`);
if (failures.length) {
  console.error(`\naudit gate FAILED:\n  - ${failures.join('\n  - ')}`);
  process.exit(1);
}
console.log('audit gate passed');
