import { describe, it, expect } from 'vitest';
import { fileURLToPath } from 'node:url';
// Loaded with the file, before any test's clock starts: it brings in @playwright/test, which took over 1 s inside a
// test on a busy machine (shyden-labs/ShyTalk#611).
import config from '../end-to-end/merge.config.ts';

/**
 * The browser jobs each keep a blob report, and the web-e2e job merges them (shyden-labs/ShyTalk#586 AC5). The merge
 * writes the same two files the one-suite check read when one job ran every browser: Playwright's JSON report and the
 * shared package's assertion counts, at the repository root's test-results.
 */

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

describe('tests/end-to-end/merge.config.ts', () => {
  it('writes the JSON report and the assertion counts the one-suite check reads, and nothing else', () => {
    expect(config.reporter).toEqual([
      ['list'],
      ['json', { outputFile: `${ROOT}test-results/e2e-report.json` }],
      ['@shyden-labs/playwright-devices/assertion-counter', { outputFile: `${ROOT}test-results/e2e-assertions.json` }],
    ]);
  });
});
