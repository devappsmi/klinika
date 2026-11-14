import { describe, expect, it } from 'vitest';
import { COLOR_MODE_KEY, resolveColorMode } from '../theme/color-mode';
import { ucmsDark, ucmsLight } from '../theme/ucms-theme';

/**
 * The palette is a design decision, but readability is not negotiable: this test fails when a
 * token change drops a text pair below WCAG 2.1 AA (4.5:1). It covers the pairs the screens
 * really use: text colours on cards and on the page, on their own tonal fill (Vuetify tints a
 * chip or alert with the text colour at 12 %), white on the patient band, the
 * clinical tokens as text, and the allergy / alert tokens on their warning surfaces.
 */
type Rgb = [number, number, number];
const hex = (c: string): Rgb => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)) as Rgb;
const channel = (v: number) => {
  const s = v / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
const ratio = (a: Rgb, b: Rgb) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
/** `fg` at `alpha` laid over `bg`. */
const blend = (fg: Rgb, bg: Rgb, alpha: number) => fg.map((v, i) => Math.round(v * alpha + bg[i]! * (1 - alpha))) as Rgb;
const TONAL = 0.12;

const clinicalText = ['clinical-allergy', 'clinical-alert', 'clinical-vital-normal', 'clinical-vital-abnormal', 'clinical-draft', 'clinical-signed', 'clinical-amended', 'clinical-queue-waiting', 'clinical-queue-inservice'];

describe.each([
  ['light', ucmsLight],
  ['dark', ucmsDark],
])('%s theme contrast', (_name, theme) => {
  const c = theme.colors as Record<string, string>;
  const surface = hex(c.surface!);
  const background = hex(c.background!);

  it('brand button text is readable on the brand colour', () => {
    expect(ratio(hex(c['on-primary']!), hex(c.primary!))).toBeGreaterThanOrEqual(4.5);
  });

  it('the navigation drawer: body and medium-emphasis text are readable on it, and the active pill (brand colour) carries its own text', () => {
    const panel = hex(c.sidebar!);
    const ink = hex(c['on-surface']!);
    const medium = Number(theme.variables?.['medium-emphasis-opacity'] ?? 0.68);
    expect(ratio(ink, panel), 'ink on panel').toBeGreaterThanOrEqual(7);
    expect(ratio(blend(ink, panel, medium), panel), 'medium emphasis on panel').toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(c['on-primary']!), hex(c.primary!)), 'text on the active pill').toBeGreaterThanOrEqual(7);
  });

  it('the highlight tile and the avatar: navy ink is readable on the highlight colour', () => {
    expect(ratio(hex(c['on-highlight']!), hex(c.highlight!)), 'ink on highlight').toBeGreaterThanOrEqual(7);
  });

  it.each(['primary', 'secondary', 'error', 'success', 'info', 'warning'])('%s is readable as text on cards, the page and its own tonal fill', (key) => {
    const fg = hex(c[key]!);
    expect(ratio(fg, surface), `${key} on card`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(fg, background), `${key} on page`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(fg, blend(fg, surface, TONAL)), `${key} on tonal over card`).toBeGreaterThanOrEqual(4.5);
    expect(ratio(fg, blend(fg, background, TONAL)), `${key} on tonal over page`).toBeGreaterThanOrEqual(4.5);
  });

  it('body text and the medium-emphasis text are readable on cards and page', () => {
    const ink = hex(c['on-surface']!);
    const medium = Number(theme.variables?.['medium-emphasis-opacity'] ?? 0.68);
    for (const bg of [surface, background]) {
      expect(ratio(ink, bg)).toBeGreaterThanOrEqual(7);
      expect(ratio(blend(ink, bg, medium), bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('white text is readable on the patient band (the identity tile of the patient screen)', () => {
    expect(ratio([255, 255, 255], hex(c['clinical-patient-band']!))).toBeGreaterThanOrEqual(7);
  });

  it('every clinical colour is readable as text on a card', () => {
    for (const k of clinicalText) expect(ratio(hex(c[k]!), surface), k).toBeGreaterThanOrEqual(4.5);
  });

  it('the allergy and alert colours are readable on their own warning surface', () => {
    expect(ratio(hex(c['clinical-allergy']!), hex(c['clinical-allergy-surface']!)), 'allergy').toBeGreaterThanOrEqual(4.5);
    expect(ratio(hex(c['clinical-alert']!), hex(c['clinical-alert-surface']!)), 'alert').toBeGreaterThanOrEqual(4.5);
  });

  it('white text on a flat clinical chip is readable where the chip is light-themed', () => {
    // Flat chips and buttons in a clinical colour get Vuetify's computed on-colour; in the light
    // theme that is white, so the colours used as backgrounds must carry white text.
    if (theme.dark) return;
    for (const k of ['clinical-allergy', 'clinical-alert']) expect(ratio([255, 255, 255], hex(c[k]!)), k).toBeGreaterThanOrEqual(4.5);
  });
});

describe.each([
  ['light', ucmsLight],
  ['dark', ucmsDark],
])('%s theme: tinted dashboard cards', (_name, theme) => {
  const c = theme.colors as Record<string, string>;
  const tones = ['blue', 'cyan', 'green', 'violet', 'amber', 'red'];

  it.each(tones)('%s: the figure, the 85 % label and the icon chip are readable on the tint (AA)', (tone) => {
    const ink = hex(c[`tone-${tone}`]!);
    const tint = hex(c[`tone-${tone}-surface`]!);
    expect(ratio(ink, tint), 'ink on tint').toBeGreaterThanOrEqual(4.5);
    expect(ratio(blend(ink, tint, 0.85), tint), 'label (85 %) on tint').toBeGreaterThanOrEqual(4.5);
    expect(ratio(ink, blend(ink, tint, 0.12)), 'ink on its icon chip').toBeGreaterThanOrEqual(4.5);
  });

  it.each(tones)('%s: the ink also reads as a figure on a white card and on the page', (tone) => {
    const ink = hex(c[`tone-${tone}`]!);
    expect(ratio(ink, hex(c.surface!)), 'on card').toBeGreaterThanOrEqual(4.5);
    expect(ratio(ink, hex(c.background!)), 'on page').toBeGreaterThanOrEqual(4.5);
  });

  it('the change badge (success / error on their own 12 % tint over a tinted card) is readable', () => {
    for (const tone of tones) {
      const tint = hex(c[`tone-${tone}-surface`]!);
      for (const key of ['success', 'error']) {
        const fg = hex(c[key]!);
        expect(ratio(fg, blend(fg, tint, 0.12)), `${key} badge on ${tone}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe('clinical tokens', () => {
  it('both themes define the same 12 clinical tokens', () => {
    const keys = (t: typeof ucmsLight) => Object.keys(t.colors ?? {}).filter((k) => k.startsWith('clinical-')).sort();
    expect(keys(ucmsLight)).toHaveLength(12);
    expect(keys(ucmsDark)).toEqual(keys(ucmsLight));
  });
});

describe('colour mode choice', () => {
  it('only a stored dark gives dark', () => {
    expect(resolveColorMode('dark')).toBe('dark');
    expect(resolveColorMode('light')).toBe('light');
  });

  it('light is the default: nothing stored, or garbage in storage', () => {
    expect(resolveColorMode(null)).toBe('light');
    expect(resolveColorMode(undefined)).toBe('light');
    expect(resolveColorMode('purple')).toBe('light');
  });

  it('uses a stable storage key', () => {
    expect(COLOR_MODE_KEY).toBe('ucms-theme');
  });
});
