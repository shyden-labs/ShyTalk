/**
 * The merge of the browser jobs' blob reports (shyden-labs/ShyTalk#586 AC5): `playwright merge-reports --config
 * tests/end-to-end/merge.config.ts blob-report` in CI's web-e2e job. It writes what the one-suite check reads when one
 * job ran every browser: Playwright's JSON report and the shared package's assertion counts, replayed from each
 * browser's own steps. Playwright resolves a relative outputFile from this config's folder, so each is absolute.
 */
import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

export default defineConfig({
  reporter: [
    ['list'],
    ['json', { outputFile: `${ROOT}test-results/e2e-report.json` }],
    ['@shyden-labs/playwright-devices/assertion-counter', { outputFile: `${ROOT}test-results/e2e-assertions.json` }],
  ],
});
