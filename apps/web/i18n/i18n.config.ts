export default defineI18nConfig(() => ({
  legacy: false,
  fallbackLocale: 'en',
  // G-7: a missing key must be loud in development, not silently fall back.
  missingWarn: true,
  fallbackWarn: false,
}));
