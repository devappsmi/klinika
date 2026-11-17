#!/usr/bin/env node
/**
 * Builds the bundled LOINC code set "Universal Lab Orders Value Set" from the file LOINC publishes
 * (https://loinc.org/usage/orders — a free account and acceptance of the LOINC licence are needed to download it).
 *
 *   node scripts/build-loinc-lab-orders.mjs <LoincUniversalLabOrdersValueSet.csv> <version label> [out dir]
 *
 * Input: CSV with the columns LOINC_NUM, LONG_COMMON_NAME, ORDER_OBS. Output: <out dir>/loinc-lab-orders-<version>.tsv.gz
 * in the bundled code set format (code<TAB>display<TAB>leaf, UTF-8, gzip; see apps/api/src/db/codesets.ts), default out
 * dir apps/api/db/codesets. Every code in the value set can be ordered, so every line is a leaf. Nothing is changed in
 * LOINC's names. The output is deterministic (sorted by code), so the same input gives the same file.
 *
 * The version label is ours (the LOINC release number is not inside this file): put it in manifest.json as the set's
 * `version` and name the file after it. A released file is never rewritten; a new download is a new version.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const [, , input, version, outDirArg] = process.argv;
if (!input || !version || !/^[A-Za-z0-9._-]{1,40}$/.test(version)) {
  console.error('usage: node scripts/build-loinc-lab-orders.mjs <csv> <version label, e.g. 2026-11> [out dir]');
  process.exit(2);
}
const outDir = resolve(outDirArg ?? join(dirname(fileURLToPath(import.meta.url)), '../apps/api/db/codesets'));

/** RFC 4180 CSV (quoted cells, "" for a quote, CRLF or LF). */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); if (row.some((x) => x !== '')) rows.push(row); }
  return rows;
}

const rows = parseCsv(readFileSync(input, 'utf8').replace(/^﻿/, ''));
const head = rows.shift();
const col = (n) => {
  const i = head.indexOf(n);
  if (i < 0) throw new Error(`the CSV has no ${n} column (found: ${head.join(', ')})`);
  return i;
};
const [iCode, iName, iKind] = [col('LOINC_NUM'), col('LONG_COMMON_NAME'), col('ORDER_OBS')];
const seen = new Set();
const lines = [];
for (const [n, r] of rows.entries()) {
  const code = r[iCode]?.trim();
  const name = r[iName]?.replace(/\s+/g, ' ').trim();
  if (!/^[0-9]{1,7}-[0-9]$/.test(code ?? '')) throw new Error(`row ${n + 2}: "${code}" is not a LOINC code`);
  if (!name || name.length > 500 || /[\t\n\r]/.test(name)) throw new Error(`row ${n + 2}: a bad name for ${code}`);
  if (!['Order', 'Both'].includes(r[iKind]?.trim())) throw new Error(`row ${n + 2}: ORDER_OBS "${r[iKind]}" is neither Order nor Both`);
  if (seen.has(code)) throw new Error(`row ${n + 2}: ${code} appears twice`);
  seen.add(code);
  lines.push([code, name]);
}
lines.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
const tsv = lines.map(([c, d]) => `${c}\t${d}\t1`).join('\n') + '\n';
const file = join(outDir, `loinc-lab-orders-${version}.tsv.gz`);
writeFileSync(file, gzipSync(Buffer.from(tsv, 'utf8'), { level: 9 }));
console.log(`${lines.length} codes → ${file}\nsha256 of the TSV: ${createHash('sha256').update(tsv).digest('hex')}`);
