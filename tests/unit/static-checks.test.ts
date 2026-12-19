import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutYamlComments, withoutYamlQuotes, yamlBlock } from './source-text.ts';
import { E2E_TARGETS } from '../end-to-end/targets.ts';

/**
 * The npm scripts repo-template's checks call (its docs/adopting.md, "The script contract"; shyden-labs/ShyTalk#638),
 * the website's end-to-end workflow, and the settings the static checks run under. Every workflow is read with its
 * comments stripped, so a check left only in a comment does not count.
 */

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const scripts = (json('package.json') as { scripts: Record<string, string> }).scripts;
const lock = json('package-lock.json') as { packages: Record<string, { version?: string }> };
const playwrightVersion = lock.packages['node_modules/playwright']?.version ?? '';
const ci = withoutYamlQuotes(withoutYamlComments(readFileSync('.github/workflows/web-e2e.yml', 'utf8')));

/** Each step of a job as its name and run line ('' where it has none). */
const steps = (job: string) =>
  job
    .split(/\n(?= {6}- )/)
    .slice(1)
    .map((step) => ({
      name: /^ {6}(?:- | {2})name: (.*)/m.exec(step)?.[1] ?? '',
      run: /^ {6}(?:- | {2})run: (.*)/m.exec(step)?.[1] ?? '',
      if: /^ {6}(?:- | {2})if: (.*)/m.exec(step)?.[1] ?? '',
    }));

describe('package.json', () => {
  it.each([
    ['typecheck', 'tsc --noEmit -p . && tsc --noEmit -p tests/end-to-end && tsc --noEmit -p apps/web/scripts'],
    // Built for dev, the one environment a pull request may show.
    ['build', 'SITE_ENVIRONMENT=dev npm run build:web'],
    ['build:web', 'astro build --root apps/web'],
    ['test:e2e', 'playwright test -c tests/end-to-end'],
    ['lint', 'eslint --max-warnings 0 .'],
    ['format:check', 'prettier --check .'],
    ['format', 'prettier --write .'],
    ['prepare', 'husky'],
  ])('runs %s as %s', (name, command) => {
    expect(scripts[name]).toBe(command);
  });
});

describe('the commit hook', () => {
  it('formats every staged file and lints every staged code file, allowing no warning', () => {
    expect((json('package.json') as Record<string, unknown>)['lint-staged']).toEqual({
      '*': 'prettier --write --ignore-unknown',
      '*.{ts,mts,cts,js,mjs,cjs}': 'eslint --max-warnings 0',
    });
    expect(readFileSync('.husky/pre-commit', 'utf8').trimEnd().split('\n').at(-1)).toBe('exec npx lint-staged --concurrent false');
  });
});

