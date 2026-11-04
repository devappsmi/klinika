import 'vuetify/styles';
import { createVuetify } from 'vuetify';
import { aliases, mdi } from 'vuetify/iconsets/mdi';
import { ucmsThemes } from '~/theme/ucms-theme';

export default defineNuxtPlugin((nuxtApp) => {
  const vuetify = createVuetify({
    icons: { defaultSet: 'mdi', aliases, sets: { mdi } },
    theme: {
      defaultTheme: 'light',
      themes: ucmsThemes,
    },
    defaults: {
      VCard: { rounded: 'lg' },
      VBtn: { rounded: 'lg' },
      VTextField: { variant: 'outlined', density: 'comfortable' },
    },
  });
  nuxtApp.vueApp.use(vuetify);
});
