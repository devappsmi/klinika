import vuetify, { transformAssetUrls } from 'vite-plugin-vuetify';

/**
 * ADR-002: Vue 3 + Nuxt 4 + Vuetify 4. SPA only (ssr: false) — OD-19 decided that NestJS owns
 * the whole API, so Nitro renders nothing and holds no data path (one place for BR-030).
 *
 * OD-20: the Sneat free template is layered on top of this config (its @core/@layouts
 * folders + the 5 SCSS fixes documented in ADR-002). `srcDir: '.'` keeps Nuxt 3 layout
 * so Sneat's folder structure drops in unchanged.
 */
export default defineNuxtConfig({
  compatibilityDate: '2026-10-01',
  ssr: false,
  srcDir: '.',
  devtools: { enabled: true },

  app: {
    head: {
      title: 'UCMS',
      meta: [{ name: 'viewport', content: 'width=device-width, initial-scale=1' }],
    },
  },

  runtimeConfig: {
    public: {
      apiBase: process.env.NUXT_PUBLIC_API_BASE ?? 'http://localhost:3001',
    },
  },

  modules: [
    '@nuxtjs/i18n',
    '@vite-pwa/nuxt',
    (_options, nuxt) => {
      nuxt.hooks.hook('vite:extendConfig', (config) => {
        // @ts-expect-error vite plugin typing mismatch across nuxt/vite versions
        config.plugins.push(vuetify({ autoImport: true, styles: { configFile: 'assets/styles/vuetify-settings.scss' } }));
      });
    },
  ],

  build: { transpile: ['vuetify'] },

  vite: {
    vue: { template: { transformAssetUrls } },
    ssr: { noExternal: ['vuetify'] },
  },

  css: ['@fontsource-variable/dm-sans/index.css', '@fontsource-variable/inter/index.css', '@mdi/font/css/materialdesignicons.css', '~/assets/styles/main.scss'],

  // FR-LOC-001 / G-7: every UI string lives in i18n/locales/*.json. pseudo.json is GENERATED
  // from en.json by scripts/gen-pseudo.mjs (pre-dev/build/test) and bundled like a real locale.
  i18n: {
    strategy: 'no_prefix',
    defaultLocale: 'en',
    locales: [
      { code: 'en', language: 'en', name: 'English', file: 'en.json', dir: 'ltr' },
      { code: 'pseudo', language: 'en-XA', name: 'Pseudo-locale', file: 'pseudo.json', dir: 'ltr' },
    ],
    detectBrowserLanguage: false,
  },

  // FR-CLD-011 (conditional on OD-15): PWA shell. Only the app shell is cached today;
  // read-only clinical cache is WS-9 and lands only if OD-15 = option B.
  pwa: {
    registerType: 'autoUpdate',
    manifest: {
      name: 'UCMS',
      short_name: 'UCMS',
      theme_color: '#1759b8',
      background_color: '#e8f3ff',
      display: 'standalone',
      icons: [],
    },
    workbox: {
      navigateFallback: '/',
      globPatterns: ['**/*.{js,css,html,woff2}'],
    },
    devOptions: { enabled: false },
  },

  typescript: { strict: true, typeCheck: false },
});
