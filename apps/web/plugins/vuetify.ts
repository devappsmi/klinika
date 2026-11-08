import 'vuetify/styles';
import { createVuetify } from 'vuetify';
import { aliases, mdi } from 'vuetify/iconsets/mdi';
import { initialColorMode } from '~/theme/color-mode';
import { ucmsThemes } from '~/theme/ucms-theme';

// One look for every text-entry control: soft outlined field, 14 px corners. Selects and text
// areas used Vuetify's filled default before, which sat oddly next to the text fields.
const field = { variant: 'outlined', density: 'comfortable', rounded: 'lg' } as const;

export default defineNuxtPlugin((nuxtApp) => {
  const vuetify = createVuetify({
    icons: { defaultSet: 'mdi', aliases, sets: { mdi } },
    theme: {
      // SPA only (ssr: false), so the stored choice or the system setting is known here.
      defaultTheme: initialColorMode(),
      themes: ucmsThemes,
    },
    defaults: {
      VCard: { rounded: 'xl', border: true },
      VBtn: { rounded: 'pill', elevation: 0 },
      // A tab is a button underneath: without this it inherits the pill. The patient band asks for pills itself.
      VTab: { rounded: 0 },
      VTextField: field,
      VTextarea: field,
      VSelect: field,
      VAutocomplete: field,
      VCombobox: field,
    },
  });
  nuxtApp.vueApp.use(vuetify);
});
