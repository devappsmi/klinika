import type { ThemeDefinition } from 'vuetify';

/**
 * UCMS theme tokens (ADR-002 §6). The look follows the Conca-style direction approved by the
 * PO (4 Nov 2026): indigo brand, soft grey page, white cards, Inter. The values are recreated
 * here; nothing of the reference template is copied.
 *
 * The 12 clinical tokens below are semantics, not brand or status colours: screens reference
 * them by name and they must not depend on the component library (ADR-002 §5). Only the
 * patient band follows the brand (an indigo tint); the others keep their meaning.
 *
 * test/theme-contrast.spec.ts asserts WCAG AA (4.5:1) for: the brand and status colours as
 * text on cards, the page and their own tonal fill (Vuetify's 12 % tint); brand colour on the
 * patient band; every clinical token as text on a card; allergy and alert tokens on their own
 * warning surface. A palette change cannot silently drop below that.
 */
const clinical = {
  // Clinical semantics — not status colours. See UCMS Theme Spec.
  'clinical-allergy': '#B3261E',
  'clinical-allergy-surface': '#FDECEA',
  'clinical-alert': '#9A5B00',
  'clinical-alert-surface': '#FFF4E0',
  'clinical-vital-normal': '#2E7D32',
  'clinical-vital-abnormal': '#C23C10',
  'clinical-draft': '#6D6F7A',
  'clinical-signed': '#1B5E20',
  'clinical-amended': '#5E35B1',
  'clinical-patient-band': '#EFEDFF',
  'clinical-queue-waiting': '#0277BD',
  // Teal on purpose: "in service" must not read as the (indigo) brand colour.
  'clinical-queue-inservice': '#11726A',
};

// On the dark surface the light values above would be unreadable as text (the allergy red
// reaches only about 2.3:1). Same meanings, lighter values; the surfaces get dark tints.
const clinicalDark = {
  'clinical-allergy': '#FF7B72',
  'clinical-allergy-surface': '#3A1A18',
  'clinical-alert': '#FFB74D',
  'clinical-alert-surface': '#3A2A10',
  'clinical-vital-normal': '#66BB6A',
  'clinical-vital-abnormal': '#FF8A65',
  'clinical-draft': '#A3A5B0',
  'clinical-signed': '#81C784',
  'clinical-amended': '#B39DDB',
  'clinical-patient-band': '#23213F',
  'clinical-queue-waiting': '#4FC3F7',
  'clinical-queue-inservice': '#4DB6AC',
};

// Tinted cards on the Home dashboard: `tone-<name>` is the ink (icon, figures), `tone-<name>-surface`
// the card tint. Blue, cyan, green and violet carry ordinary counts and money; amber and red are
// reserved for "needs attention" and "problem". Ink on its tint is asserted in test/theme-contrast.spec.ts.
const tonesLight = {
  'tone-blue': '#1B4A88',
  'tone-blue-surface': '#EEF4FF',
  'tone-cyan': '#075866',
  'tone-cyan-surface': '#E8FAFB',
  'tone-green': '#0F5E37',
  'tone-green-surface': '#EAFAF1',
  'tone-violet': '#4B32A0',
  'tone-violet-surface': '#F2EEFF',
  'tone-amber': '#774000',
  'tone-amber-surface': '#FFF8E6',
  'tone-red': '#98211A',
  'tone-red-surface': '#FDEEEC',
};
const tonesDark = {
  'tone-blue': '#8DB8F5',
  'tone-blue-surface': '#1B2433',
  'tone-cyan': '#6FD3E0',
  'tone-cyan-surface': '#14282B',
  'tone-green': '#7FD6A5',
  'tone-green-surface': '#16291F',
  'tone-violet': '#B9A6FF',
  'tone-violet-surface': '#241E3D',
  'tone-amber': '#F2B857',
  'tone-amber-surface': '#2E2410',
  'tone-red': '#FF9B93',
  'tone-red-surface': '#32191A',
};

export const ucmsLight: ThemeDefinition = {
  dark: false,
  colors: {
    // Reference indigo is #5F4AFE; this is a hair deeper so it also passes AA on a tonal tint of the page.
    primary: '#5842F2',
    'on-primary': '#FFFFFF',
    secondary: '#5A5965',
    success: '#157038',
    info: '#02689F',
    warning: '#C77700',
    error: '#B3261E',
    background: '#F4F4F7',
    surface: '#FFFFFF',
    'surface-light': '#F6F6F9',
    'on-surface': '#191822',
    ...clinical,
    ...tonesLight,
  },
  variables: {
    'border-color': '#191822',
    'border-opacity': 0.1,
    'high-emphasis-opacity': 0.9,
    'medium-emphasis-opacity': 0.68,
  },
};

export const ucmsDark: ThemeDefinition = {
  dark: true,
  colors: {
    primary: '#9A8CFF',
    'on-primary': '#14123A',
    secondary: '#A9A8B6',
    success: '#4CC884',
    info: '#4FC3F7',
    warning: '#FFB74D',
    error: '#EF9A9A',
    background: '#161618',
    surface: '#1F1F21',
    'surface-light': '#29292B',
    'on-surface': '#F1F1F4',
    ...clinicalDark,
    ...tonesDark,
  },
};

export const ucmsThemes = { light: ucmsLight, dark: ucmsDark };
