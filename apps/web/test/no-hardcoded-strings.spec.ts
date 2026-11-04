import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * G-7 / FR-LOC-001 static check: no English text literals in Vue templates.
 * Text must come from t('…'). Allowed as-is: interpolations, pure punctuation/symbols,
 * ≤3-letter codes (EN, ID), and lines marked `<!-- i18n-exempt -->`.
 */
const ROOT = join(import.meta.dirname, '..');
const DIRS = ['pages', 'layouts', 'components', 'app.vue'];

function vueFiles(p: string, out: string[] = []): string[] {
  try {
    if (statSync(p).isFile()) {
      if (p.endsWith('.vue')) out.push(p);
      return out;
    }
    for (const n of readdirSync(p)) vueFiles(join(p, n), out);
  } catch {
    /* dir may not exist yet */
  }
  return out;
}

function templateOf(src: string): string {
  const m = src.match(/<template[^>]*>([\s\S]*)<\/template>\s*$/m);
  return m?.[1] ?? '';
}

function hardcodedText(template: string): string[] {
  const hits: string[] = [];
  // Strip interpolations and comments first.
  const cleaned = template.replace(/\{\{[\s\S]*?\}\}/g, '').replace(/<!--(?!\s*i18n-exempt)[\s\S]*?-->/g, '');
  const lines = cleaned.split('\n');
  lines.forEach((line, i) => {
    if (/i18n-exempt/.test(line)) return;
    for (const m of line.matchAll(/>([^<>{}]+)</g)) {
      const text = m[1]!.trim();
      if (!text) continue;
      if (!/[A-Za-z]{2,}/.test(text)) continue; // symbols, numbers
      if (/^[A-Z]{1,3}$/.test(text)) continue; // locale/country codes
      hits.push(`line ${i + 1}: "${text}"`);
    }
    // Hard-coded attribute copy: label="Text", title="Text", placeholder="Text", hint="Text", text="Text"
    for (const m of line.matchAll(/\s(?:label|title|placeholder|hint|text|subtitle)="([^"]*[A-Za-z]{3,}[^"]*)"/g)) {
      hits.push(`line ${i + 1}: attribute "${m[1]}"`);
    }
  });
  return hits;
}

describe('no hard-coded UI strings in templates (G-7)', () => {
  const files = DIRS.flatMap((d) => vueFiles(join(ROOT, d)));

  it('finds Vue files to check', () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const f of files) {
    it(relative(ROOT, f), () => {
      const hits = hardcodedText(templateOf(readFileSync(f, 'utf8')));
      expect(hits, `Use t('key') instead:\n  ${hits.join('\n  ')}`).toEqual([]);
    });
  }
});
