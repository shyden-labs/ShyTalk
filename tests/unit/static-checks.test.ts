import { describe, it, expect } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { withoutCommentLines, withoutYamlComments, withoutYamlQuotes, yamlBlock } from './source-text.ts';
import { E2E_TARGETS } from '../end-to-end/targets.ts';

/**
 * The static checks (issue shyden-labs/repo-template#61): typecheck, lint and format-check run as
 * named steps of CI's required build-and-test job and before every push, with
 * no test suite in the hook. Every text is read with its comments stripped,
 * so a check left only in a comment does not count.
 */

const json = (file: string): unknown => JSON.parse(readFileSync(file, 'utf8'));
const scripts = (json('package.json') as { scripts: Record<string, string> }).scripts;
const lock = json('package-lock.json') as { packages: Record<string, { version?: string }> };
const playwrightVersion = lock.packages['node_modules/playwright']?.version ?? '';
const ci = withoutYamlQuotes(withoutYamlComments(readFileSync('.github/workflows/ci.yml', 'utf8')));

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

/** The docs-only fast path's guard: a step carrying it is skipped for a docs-only change. */
const CODE = 'steps.classify.outputs.scope != docs-only';

describe('package.json', () => {
  it.each([
    ['typecheck', 'tsc --noEmit -p . && tsc --noEmit -p tests/end-to-end && tsc --noEmit -p apps/web/scripts'],
    ['build:web', 'astro build --root apps/web'],
    ['test:e2e', 'playwright test -c tests/end-to-end'],
    ['lint', 'eslint --max-warnings 0 .'],
    ['format:check', 'prettier --check .'],
    ['format', 'prettier --write .'],
    ['prepare', 'git config core.hooksPath .githooks'],
  ])('runs %s as %s', (name, command) => {
    expect(scripts[name]).toBe(command);
  });
});

