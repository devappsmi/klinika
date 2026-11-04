import type { ThemeDefinition } from 'vuetify';

/**
 * UCMS theme tokens (ADR-002 §6). Primary = rgb(17,114,106) = #11726A, the value verified
 * on the Sneat template (`--v-theme-primary`). When the Sneat `plugins/vuetify/theme.ts`
 * drop-in replaces this file, keep the 12 clinical tokens below — screens reference them
 * by name and they must not depend on the component library (ADR-002 §5).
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
  'clinical-patient-band': '#E6F2F1',
  'clinical-queue-waiting': '#0277BD',
  'clinical-queue-inservice': '#11726A',
};

export const ucmsLight: ThemeDefinition = {
  dark: false,
  colors: {
    primary: '#11726A',
    'on-primary': '#FFFFFF',
    secondary: '#5E6A75',
    success: '#2E7D32',
    info: '#0277BD',
    warning: '#C77700',
    error: '#B3261E',
    background: '#F4F5FA',
    surface: '#FFFFFF',
    'on-surface': '#1F2430',
    ...clinical,
  },
  variables: {
    'border-color': '#1F2430',
    'border-opacity': 0.12,
    'high-emphasis-opacity': 0.9,
    'medium-emphasis-opacity': 0.68,
  },
};

export const ucmsDark: ThemeDefinition = {
  dark: true,
  colors: {
    primary: '#4FB3A8',
    'on-primary': '#00201D',
    secondary: '#A9B4BF',
    success: '#66BB6A',
    info: '#4FC3F7',
    warning: '#FFB74D',
    error: '#EF9A9A',
    background: '#161A22',
    surface: '#1E232D',
    'on-surface': '#E6E8EE',
    ...clinical,
    'clinical-allergy-surface': '#3A1A18',
    'clinical-alert-surface': '#3A2A10',
    'clinical-patient-band': '#17302E',
  },
};

export const ucmsThemes = { light: ucmsLight, dark: ucmsDark };
