import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { E2E_RUN_LIMIT_MINUTES, E2E_SETUP_AND_REPORT_MINUTES } from '../end-to-end/run-limit.ts';

/**
 * An end-to-end run that hangs stops itself before CI's job limit and names the test it was on
 * (shyden-labs/ShyTalk#770): on PR #769 a Firefox run hung until the job's 15 minute limit cancelled it, and the
 * cancelled job kept no report. Playwright's own `globalTimeout` ends the run as a failure, which still prints the
 * interrupted tests and lets the report step run, so it must fall due before the job's limit, with room for the
 * steps around it (measured 2026-12-30: about a minute before the suite, a second after it).
 */

interface Workflow {
  jobs: Record<string, { 'timeout-minutes'?: number }>;
}

const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as Workflow;
const jobLimit = ci.jobs['web-e2e-browser']?.['timeout-minutes'];

// Loaded while the file is collected, not inside a test: the config's import graph took 569 ms on CI, over half of a
// unit test's 1 s limit (shyden-labs/ShyTalk#772).
process.env.E2E_DOOR_SECRET ??= 'unit-test-door-secret';
const { default: e2eConfig } = await import('../end-to-end/playwright.config.ts');

describe('the end-to-end run limit', () => {
  it('falls due before each browser job is cancelled, leaving room for setup and the report', () => {
    expect(jobLimit).toBeTypeOf('number');
    expect(E2E_RUN_LIMIT_MINUTES + E2E_SETUP_AND_REPORT_MINUTES).toBeLessThanOrEqual(jobLimit ?? 0);
  });

  it('leaves the slowest measured browser (7 minutes, 2026-12-30) room to finish', () => {
    expect(E2E_RUN_LIMIT_MINUTES).toBeGreaterThanOrEqual(9);
  });

  it('is the global timeout the end-to-end config sets', () => {
    expect(e2eConfig.globalTimeout).toBe(E2E_RUN_LIMIT_MINUTES * 60_000);
  });
});
