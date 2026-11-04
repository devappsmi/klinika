import { defineConfig } from 'vitest/config';

// Plain vitest (no Nuxt runtime): pure modules and source-scanning checks only.
// Component tests arrive with @nuxt/test-utils once there are real screens (WS-2+).
export default defineConfig({
  test: {
    include: ['test/**/*.spec.ts'],
    environment: 'node',
  },
});
