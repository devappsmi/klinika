import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Vuetify 4 dropped the Vuetify 3 typography classes (text-h5, text-body-2, text-caption, ...). The
 * ones this app still uses are defined again in assets/styles/main.scss; this test fails when a
 * template uses an old name that is not defined there, so text can no longer silently fall back to the
 * base size. New code should use the Vuetify 4 names (text-headline-small, text-body-medium, ...).
 */
const ROOT = join(import.meta.dirname, '..');
const LEGACY = /\btext-(h[1-6]|subtitle-[12]|body-[12]|caption|overline|button)\b/g;

function vueFiles(p: string, out: string[] = []): string[] {
  try {
    if (statSync(p).isFile()) {
      if (p.endsWith('.vue')) out.push(p);
      return out;
    }
    for (const n of readdirSync(p)) vueFiles(join(p, n), out);
  } catch {
    /* dir may not exist */
  }
  return out;
}

const scss = readFileSync(join(ROOT, 'assets/styles/main.scss'), 'utf8');
const defined = new Set([...scss.matchAll(/^\.(text-[a-z0-9-]+)#\{\$legacy-skip\}/gm)].map((m) => m[1]!));

describe('legacy typography classes', () => {
  it('main.scss defines the old classes the templates use', () => {
    expect([...defined].sort()).toEqual(['text-body-1', 'text-body-2', 'text-caption', 'text-h5', 'text-h6', 'text-overline', 'text-subtitle-1', 'text-subtitle-2']);
  });

  it('every old class a template uses is defined (otherwise use the Vuetify 4 name)', () => {
    const missing = new Map<string, string[]>();
    for (const dir of ['pages', 'components', 'layouts', 'app.vue']) {
      for (const f of vueFiles(join(ROOT, dir))) {
        const template = readFileSync(f, 'utf8').split('<style')[0]!;
        for (const m of template.matchAll(LEGACY)) {
          if (!defined.has(m[0]!)) missing.set(m[0]!, [...(missing.get(m[0]!) ?? []), f.replace(`${ROOT}/`, '')]);
        }
      }
    }
    expect(Object.fromEntries(missing), 'Vuetify 4 has no such class; use text-headline-*, text-title-*, text-body-small/medium/large or text-label-*').toEqual({});
  });

  it('the old names really are gone from Vuetify 4 (so the definitions are still needed)', () => {
    const css = readFileSync(join(ROOT, 'node_modules/vuetify/lib/styles/main.css'), 'utf8');
    for (const name of defined) expect(css.includes(`.${name}{`) || css.includes(`.${name} {`), `${name} exists in Vuetify now: drop our copy`).toBe(false);
  });
});
