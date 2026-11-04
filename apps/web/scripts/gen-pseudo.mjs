#!/usr/bin/env node
/**
 * Generates i18n/locales/pseudo.json from en.json (G-7). Runs before dev/build/test so the
 * pseudo-locale is always a faithful, up-to-date transform of the English catalog and is
 * bundled exactly like a real locale — no runtime message compilation involved.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../i18n/locales/en.json');
const dst = resolve(here, '../i18n/locales/pseudo.json');

const MAP = {
  a: 'å', b: 'ƀ', c: 'ç', d: 'đ', e: 'é', f: 'ƒ', g: 'ĝ', h: 'ĥ', i: 'ï', j: 'ĵ', k: 'ķ', l: 'ļ', m: 'ɱ',
  n: 'ñ', o: 'ö', p: 'þ', q: 'q', r: 'ŕ', s: 'š', t: 'ţ', u: 'ü', v: 'ṿ', w: 'ŵ', x: 'ẋ', y: 'ý', z: 'ž',
  A: 'Å', B: 'Ɓ', C: 'Ç', D: 'Đ', E: 'É', F: 'Ƒ', G: 'Ĝ', H: 'Ĥ', I: 'Ï', J: 'Ĵ', K: 'Ķ', L: 'Ļ', M: 'Ṁ',
  N: 'Ñ', O: 'Ö', P: 'Þ', Q: 'Q', R: 'Ŕ', S: 'Š', T: 'Ţ', U: 'Ü', V: 'Ṿ', W: 'Ŵ', X: 'Ẋ', Y: 'Ý', Z: 'Ž',
};

export function pseudoize(text) {
  if (text.includes(' | ')) return text.split(' | ').map(pseudoize).join(' | ');
  let out = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '{') depth++;
    if (ch === '}') depth = Math.max(0, depth - 1);
    out += depth > 0 || ch === '{' || ch === '}' ? ch : (MAP[ch] ?? ch);
  }
  const pad = '~'.repeat(Math.max(1, Math.round(text.length * 0.35)));
  return `[${out} ${pad}]`;
}

export function pseudoizeMessages(messages) {
  const out = {};
  for (const [k, v] of Object.entries(messages)) out[k] = typeof v === 'string' ? pseudoize(v) : pseudoizeMessages(v);
  return out;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const en = JSON.parse(readFileSync(src, 'utf8'));
  const check = process.argv.includes('--check');
  const next = JSON.stringify(pseudoizeMessages(en), null, 2) + '\n';
  if (check) {
    let current = '';
    try { current = readFileSync(dst, 'utf8'); } catch { /* missing */ }
    if (current !== next) {
      console.error('pseudo.json is out of date — run `pnpm gen:pseudo`');
      process.exit(1);
    }
    console.log('pseudo.json up to date');
  } else {
    writeFileSync(dst, next);
    console.log(`pseudo.json generated (${Object.keys(en).length} groups)`);
  }
}
