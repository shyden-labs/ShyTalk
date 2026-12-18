import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutYamlComments } from './source-text.ts';

/**
 * Nothing before a merge is called a smoke (shyden-labs/ShyTalk#587 AC4, #586 AC1; Shyden 2026-11-30: "smoke tests
 * are meant to ensure a successful deploy. not a pre-merge check"). A smoke is the few checks after a deploy
 * (.github/workflows/smoke.yml); the pre-merge suites are end-to-end, integration or unit, and so is the phone run,
 * which runs the same end-to-end suite.
 */

const WORKFLOWS = '.github/workflows';
const SMOKE = /smoke/i;

/**
 * The workflows a pull request runs, read without their comments, but the deploys and the smoke itself: a deploy's
 * pull-request rehearsal runs the real after-deploy smoke against a fixture site.
 */
const preMerge = readdirSync(WORKFLOWS)
  .filter((f) => /\.ya?ml$/.test(f) && !/^(?:deploy-|smoke\.)/.test(f))
  .map((f) => ({ file: f, text: withoutYamlComments(readFileSync(join(WORKFLOWS, f), 'utf8')) }))
  .filter(({ text }) => /^\s*pull_request:/m.test(text) || /^on:.*\bpull_request\b/m.test(text));

/** Every file under a folder, as paths from the repository root. */
function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesUnder(join(dir, entry.name)) : [join(dir, entry.name)],
  );
}

describe('nothing before a merge is called a smoke', () => {
  it('reads the workflows a pull request runs', () => {
    expect(preMerge.map(({ file }) => file)).toEqual(['pull-request.yml', 'web-e2e.yml']);
  });

  it.each(preMerge.map(({ file, text }) => [file, text]))('%s names no smoke outside its comments', (file, text) => {
    const lines = text.split('\n').flatMap((line, i) => (SMOKE.test(line) ? [`${file}:${String(i + 1)} ${line.trim()}`] : []));
    expect(lines).toEqual([]);
  });

  it('package.json has no smoke script, and no script runs one before a merge', () => {
    const { scripts } = JSON.parse(readFileSync('package.json', 'utf8')) as { scripts: Record<string, string> };
    const named = Object.entries(scripts).flatMap(([name, command]) =>
      SMOKE.test(name) || SMOKE.test(command) ? [`${name}: ${command}`] : [],
    );
    expect(named).toEqual([]);
  });

  it('the end-to-end suite lives in tests/end-to-end, and no tests/smoke folder is left', () => {
    expect({ endToEnd: existsSync('tests/end-to-end/playwright.config.ts'), smoke: existsSync('tests/smoke') }).toEqual({
      endToEnd: true,
      smoke: false,
    });
  });

  it.each(['tests/end-to-end', 'tests/phones', 'tests/integration', 'tests/support'])(
    'no file under %s says smoke, in its name or its text',
    (dir) => {
      const found = existsSync(dir)
        ? filesUnder(dir).filter((path) => SMOKE.test(path) || SMOKE.test(readFileSync(path, 'utf8')))
        : [`${dir} is missing`];
      expect(found).toEqual([]);
    },
  );
});
