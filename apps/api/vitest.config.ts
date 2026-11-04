import { defineConfig } from 'vitest/config';

// Note: esbuild (used by vitest and tsx) does not emit decorator metadata, so NestJS
// constructor injection in this codebase is always explicit via @Inject(Token).
// See apps/api/README.md "Conventions".
export default defineConfig({
  test: {
    include: ['src/**/*.spec.ts', 'test/**/*.spec.ts'],
    // Isolation tests share one PostgreSQL database; run files serially so the
    // schema reset in globalSetup is not raced.
    fileParallelism: false,
    globalSetup: ['./test/support/global-setup.ts'],
    setupFiles: ['./test/support/setup-env.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    reporters: ['default'],
  },
});
