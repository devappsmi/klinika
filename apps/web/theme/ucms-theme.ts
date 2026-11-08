import type { ThemeDefinition } from 'vuetify';

/**
 * UCMS theme tokens (ADR-002 §6). The look is the "Sky" direction chosen by the PO (8 Nov 2026,
 * option D of the redesign mockups): light-blue page, a pale-blue sidebar panel, white cards, a
 * blue brand colour, DM Sans. It replaces the Conca-style indigo look of 4 Nov 2026. Values are
 * our own; nothing of a third-party template is copied.
 *
 * The 12 clinical tokens below are semantics, not brand or status colours: screens reference
 * them by name and they must not depend on the component library (ADR-002 §5). Only the
 * patient band follows the brand (a blue tint); the others keep their meaning.
 *
 * test/theme-contrast.spec.ts asserts WCAG AA (4.5:1) for: the brand and status colours as
 * text on cards, the page and their own tonal fill (Vuetify's 12 % tint); brand colour on the
 * patient band; every clinical token as text on a card; allergy and alert tokens on their own
 * warning surface. A palette change cannot silently drop below that.
 */
const clinical = {
  // Clinical semantics — not status colours. See UCMS Theme Spec.
  'clinical-allergy': '#B3261E',
  'clinical-allergy-surface': '#FDE8E6',
  'clinical-alert': '#8A4B00',
  'clinical-alert-surface': '#FFF1CF',
  'clinical-vital-normal': '#2E7D32',
  'clinical-vital-abnormal': '#C23C10',
  'clinical-draft': '#5B6B80',
  'clinical-signed': '#1B5E20',
  'clinical-amended': '#5E35B1',
  'clinical-patient-band': '#DCEBFD',
  'clinical-queue-waiting': '#0277BD',
  // Teal on purpose: "in service" must not read as the (blue) brand colour.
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
  'clinical-draft': '#A9B7CA',
  'clinical-signed': '#81C784',
  'clinical-amended': '#B39DDB',
  'clinical-patient-band': '#172A47',
  'clinical-queue-waiting': '#4FC3F7',
  'clinical-queue-inservice': '#4DB6AC',
};

// Tinted cards on the Home dashboard: `tone-<name>` is the ink (icon, figures), `tone-<name>-surface`
// the card tint. Blue, cyan, green and violet carry ordinary counts and money; amber and red are
// reserved for "needs attention" and "problem". Ink on its tint is asserted in test/theme-contrast.spec.ts.
const tonesLight = {
  'tone-blue': '#134C98',
  'tone-blue-surface': '#DCEBFD',
  'tone-cyan': '#0B5560',
  'tone-cyan-surface': '#D8F3F7',
  'tone-green': '#0A5E32',
  'tone-green-surface': '#DDF5EA',
  'tone-violet': '#3232A0',
  'tone-violet-surface': '#E3E8FF',
  'tone-amber': '#774000',
  'tone-amber-surface': '#FFF1CF',
  'tone-red': '#8F1D14',
  'tone-red-surface': '#FDE8E6',
};
const tonesDark = {
  'tone-blue': '#8DB8F5',
  'tone-blue-surface': '#16233A',
  'tone-cyan': '#6FD3E0',
  'tone-cyan-surface': '#13292E',
  'tone-green': '#7FD6A5',
  'tone-green-surface': '#15291F',
  'tone-violet': '#B9A6FF',
  'tone-violet-surface': '#221F3F',
  'tone-amber': '#F2B857',
  'tone-amber-surface': '#2E2410',
  'tone-red': '#FF9B93',
  'tone-red-surface': '#32191A',
};

export const ucmsLight: ThemeDefinition = {
  dark: false,
  colors: {
    // Deep enough to carry white text and to stay readable as text on the light-blue page and on its own tint.
    primary: '#1759B8',
    'on-primary': '#FFFFFF',
    secondary: '#3D5C80',
    success: '#0B6B3A',
    info: '#0B5FA5',
    warning: '#8F4C00',
    error: '#A8211B',
    background: '#E8F3FF',
    surface: '#FFFFFF',
    'surface-light': '#F1F7FE',
    'on-surface': '#0F2A47',
    // The navigation panel (floats on the page, layouts/default.vue).
    sidebar: '#D4E8FC',
    ...clinical,
    ...tonesLight,
  },
  variables: {
    'border-color': '#1759B8',
    'border-opacity': 0.16,
    'high-emphasis-opacity': 0.9,
    'medium-emphasis-opacity': 0.68,
  },
};

export const ucmsDark: ThemeDefinition = {
  dark: true,
  colors: {
    primary: '#7DB3F5',
    'on-primary': '#07213F',
    secondary: '#A9BCD6',
    success: '#4CC884',
    info: '#6CC4F5',
    warning: '#FFB74D',
    error: '#F2A3A0',
    background: '#0B1524',
    surface: '#122036',
    'surface-light': '#1A2B45',
    'on-surface': '#E8F0FB',
    sidebar: '#0F1B2E',
    ...clinicalDark,
    ...tonesDark,
  },
};

export const ucmsThemes = { light: ucmsLight, dark: ucmsDark };
