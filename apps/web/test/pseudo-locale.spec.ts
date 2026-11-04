import { describe, expect, it } from 'vitest';
import en from '../i18n/locales/en.json';
import { pseudoize, pseudoizeMessages } from '../i18n/pseudo-locale';

describe('pseudo-locale (G-7)', () => {
  it('wraps and accents plain text', () => {
    const out = pseudoize('Save');
    expect(out.startsWith('[')).toBe(true);
    expect(out.endsWith(']')).toBe(true);
    expect(out).not.toContain('Save');
  });

  it('keeps plural choices separable', () => {
    const out = pseudoize('{n} item | {n} items');
    expect(out.split(' | ')).toHaveLength(2);
    expect(out).toContain('{n}');
  });

  it('preserves interpolation placeholders', () => {
    expect(pseudoize('Hello {name}, you have {count} items')).toContain('{name}');
    expect(pseudoize('Hello {name}, you have {count} items')).toContain('{count}');
  });

  it('pseudoizes every leaf of en.json and keeps the key structure', () => {
    const p = pseudoizeMessages(en as never) as Record<string, unknown>;
    const walk = (a: unknown, b: unknown, path: string[] = []): void => {
      if (typeof a === 'string') {
        expect(typeof b, path.join('.')).toBe('string');
        expect(b, path.join('.')).not.toBe(a);
        return;
      }
      for (const k of Object.keys(a as object)) walk((a as never)[k], (b as never)[k], [...path, k]);
    };
    walk(en, p);
  });
});
