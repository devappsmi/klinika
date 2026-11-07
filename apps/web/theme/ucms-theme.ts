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
 * Contrast of the brand pairs (primary / on-primary, text on surface) is asserted in
 * test/theme-contrast.spec.ts, so a palette change cannot silently drop below 4.5:1.
 */
const clinical = {
  // Clinical semantics — not status colours. See UCMS Theme Spec.
  'clinical-allergy': '#B3261E',
  'clinical-allergy-surface': '#FDECEA',
  'clinical-alert': '#C77700',
  'clinical-alert-surface': '#FFF4E0',
  'clinical-vital-normal': '#2E7D32',
  'clinical-vital-abnormal': '#D84315',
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
  'clinical-patient-band': '#2A2748',
  'clinical-queue-waiting': '#4FC3F7',
  'clinical-queue-inservice': '#4DB6AC',
};

export const ucmsLight: ThemeDefinition = {
  dark: false,
  colors: {
    primary: '#5F4AFE',
    'on-primary': '#FFFFFF',
    secondary: '#5A5965',
    success: '#1B7F46',
    info: '#0277BD',
    warning: '#C77700',
    error: '#B3261E',
    background: '#F4F4F7',
    surface: '#FFFFFF',
    'surface-light': '#F6F6F9',
    'on-surface': '#191822',
    ...clinical,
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
    primary: '#8B7BFF',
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
  },
};

export const ucmsThemes = { light: ucmsLight, dark: ucmsDark };
