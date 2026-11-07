import { describe, expect, it } from 'vitest';
import { COLOR_MODE_KEY, resolveColorMode } from '../theme/color-mode';
import { ucmsDark, ucmsLight } from '../theme/ucms-theme';

/**
 * The palette is a design decision, but readability is not negotiable: this test fails when a
 * token change drops a text pair below WCAG 2.1 AA. The dark theme is the one at risk, because
 * the clinical tokens were once shared between both modes.
 */
const hex = (c: string): [number, number, number] => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as [number, number, number];
const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: [number, number, number]) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratio = (a: [number, number, number], b: [number, number, number]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** `fg` at `alpha` laid over `bg`. */
const blend = (fg: [number, number, number], bg: [number, number, number], alpha: number) => fg.map((v, i) => Math.round(v * alpha + bg[i]! * (1 - alpha))) as [number, number, number];

const clinicalText = ['clinical-allergy', 'clinical-alert', 'clinical-vital-normal', 'clinical-vital-abnormal', 'clinical-draft', 'clinical-signed', 'clinical-amended', 'clinical-queue-waiting', 'clinical-queue-inservice'];

describe.each([
  ['light', ucmsLight],
  ['dark', ucmsDark],
])('%s theme contrast', (_name, theme) => {
  const c = theme.colors as Record<string, string>;

  it('brand button text is readable on the brand colour (AA)', () => {
    expect(ratio(hex(c['on-primary']!), hex(c.primary!))).toBeGreaterThanOrEqual(4.5);
  });

  it('brand colour is readable as text on the cards and on the page (AA)', () => {
    expect(ratio(hex(c.primary!), hex(c.surface!))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(c.primary!), hex(c.background!))).toBeGreaterThanOrEqual(4.5);
  });

  it('body text and the medium-emphasis text are readable on cards and page (AA)', () => {
    const ink = hex(c['on-surface']!);
    const medium = Number(theme.variables?.['medium-emphasis-opacity'] ?? 0.68);
    for (const bg of [hex(c.surface!), hex(c.background!)]) {
      expect(ratio(ink, bg)).toBeGreaterThanOrEqual(7);
      expect(ratio(blend(ink, bg, medium), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('error and success text are readable on cards (AA)', () => {
    expect(ratio(hex(c.error!), hex(c.surface!))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(c.success!), hex(c.surface!))).toBeGreaterThanOrEqual(4.5);
  });
});

describe('clinical tokens', () => {
  it('dark: every clinical colour is readable as text on a card (AA)', () => {
    const c = ucmsDark.colors as Record<string, string>;
    for (const k of clinicalText) expect(ratio(hex(c[k]!), hex(c.surface!)), k).toBeGreaterThanOrEqual(4.5);
  });

  it('dark: the allergy colour is readable on its own warning surface (AA)', () => {
    const c = ucmsDark.colors as Record<string, string>;
    expect(ratio(hex(c['clinical-allergy']!), hex(c['clinical-allergy-surface']!))).toBeGreaterThanOrEqual(4.5);
  });

  it('light: the allergy colour is readable on cards and on its warning surface (AA)', () => {
    const c = ucmsLight.colors as Record<string, string>;
    expect(ratio(hex(c['clinical-allergy']!), hex(c.surface!))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(c['clinical-allergy']!), hex(c['clinical-allergy-surface']!))).toBeGreaterThanOrEqual(4.5);
  });

  it('both themes define the same 12 clinical tokens', () => {
    const keys = (t: typeof ucmsLight) => Object.keys(t.colors ?? {}).filter((k) => k.startsWith('clinical-')).sort();
    expect(keys(ucmsLight)).toHaveLength(12);
    expect(keys(ucmsDark)).toEqual(keys(ucmsLight));
  });
});

describe('colour mode choice', () => {
  it('a stored choice wins over the system setting', () => {
    expect(resolveColorMode('dark', false)).toBe('dark');
    expect(resolveColorMode('light', true)).toBe('light');
  });

  it('with nothing stored the system setting decides; garbage in storage is ignored', () => {
    expect(resolveColorMode(null, true)).toBe('dark');
    expect(resolveColorMode(undefined, false)).toBe('light');
    expect(resolveColorMode('purple', true)).toBe('dark');
  });

  it('uses a stable storage key', () => {
    expect(COLOR_MODE_KEY).toBe('ucms-theme');
  });
});