describe('ci.yml', () => {
  // During the switch to repo-template's CI every merge moves to main (shyden-labs/ShyTalk#638, repo-template
  // docs/adopting.md, "A live web app's switch order" step 2), so CI judges pushes to either branch.
  it('runs on every pull request and on every push to develop or main', () => {
    expect(yamlBlock(ci, 'on')).toBe(['on:', '  pull_request:', '  push:', '    branches: [develop, main]'].join('\n'));
  });

  // The docs-only fast path (scripts/change-scope.ts): the install, audit and format check always run, since
  // Prettier checks non-Markdown files under docs/; typecheck, lint and the unit suite are skipped for docs.
  it('runs the classifier, install, audit, typecheck, lint and format check as steps of build-and-test, before the unit suite', () => {
    expect(steps(yamlBlock(ci, 'build-and-test', '  '))).toEqual([
      { name: 'The default branch is develop or main', run: '|', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: '|', if: '' },
      { name: '', run: '', if: '' },
      {
        name: 'Refuse a merge commit that does not bring in main',
        run: 'node scripts/develop-history.ts $BEFORE $AFTER',
        if: '${{ github.event_name == push && github.ref_name == develop }}',
      },
      { name: 'The branch contains main', run: '|', if: '${{ github.event_name == pull_request }}' },
      {
        name: 'main takes Dependabot security fixes alone',
        run: '|',
        if: '${{ github.event_name == pull_request && github.base_ref == main }}',
      },
      { name: '', run: 'node scripts/change-scope.ts', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      { name: 'Audit', run: 'node scripts/audit.ts', if: '' },
      { name: 'Typecheck', run: 'npm run typecheck', if: CODE },
      { name: 'Lint', run: 'npm run lint', if: CODE },
      { name: 'Format', run: 'npm run format:check', if: '' },
      { name: '', run: 'npm run test:unit', if: CODE },
    ]);
  });

  // A job skipped through needs: reports "skipped", which a required check takes as a pass, so coverage classifies
  // for itself and still reports.
  it('runs the classifier and install in coverage, and skips only the coverage run for docs', () => {
    expect(steps(yamlBlock(ci, 'coverage', '  '))).toEqual([
      { name: '', run: '', if: '' },
      { name: '', run: '|', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: 'node scripts/change-scope.ts', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      { name: '', run: 'npm run test:coverage', if: CODE },
    ]);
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
    expect(step).toMatch(/uses: actions\/upload-artifact@[0-9a-f]{40}/);
    expect(step).toMatch(/^ {10}name: blob-report-\$\{\{ matrix\.browser \}\}$/m);
    expect(step).toMatch(/^ {10}path: blob-report$/m);
    expect(step).toMatch(/^ {10}if-no-files-found: error$/m);
    expect(step).toMatch(/^ {10}retention-days: 1$/m);
  });

  it('runs the end-to-end suite on Chromium, Firefox, WebKit and Edge', () => {
    expect(E2E_TARGETS).toEqual(['chromium', 'firefox', 'webkit', 'msedge']);
  });

  /** The docs-only guard, and only in Edge's own job. */
  const EDGE = `${CODE} && matrix.browser == msedge`;

  it('builds the site and runs the end-to-end suite in each browser job, installing Edge only for Edge, skipping them for docs', () => {
    expect(steps(yamlBlock(ci, 'web-e2e-browser', '  '))).toEqual([
      { name: '', run: '', if: '' },
      // As root, git refuses the runner user's checkout until it is marked safe (shyden-labs/ShyTalk#239).
      { name: '', run: 'git config --global --add safe.directory $GITHUB_WORKSPACE', if: '' },
      { name: '', run: '|', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: 'node scripts/change-scope.ts', if: '' },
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
      { name: 'Build the site', run: 'npm run build:web', if: CODE },
      { name: 'End-to-end', run: '|', if: CODE },
      { name: 'Keep the report of this browser', run: '', if: `\${{ !cancelled() && ${CODE} }}` },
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
      { name: '', run: 'node scripts/change-scope.ts', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      { name: 'Fetch every browser report', run: '', if: CODE },
      {
        name: 'Merge the browser reports',
        run: 'node_modules/.bin/playwright merge-reports --config tests/end-to-end/merge.config.ts blob-report',
        if: CODE,
      },
      {
        name: 'List the tests each browser should run',
        run: 'E2E_DOOR_SECRET=list node_modules/.bin/playwright test -c tests/end-to-end --list --reporter=json > test-results/e2e-list.json',
        if: CODE,
      },
      {
        name: 'One-suite checks over the desktop browsers',
        run: `node_modules/.bin/one-suite --group desktop=${E2E_TARGETS.join(',')} --list test-results/e2e-list.json --report test-results/e2e-report.json --assertions test-results/e2e-assertions.json`,
        if: CODE,
      },
      { name: 'Every browser passed', run: 'test $BROWSERS = success', if: '' },
    ]);
    expect(job).toMatch(/^ {10}BROWSERS: \$\{\{ needs\.web-e2e-browser\.result \}\}$/m);
    const fetch = job.split('- name: Fetch every browser report')[1]?.split('- name:')[0] ?? '';
    expect(fetch).toMatch(/uses: actions\/download-artifact@[0-9a-f]{40}/);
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

  // shyden-labs/ShyTalk#59: the first integration suite, on Cloudflare's local
  // engines (vitest.integration.config.ts); a required check (decision 230).
  it('runs the integration suite in its own job, skipping it for docs', () => {
    expect(steps(yamlBlock(ci, 'integration', '  '))).toEqual([
      { name: '', run: '', if: '' },
      { name: '', run: '|', if: '' },
      { name: '', run: '', if: '' },
      { name: '', run: 'node scripts/change-scope.ts', if: '' },
      { name: '', run: 'node scripts/npm-ci.ts', if: '' },
      { name: 'Integration', run: 'npm run test:integration', if: CODE },
    ]);
  });

  it('fetches the parent commit in the four other jobs, so the classifier can diff it; build-and-test reads the whole history', () => {
    expect(ci.match(/^ {10}fetch-depth: 2$/gm)).toHaveLength(4);
    expect(ci.match(/^ {10}fetch-depth: 0$/gm)).toHaveLength(1);
  });
});

describe('.githooks/pre-push', () => {
  // Issue shyden-labs/repo-template#65: the checks run on each pushed commit, in scripts/pre-push.ts (tested in pre-push.test.ts), never on the working tree.
  it('hands the push, stdin included, to the script that checks each pushed commit, and runs no test suite', () => {
    const commands = withoutCommentLines(readFileSync('.githooks/pre-push', 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(commands.at(-1)).toBe('exec node scripts/pre-push.ts "$@"');
  });

  // Issue shyden-labs/ShyTalk#566, after shyden-labs/repo-template#229 (Shyden 2026-11-29: "only 1 sessions should have
  // access to run these checks at a time ... we mustn't break or skip any checks"): on this Mac the checks wait in the
  // machine-wide queue first, unless the push already holds it; anywhere else the same checks run at once.
  // Issue shyden-labs/ShyTalk#597, after shyden-labs/repo-template#233 (Shyden 2026-11-29): before the queue and any
  // check, the branch must already contain main, where live code and Dependabot's security fixes land.
  it('first merges origin/main into a branch that lacks it and stops for the push again, then waits in the machine-wide queue when this Mac has one and the push does not already hold it, then runs the same checks', () => {
    const commands = withoutCommentLines(readFileSync('.githooks/pre-push', 'utf8'))
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(commands).toEqual([
      'set -euo pipefail',
      'git fetch --quiet origin main',
      'if ! git merge-base --is-ancestor origin/main HEAD; then',
      // Issue shyden-labs/repo-template#236 (Shyden 2026-12-06): every branch takes main in itself, by a merge, never a rebase.
      '  if ! git merge --no-edit origin/main; then',
      '    echo "pre-push: merging origin/main into this branch stopped (git names why above). Resolve it, commit, then push again; nothing was pushed and no check has run." >&2',
      '    exit 1',
      '  fi',
      '  echo "pre-push: merged origin/main into this branch as $(git rev-parse --short HEAD). Push again so every check runs on it; nothing was pushed." >&2',
      '  exit 1',
      'fi',
      'lock="$HOME/.claude/scripts/test-lock.zsh"',
      'if [ -z "${TEST_LOCK_HELD:-}" ] && [ -f "$lock" ]; then',
      '  exec zsh -f -c \'source "$1" heavy "pre-push ${PWD:t}" terminal || exit $?; shift; exec node scripts/pre-push.ts "$@"\' zsh "$lock" "$@"',
      'fi',
      'exec node scripts/pre-push.ts "$@"',
    ]);
  });

  it('is executable, so git runs it', () => {
    expect(statSync('.githooks/pre-push').mode & 0o111).toBe(0o111);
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

// Issue shyden-labs/repo-template#236 (Shyden 2026-12-06): every branch takes main in, and branch protection enforces it.
// build-and-test is already a required check, so a pull request whose branch lacks main cannot merge.
describe('the branch contains main', () => {
  it('fails a pull request whose branch lacks origin/main, naming the fix', () => {
    expect(yamlBlock(ci, 'build-and-test', '  ')).toContain(
      withoutYamlQuotes(
        [
          '      - name: The branch contains main',
          "        if: ${{ github.event_name == 'pull_request' }}",
          '        env:',
          '          HEAD_SHA: ${{ github.event.pull_request.head.sha }}',
          '        run: |',
          '          git fetch --quiet origin main',
          '          if ! git merge-base --is-ancestor origin/main "$HEAD_SHA"; then',
          '            echo "::error title=The branch lacks main::Run git merge origin/main on this branch and push again; every branch takes main in (shyden-labs/repo-template#236)."',
          '            exit 1',
          '          fi',
        ].join('\n'),
      ),
    );
  });

  it('reads the whole history in build-and-test, so ancestry and each merge on develop can be judged', () => {
    expect(yamlBlock(ci, 'build-and-test', '  ')).toContain(
      ['      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', '        with:', '          fetch-depth: 0'].join('\n'),
    );
  });
});

// shyden-labs/repo-template#232 security review: with the release cut gone, main's only pull requests
// are Dependabot's security fixes (process step 10); anything else reaches main by a release.
describe('pull requests into main', () => {
  it("fails any pull request into main that is not one of Dependabot's", () => {
    expect(yamlBlock(ci, 'build-and-test', '  ')).toContain(
      withoutYamlQuotes(
        [
          '      - name: main takes Dependabot security fixes alone',
          "        if: ${{ github.event_name == 'pull_request' && github.base_ref == 'main' }}",
          '        env:',
          '          AUTHOR: ${{ github.event.pull_request.user.login }}',
          '        run: |',
          '          if [ "$AUTHOR" != "dependabot[bot]" ]; then',
          '            echo "::error title=Not a way into main::main takes pull requests from Dependabot alone; everything else reaches main by a release, a tag on develop that the App fast-forwards main to. This one is by $AUTHOR (shyden-labs/repo-template#232)."',
          '            exit 1',
          '          fi',
        ].join('\n'),
      ),
    );
  });
});
