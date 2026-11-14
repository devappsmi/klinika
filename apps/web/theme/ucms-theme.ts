import type { ThemeDefinition } from 'vuetify';

/**
 * UCMS theme tokens (ADR-002 §6). The look is the "Bento" direction chosen by the PO (14 Nov 2026,
 * option E of the second set of redesign mockups): a cool grey page, white tiles with big rounded
 * corners, a deep navy brand colour, one sunflower highlight, mint and coral tints, Manrope. It
 * replaces the light-blue "Sky" look of 8 Nov 2026. Values are our own; nothing of a third-party
 * template is copied.
 *
 * The 12 clinical tokens below are semantics, not brand or status colours: screens reference
 * them by name and they must not depend on the component library (ADR-002 §5). Only the
 * patient band follows the brand (navy); the others keep their meaning.
 *
 * test/theme-contrast.spec.ts asserts WCAG AA (4.5:1) for: the brand and status colours as
 * text on cards, the page and their own tonal fill (Vuetify's 12 % tint); white text on the
 * patient band and on the highlight's ink; every clinical token as text on a card; allergy and
 * alert tokens on their own warning surface. A palette change cannot silently drop below that.
 */
const clinical = {
  // Clinical semantics — not status colours. See UCMS Theme Spec.
  'clinical-allergy': '#B42318',
  'clinical-allergy-surface': '#FFE1D9',
  'clinical-alert': '#7A4500',
  'clinical-alert-surface': '#FFE7A3',
  'clinical-vital-normal': '#2E7D32',
  'clinical-vital-abnormal': '#C23C10',
  'clinical-draft': '#5B6B80',
  'clinical-signed': '#1B5E20',
  'clinical-amended': '#5E35B1',
  // The identity tile of the patient screen: navy, white text.
  'clinical-patient-band': '#0F1F3D',
  'clinical-queue-waiting': '#0277BD',
  // Teal on purpose: "in service" must not read as the (navy) brand colour.
  'clinical-queue-inservice': '#11726A',
};

// On the dark surface the light values above would be unreadable as text (the allergy red
// reaches only about 2.3:1). Same meanings, lighter values; the surfaces get dark tints.
const clinicalDark = {
  'clinical-allergy': '#FF8A80',
  'clinical-allergy-surface': '#3A1A18',
  'clinical-alert': '#FFB74D',
  'clinical-alert-surface': '#3A2A10',
  'clinical-vital-normal': '#66BB6A',
  'clinical-vital-abnormal': '#FF8A65',
  'clinical-draft': '#A9B7CA',
  'clinical-signed': '#81C784',
  'clinical-amended': '#B39DDB',
  'clinical-patient-band': '#1B2D52',
  'clinical-queue-waiting': '#4FC3F7',
  'clinical-queue-inservice': '#4DB6AC',
};

// Tinted tiles on the Home dashboard: `tone-<name>` is the ink (icon, figures), `tone-<name>-surface`
// the tile tint. Blue, cyan, green and violet carry ordinary counts and money; amber and red are
// reserved for "needs attention" and "problem". Ink on its tint is asserted in test/theme-contrast.spec.ts.
const tonesLight = {
  'tone-blue': '#17306B',
  'tone-blue-surface': '#DCE6FF',
  'tone-cyan': '#0B4F5A',
  'tone-cyan-surface': '#D3F0F2',
  'tone-green': '#0C4A33',
  'tone-green-surface': '#BFEBD7',
  'tone-violet': '#372A84',
  'tone-violet-surface': '#E6E0FF',
  'tone-amber': '#5A3F00',
  'tone-amber-surface': '#FFE7A3',
  'tone-red': '#7A140D',
  'tone-red-surface': '#FFE1D9',
};
const tonesDark = {
  'tone-blue': '#A9C4FF',
  'tone-blue-surface': '#16233F',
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
    // Navy carries white text and stays readable as text on the grey page and on its own tint.
    primary: '#0F1F3D',
    'on-primary': '#FFFFFF',
    secondary: '#3A4D75',
    success: '#0A6136',
    info: '#0B5FA5',
    warning: '#8F4C00',
    error: '#A8201A',
    background: '#F1F3F8',
    surface: '#FFFFFF',
    'surface-light': '#F6F8FC',
    'on-surface': '#0F1F3D',
    // The one bright accent (sunflower): the current day, one tile, the avatar, the logo mark. Navy ink on it.
    highlight: '#FFD34E',
    'on-highlight': '#0F1F3D',
    // The navigation drawer on narrow screens.
    sidebar: '#FFFFFF',
    ...clinical,
    ...tonesLight,
  },
  variables: {
    'border-color': '#0F1F3D',
    'border-opacity': 0.12,
    'high-emphasis-opacity': 0.92,
    'medium-emphasis-opacity': 0.68,
  },
};

export const ucmsDark: ThemeDefinition = {
  dark: true,
  colors: {
    // In the dark the highlight becomes the brand colour: navy would vanish on the navy page.
    primary: '#FFD34E',
    'on-primary': '#0F1F3D',
    secondary: '#B7C3DD',
    success: '#4CC884',
    info: '#8DB4FF',
    warning: '#FFB74D',
    error: '#FF9B93',
    background: '#0A1226',
    surface: '#121D38',
    'surface-light': '#1A2748',
    'on-surface': '#EEF2FA',
    highlight: '#FFD34E',
    'on-highlight': '#0F1F3D',
    sidebar: '#121D38',
    ...clinicalDark,
    ...tonesDark,
  },
};

export const ucmsThemes = { light: ucmsLight, dark: ucmsDark };
