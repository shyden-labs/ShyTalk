import type { ViteUserConfig } from 'vitest/config';
import { UNIT_SETUP } from './tests/setup/files.ts';
import { failOnWarnings } from './tests/setup/warnings.ts';

// The unit suite: tests under tests/unit, 1 s per test and hook, no process or
// connection (tests/setup/unit-refusal.ts). `npm run test:coverage` runs the
// same suite with V8 coverage over every source file (shyden-labs/ShyTalk#258), held to one
// overall threshold (shyden-labs/repo-template#149). A type-only import: `defineConfig` only types the object.
export default {
  plugins: [failOnWarnings],
  test: {
    include: ['tests/unit/**/*.test.ts'],
    globalSetup: ['tests/setup/id-token-keys.ts'],
    setupFiles: UNIT_SETUP,
    testTimeout: 1_000,
    hookTimeout: 1_000,
    coverage: {
      provider: 'v8',
      // Every source file (shyden-labs/ShyTalk#258), so a new folder is measured from its first line; what is left out
      // is named, with its reason, in tests/unit/coverage-scope.test.ts.
      include: ['**/*.{ts,mts,cts,js,mjs,cjs}'],
      exclude: [
        // Test helpers are measured (shyden-labs/ShyTalk#211); the tests themselves, Playwright's configuration and the
        // integration suite, which no unit test runs, are not.
        'tests/unit/**',
        '**/*.{test,spec}.ts',
        'tests/end-to-end/*.config.ts',
        'tests/integration/**',
        // The smoke rehearsal's fixture site: its scripts run in the rehearsal's browser, never in a unit test.
        'tests/fixtures/smoke-site/**',
        '**/*.d.ts',
        'vitest.*.config.ts',
        'eslint.config.js',
        'apps/web/astro.config.mjs',
        '**/node_modules/**',
        '**/dist/**',
        '**/.astro/**',
        'coverage/**',
        '.superpowers/**',
        '**/.wrangler/**',
      ],
      reporter: ['text-summary', 'lcov'],
      thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
    },
  },
} satisfies ViteUserConfig;