describe('web-e2e.yml', () => {
  // Only main's cache is shared with every later pull request, and the production gate reads the result on the
  // commit a release tags (shyden-labs/ShyTalk#638).
  it('runs on every pull request and on every push to main', () => {
    expect(yamlBlock(ci, 'on', '')).toBe('on:\n  pull_request:\n  push:\n    branches: [main]');
  });

  // shyden-labs/ShyTalk#109: every target the site supports runs the same suite, and their totals are compared.
  // shyden-labs/ShyTalk#586 AC5: each browser runs in its own job at once, so the verdict waits on the slowest browser,
  // not on all four in turn; a last job named web-e2e merges their reports and makes the one-suite checks.
  it('runs one web-e2e job per browser, each building the site for dev and checking its preview addresses (shyden-labs/ShyTalk#198)', () => {
    expect(yamlBlock(ci, 'web-e2e-browser', '  ').split('\n').slice(0, 14)).toEqual([
      '  web-e2e-browser:',
      '    name: web-e2e (${{ matrix.browser }})',
      // Read-only, so it may restore Edge from the cache (shyden-labs/ShyTalk#375).
      '    permissions:',
      '      contents: read',
      '    runs-on: ubuntu-26.04',
      '    timeout-minutes: 15',
      // Every browser runs to its end even when another fails, so each failure is named in one run.
      '    strategy:',
      '      fail-fast: false',
      '      matrix:',
      `        browser: [${E2E_TARGETS.join(', ')}]`,
      '    container:',
      expect.stringMatching(
        new RegExp(
          `^ {6}image: mcr\\.microsoft\\.com/playwright:v${playwrightVersion.replaceAll('.', '\\.')}-resolute@sha256:[0-9a-f]{64}$`,
        ),
      ),
      '    env:',
      '      SITE_ENVIRONMENT: dev',
    ]);
  });

  // shyden-labs/ShyTalk#281: the browsers and their system libraries come in Microsoft's image for the exact Playwright
  // in the lockfile, so no run waits on the runner's apt mirror.
  it('runs each browser in the Playwright image of the lockfile’s Playwright version', () => {
    expect(playwrightVersion).toMatch(/^\d+\.\d+\.\d+$/);
    // Pinned by digest as well as tag (global rule 2026-11-26: a container image cannot be cached by a step, so it is
    // pinned by digest; shyden-labs/ShyTalk#375). A Playwright bump moves both, read from the registry.
    expect(yamlBlock(ci, 'web-e2e-browser', '  ')).toMatch(
      new RegExp(`image: mcr\\.microsoft\\.com/playwright:v${playwrightVersion.replaceAll('.', '\\.')}-resolute@sha256:[0-9a-f]{64}\\n`),
    );
  });

  /** The text of one step of the per-browser job, found by its name. */
  const browserStep = (name: string): string =>
    yamlBlock(ci, 'web-e2e-browser', '  ')
      .split(/\n(?= {6}- )/)
      .find((step) => step.includes(`name: ${name}`)) ?? '';

  // shyden-labs/ShyTalk#239: the desktop browsers and the one-suite checks come from the shared package
  // @shyden-labs/playwright-devices; Edge is not in Microsoft's image, so it is installed per run.
  // Root (for Edge's install) with the runner's HOME, which belongs to another user, stops Firefox from launching; the
  // runner sets HOME for every step after the container's own env, so the end-to-end suite step gives root its own.
  it('gives the end-to-end suite step root’s own HOME, so Firefox launches as root', () => {
    expect(browserStep('End-to-end')).toMatch(/^ {8}env:\n(?: {10}.*\n)* {10}HOME: \/root$/m);
  });

  it('runs only its own browser, keeping a blob report named for it for the merge', () => {
    const step = browserStep('End-to-end');
    expect(step).toMatch(/^ {10}BROWSER: \$\{\{ matrix\.browser \}\}$/m);
    // Resolved from the repository root, where the upload reads it; by default Playwright writes beside the config.
    expect(step).toMatch(/^ {10}PLAYWRIGHT_BLOB_OUTPUT_DIR: blob-report$/m);
    expect(step).toMatch(/^ {10}PLAYWRIGHT_BLOB_OUTPUT_NAME: report-\$\{\{ matrix\.browser \}\}\.zip$/m);
    // Playwright itself, not npm, so the install-script guard reads no variable after npm.
    expect(step).toMatch(/^ {10}node_modules\/\.bin\/playwright test -c tests\/end-to-end --project=\$BROWSER --reporter=list,blob$/m);
  });

  it('hands its report to the merge as an artifact named for its browser, failing when there is none', () => {
    const step = browserStep('Keep the report of this browser');
    expect(step).toMatch(/uses: actions\/upload-artifact@v\d/);
    expect(step).toMatch(/^ {10}name: blob-report-\$\{\{ matrix\.browser \}\}$/m);
    expect(step).toMatch(/^ {10}path: blob-report$/m);
    expect(step).toMatch(/^ {10}if-no-files-found: error$/m);
    expect(step).toMatch(/^ {10}retention-days: 1$/m);
  });

  it('runs the end-to-end suite on Chromium, Firefox, WebKit and Edge', () => {
    expect(E2E_TARGETS).toEqual(['chromium', 'firefox', 'webkit', 'msedge']);
  });

  /** Only in Edge's own job. */
  const EDGE = 'matrix.browser == msedge';

  it('builds the site and runs the end-to-end suite in each browser job, installing Edge only for Edge', () => {
    expect(steps(yamlBlock(ci, 'web-e2e-browser', '  '))).toEqual([
      { name: '', run: '', if: '' },
      // As root, git refuses the runner user's checkout until it is marked safe (shyden-labs/ShyTalk#239).
      { name: '', run: 'git config --global --add safe.directory $GITHUB_WORKSPACE', if: '' },
      { name: '', run: '|', if: '' },
      // Node from the cache, so a slow download of it cannot use up the job (shyden-labs/ShyTalk#667).
      { name: 'Keep Node in the cache', run: '', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      // Edge and its OS packages come from the cache, and the install names its last download if it stalls
      // (shyden-labs/ShyTalk#375; the steps are checked in ci-download-cache.test.ts).
      { name: 'Keep apts downloads in the Edge cache folder', run: '|', if: EDGE },
      { name: 'Read the Ubuntu security lists from the Azure mirror', run: '|', if: EDGE },
      { name: 'Restore the Edge download', run: '', if: EDGE },
      { name: 'Install Microsoft Edge', run: '|', if: EDGE },
      { name: 'Read the installed Edge version and drop older downloads', run: '|', if: EDGE },
      {
        name: 'Save the Edge download for later runs',
        run: '',
        if: `${EDGE} && steps.edge-cache.outputs.cache-matched-key != format(msedge-debs-{0}, steps.edge.outputs.version)`,
      },
      { name: 'Build the site', run: 'npm run build:web', if: '' },
      { name: 'End-to-end', run: '|', if: '' },
      { name: 'Keep the report of this browser', run: '', if: '${{ !cancelled() }}' },
    ]);
  });

  // The required check keeps the name web-e2e: one job waiting on every browser, so a failed browser fails it.
  it('merges the browser reports in web-e2e and checks they are one suite, failing when any browser failed', () => {
    const job = yamlBlock(ci, 'web-e2e', '  ');
    expect(job.split('\n').slice(0, 7)).toEqual([
      '  web-e2e:',
      '    needs: web-e2e-browser',
      // Run after a failed browser too, so the totals always print.
      '    if: ${{ !cancelled() }}',
      '    permissions:',
      '      contents: read',
      '    runs-on: ubuntu-26.04',
      '    timeout-minutes: 10',
    ]);
    expect(steps(job)).toEqual([
      { name: '', run: '', if: '' },
      { name: '', run: '|', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      { name: 'Fetch every browser report', run: '', if: '' },
      {
        name: 'Merge the browser reports',
        run: 'node_modules/.bin/playwright merge-reports --config tests/end-to-end/merge.config.ts blob-report',
        if: '',
      },
      {
        name: 'List the tests each browser should run',
        run: 'E2E_DOOR_SECRET=list node_modules/.bin/playwright test -c tests/end-to-end --list --reporter=json > test-results/e2e-list.json',
        if: '',
      },
      {
        name: 'One-suite checks over the desktop browsers',
        run: `node_modules/.bin/one-suite --group desktop=${E2E_TARGETS.join(',')} --list test-results/e2e-list.json --report test-results/e2e-report.json --assertions test-results/e2e-assertions.json`,
        if: '',
      },
      { name: 'Every browser passed', run: 'test $BROWSERS = success', if: '' },
    ]);
    expect(job).toMatch(/^ {10}BROWSERS: \$\{\{ needs\.web-e2e-browser\.result \}\}$/m);
    const fetch = job.split('- name: Fetch every browser report')[1]?.split('- name:')[0] ?? '';
    expect(fetch).toMatch(/uses: actions\/download-artifact@v\d/);
    expect(fetch).toMatch(/^ {10}pattern: blob-report-\*$/m);
    expect(fetch).toMatch(/^ {10}merge-multiple: true$/m);
    expect(fetch).toMatch(/^ {10}path: blob-report$/m);
  });

  // shyden-labs/ShyTalk#567: security.ubuntu.com hung for 60 s a try on three runs, stalling the Edge install;
  // the Azure mirror the other Ubuntu lists use carries the same security pocket.
  it('reads the Ubuntu security lists from the Azure mirror, failing by name when no list names security.ubuntu.com', () => {
    const run = ci.split('- name: Read the Ubuntu security lists from the Azure mirror')[1]?.split('- name:')[0] ?? '';
    expect(run).toContain('sed -i -E s#[a-z]+://security\\.ubuntu\\.com/ubuntu#https://azure.archive.ubuntu.com/ubuntu#g');
    expect(run).not.toContain('http://');
    expect(run).toContain('::error::no apt list names security.ubuntu.com');
    expect(run).toMatch(/! grep -rq security\.ubuntu\.com \/etc\/apt\/sources\.list \/etc\/apt\/sources\.list\.d/);
  });
});

describe('tsconfig.json', () => {
  it('checks every .ts and .js file under the strict settings, emitting nothing', () => {
    const { compilerOptions: o, include } = json('tsconfig.json') as { compilerOptions: Record<string, unknown>; include: string[] };
    expect({
      include,
      strict: o.strict,
      noUncheckedIndexedAccess: o.noUncheckedIndexedAccess,
      exactOptionalPropertyTypes: o.exactOptionalPropertyTypes,
      checkJs: o.checkJs,
      noEmit: o.noEmit,
      erasableSyntaxOnly: o.erasableSyntaxOnly,
      module: o.module,
    }).toEqual({
      include: ['**/*.ts', '**/*.js'],
      strict: true,
      noUncheckedIndexedAccess: true,
      exactOptionalPropertyTypes: true,
      checkJs: true,
      noEmit: true,
      erasableSyntaxOnly: true,
      module: 'nodenext',
    });
  });
});

describe('.prettierrc.json', () => {
  it('formats at the measured width, 140, with single quotes', () => {
    expect(json('.prettierrc.json')).toEqual({ printWidth: 140, singleQuote: true });
  });
});
