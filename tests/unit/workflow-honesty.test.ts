import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { swallowed, tokenGated } from './workflow-honesty.ts';

/**
 * A check is green only if it ran and passed (Shyden 2026-10-18: "don't pass
 * if it doesn't run"; issue shyden-labs/repo-template#27). No workflow swallows a failure, and no step runs
 * only when the SonarCloud token is missing. Each form is planted below and watched red.
 */

const WORKFLOWS = '.github/workflows';
const files = readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f))
  .sort();
const read = (f: string) => readFileSync(`${WORKFLOWS}/${f}`, 'utf8');

describe('every workflow', () => {
  it('is judged', () => {
    expect(files).toEqual([
      'deploy-dev.yml',
      'deploy-prod.yml',
      'deploy-test.yml',
      'dev-tail.yml',
      'door-count-trigger.yml',
      'door-count.yml',
      'pull-request.yml',
      'smoke.yml',
      'web-e2e.yml',
    ]);
  });

  // #242 (SonarCloud githubactions:S8543, S6505): `npx <tool>` fetches a release from the registry when the
  // installed one is missing; a workflow runs the lockfile's installed binary or fails.
  it.each(files)('%s runs no tool through npx', (file) => {
    expect(
      read(file)
        .split('\n')
        .filter((line) => /\bnpx\b/.test(line) && !/^\s*#/.test(line)),
    ).toEqual([]);
  });

  it.each(files)('%s swallows no failure and gates no step on the token', (file) => {
    expect([...swallowed(file, read(file)), ...tokenGated(file, read(file))]).toEqual([]);
  });
});

describe('the checks', () => {
  it.each([
    ['|| true on a test command', '      - run: npm run test:coverage || true'],
    ['|| exit 0 on a scan', '        run: sonar-scanner || exit 0'],
    ['|| : on a step', '        run: npm test || :'],
    ['continue-on-error', '        continue-on-error: true'],
  ])('names %s', (_kind, line) => {
    expect(swallowed('w.yml', `steps:\n${line}\n`)).toEqual([`w.yml:2 swallows a failure: ${line.trim()}`]);
  });

  it('reads a comment naming || true as nothing', () => {
    expect(swallowed('w.yml', 'steps:\n  # never write || true here\n')).toEqual([]);
  });

  it('names a step that runs only on an empty token', () => {
    expect(tokenGated('w.yml', "steps:\n      - if: env.SONAR_TOKEN == ''\n        run: echo skipped\n")).toEqual([
      "w.yml:2 gates a step on the token: - if: env.SONAR_TOKEN == ''",
    ]);
  });
});
