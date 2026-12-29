import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutPinnedShas, withoutYamlComments, withoutYamlQuotes, yamlBlock } from './source-text.ts';
import { jobsOf } from './workflow-honesty.ts';

/**
 * ShyTalk's production deploy (shyden-labs/ShyTalk#597 AC2, AC3, from shyden-labs/repo-template#235; Shyden 2026-11-29, global CLAUDE.md
 * "One release process, every project"): started by hand with a tag, it first fails naming each
 * missing or red check on the tag's commit; only when every one is green does it reach the
 * `production` environment, whose only reviewer is ShydenMcM. After the deploy, main
 * fast-forwards to the tag with the project's App and the release is marked latest. Every pull
 * request, and a hand-started rehearsal, runs the same lines in `production-rehearsal`, which
 * holds nothing. Read from comment-stripped, quote-free text, so a comment cannot stand in for a
 * line.
 */

const read = () => withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync('.github/workflows/deploy-prod.yml', 'utf8'))));
const jobs = () => jobsOf(read());
/** Expected text, read the same way: no quotes. */
const lines = (...each: string[]) => withoutYamlQuotes(each.join('\n'));
const stepsOf = (job: string): string[] => job.split(/^(?= {6}- )/m).slice(1);
const stepNamed = (job: string, name: string) =>
  (stepsOf(jobs()[job] ?? '').find((step) => step.includes(`name: ${withoutYamlQuotes(name)}\n`)) ?? '').trimEnd();
const REHEARSAL = '${{ github.event_name == pull_request || inputs.rehearsal }}';
/** A step's run block, from `run: |` to its end. */
const runOf = (step: string) => step.slice(step.indexOf('        run: |'));
/** deploy-test.yml's step of that name, read the same way. */
const testStep = (name: string) =>
  (
    stepsOf(
      jobsOf(withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync('.github/workflows/deploy-test.yml', 'utf8')))))[
        'deploy-test'
      ] ?? '',
    ).find((step) => step.includes(`name: ${name}\n`)) ?? ''
  ).trimEnd();
/** Every secret production reads, in .github/release-secrets.json's order. */
const PRODUCTION_SECRETS =
  (JSON.parse(readFileSync('.github/release-secrets.json', 'utf8')) as Record<string, string[]>)['production'] ?? [];

describe('deploy-prod.yml', () => {
  it('starts by hand with a tag, or as a rehearsal, and on every pull request as a rehearsal', () => {
    expect(yamlBlock(read(), 'on')).toBe(
      lines(
        'on:',
        '  workflow_dispatch:',
        '    inputs:',
        '      tag:',
        '        description: The release tag to put live, vX.Y.Z',
        '        required: true',
        '        type: string',
        '      rehearsal:',
        '        description: Run every line without deploying, moving main or publishing',
        '        type: boolean',
        '        default: false',
        '  pull_request:',
      ),
    );
  });

  it('grants nothing by default, and never cancels a deploy halfway', () => {
    expect(
      read()
        .split('\n')
        .filter((line) => line.startsWith('permissions:')),
    ).toEqual(['permissions: {}']);
    expect(yamlBlock(read(), 'concurrency')).toBe(
      lines(
        'concurrency:',
        "  group: ${{ github.event_name == 'pull_request' && format('deploy-prod-rehearsal-{0}', github.event.pull_request.number) || 'deploy-prod' }}",
        '  cancel-in-progress: false',
      ),
    );
  });

  it('has the gate, then the deploy', () => {
    expect(Object.keys(jobs())).toEqual(['gate', 'deploy-prod']);
  });

  it('gates with read rights alone, before any environment, naming each missing or red check', () => {
    const job = jobs().gate ?? '';
    expect(yamlBlock(job, 'permissions', '    ')).toBe(
      lines('    permissions:', '      contents: read', '      checks: read', '      statuses: read'),
    );
    expect(job).not.toContain('environment:');
    expect(stepNamed('gate', 'Refuse unless every check on the tag is green')).toBe(
      lines(
        '      - name: Refuse unless every check on the tag is green',
        '        id: gate',
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        `          REHEARSAL: ${REHEARSAL}`,
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: node scripts/prod-gate.ts "$TAG"',
      ),
    );
  });

  // shyden-labs/repo-template#279 (found by this project's review): the deploy ships exactly the commit the gate
  // judged, never the workflow's own ref, and refuses a tag moved since.
  it('hands the judged commit from the gate to the deploy, which checks out exactly that commit', () => {
    expect(yamlBlock(jobs().gate ?? '', 'outputs', '    ')).toBe(lines('    outputs:', '      sha: ${{ steps.gate.outputs.sha }}'));
    expect(jobs()['deploy-prod']).toContain(
      lines('      - uses: actions/checkout@<sha>', '        with:', '          ref: ${{ needs.gate.outputs.sha }}'),
    );
  });

  it('refuses to deploy when the tag no longer names the judged commit', () => {
    expect(stepNamed('deploy-prod', 'Refuse a tag moved since the gate')).toBe(
      lines(
        '      - name: Refuse a tag moved since the gate',
        '        env:',
        '          JUDGED: ${{ needs.gate.outputs.sha }}',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: |',
        '          now=$(git rev-parse "refs/tags/$TAG^{commit}")',
        '          if [ "$now" != "$JUDGED" ]; then',
        '            echo "::error title=The tag moved::$TAG now names ${now:0:7}, not ${JUDGED:0:7}, the commit the gate judged: nothing was deployed"',
        '            exit 1',
        '          fi',
      ),
    );
    const job = jobs()['deploy-prod'] ?? '';
    expect(job.indexOf('name: Refuse a tag moved since the gate')).toBeGreaterThan(job.indexOf('name: Name the release'));
    expect(job.indexOf('name: Refuse a tag moved since the gate')).toBeLessThan(job.indexOf('name: Deploy to production'));
  });

  // The pull request's own base, not develop by name, so the rehearsal still runs once develop is deleted
  // (shyden-labs/ShyTalk#638).
  it('names the release from the input; a pull request tags its base branch locally, as no tag exists', () => {
    for (const job of ['gate', 'deploy-prod']) {
      expect(stepNamed(job, 'Name the release')).toBe(
        lines(
          '      - name: Name the release',
          '        id: tag',
          '        env:',
          "          PULL_REQUEST: ${{ github.event_name == 'pull_request' }}",
          '          BASE: ${{ github.base_ref }}',
          '          TAG: ${{ inputs.tag }}',
          '        run: |',
          '          if [ "$PULL_REQUEST" = true ]; then',
          '            git tag -f v0.0.1 "origin/$BASE"',
          '            TAG=v0.0.1',
          '          fi',
          '          echo "tag=$TAG" >> "$GITHUB_OUTPUT"',
        ),
      );
    }
  });

  it('deploys only after the gate, in production, or in production-rehearsal when rehearsing', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(job).toContain('    needs: gate');
    expect(job).toContain(
      lines("    environment: ${{ (github.event_name == 'pull_request' || inputs.rehearsal) && 'production-rehearsal' || 'production' }}"),
    );
    expect(job).not.toMatch(/^ {4}if:/m);
    expect(yamlBlock(job, 'permissions', '    ')).toBe(lines('    permissions:', '      contents: read', '      issues: read'));
  });

  it("checks out with the run's read-only token and keeps no credential, so nothing it installs or builds can write", () => {
    expect(jobs()['deploy-prod']).toContain(
      lines('          token: ${{ github.token }}', '          persist-credentials: false', '          fetch-depth: 0'),
    );
  });

  it("makes the project's App token only after everything else, never when rehearsing, for the step that moves main alone", () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(stepNamed('deploy-prod', "Act as the project's App")).toBe(
      lines(
        "      - name: Act as the project's App",
        '        id: app',
        `        if: \${{ !(github.event_name == 'pull_request' || inputs.rehearsal) }}`,
        '        uses: actions/create-github-app-token@<sha>',
        '        with:',
        '          client-id: ${{ vars.APP_CLIENT_ID }}',
        '          private-key: ${{ secrets.APP_PRIVATE_KEY }}',
        '          permission-contents: write',
        '          permission-issues: write',
      ),
    );
    const names = stepsOf(job).map((step) => /name: (.*)\n/.exec(step)?.[1]);
    expect(names.slice(-2)).toEqual([withoutYamlQuotes("Act as the project's App"), 'Move main and mark the release latest']);
    expect(job.split('steps.app.outputs.token').length - 1).toBe(1);
  });

  it('builds the change logs since the last live release before deploying', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(stepNamed('deploy-prod', 'Build the change logs since the live release')).toBe(
      lines(
        '      - name: Build the change logs since the live release',
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: node scripts/changelog.ts live "$TAG" live-notes.md',
      ),
    );
    expect(job.indexOf('name: Build the change logs')).toBeLessThan(job.indexOf('name: Deploy to production'));
  });

  it('has no checkout step of its own: the checkout takes the judged commit', () => {
    expect(jobs()['deploy-prod']).not.toContain('name: Check out the release');
  });

  it("chooses the exact Node from ShyTalk's one Dockerfile, in both jobs", () => {
    for (const job of ['gate', 'deploy-prod']) {
      expect(jobs()[job]).toContain(
        lines(
          '      - id: node',
          '        run: |',
          "          version=$(sed -nE 's/^FROM node:([0-9]+\\.[0-9]+\\.[0-9]+)$/\\1/p' .github/node/Dockerfile)",
          '          test -n "$version"',
          '          echo "version=$version" >> "$GITHUB_OUTPUT"',
        ),
      );
    }
  });

  it('checks every secret production reads before anything installs, except when rehearsing', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(stepNamed('deploy-prod', 'Every secret this release reads is set')).toBe(
      lines(
        '      - name: Every secret this release reads is set',
        `        if: \${{ !(github.event_name == 'pull_request' || inputs.rehearsal) }}`,
        '        env:',
        '          RELEASE_ENVIRONMENT: production',
        ...PRODUCTION_SECRETS.map((name) => `          ${name}: \${{ secrets.${name} }}`),
        '        run: node scripts/check-release-secrets.ts',
      ),
    );
    expect(job.indexOf('name: Build the change logs')).toBeLessThan(job.indexOf('name: Every secret this release reads is set'));
    expect(job.indexOf('name: Every secret this release reads is set')).toBeLessThan(job.indexOf('run: node scripts/npm-ci.ts'));
  });

  it('deploys to production with the very script TEST deploys with, after the install; a rehearsal only bundles', () => {
    const job = jobs()['deploy-prod'] ?? '';
    const step = stepNamed('deploy-prod', 'Deploy to production');
    expect(runOf(step)).toBe(runOf(testStep('Deploy to test')));
    expect(step).toContain(
      lines('        id: deploy', '        env:', `          DEPLOY_REHEARSAL: ${REHEARSAL}`, '          TARGET: prod'),
    );
    expect(step).toContain('          SIGNUPS_OPEN: ${{ vars.SIGNUPS_OPEN }}');
    expect(job.indexOf('run: node scripts/npm-ci.ts')).toBeLessThan(job.indexOf('name: Deploy to production'));
  });

  // shyden-labs/ShyTalk#428: the same busy gate wiring as TEST (the script is shared), from production's own values.
  it("hands the busy gate production's token and alert address", () => {
    const step = stepNamed('deploy-prod', 'Deploy to production');
    // shyden-labs/ShyTalk#736: the account comes from the Worker's config, so no variable is read or required.
    expect(step).not.toContain('CF_ACCOUNT_ID');
    for (const line of [
      '          CF_ANALYTICS_TOKEN: ${{ secrets.CF_ANALYTICS_TOKEN }}',
      '          OPERATOR_ALERT_EMAIL: ${{ secrets.OPERATOR_ALERT_EMAIL }}',
      '          BUSY_LIMITS_SCALE: ${{ vars.BUSY_LIMITS_SCALE }}',
    ]) {
      expect(step).toContain(line);
    }
  });

  it('puts the Oracle mail secrets on production only after the deploy, as TEST does', () => {
    const step = stepNamed('deploy-prod', 'Put the Oracle mail secrets');
    expect(runOf(step)).toBe(runOf(testStep('Put the Oracle mail secrets')));
    expect(step).toContain(lines("        if: steps.deploy.outputs.deployed == 'true'"));
    expect(step).toContain('          TARGET: prod\n');
  });

  it("deploys the TEST and DEV doors, which live in production's account, with their own secrets; a rehearsal only bundles them", () => {
    expect(stepNamed('deploy-prod', 'Deploy both doors with their secrets')).toBe(
      lines(
        '      - name: Deploy both doors with their secrets',
        '        working-directory: workers/door',
        '        env:',
        `          REHEARSAL: ${REHEARSAL}`,
        '          CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
        '          DOOR_SECRET_TEST: ${{ secrets.DOOR_SECRET_TEST }}',
        '          DOOR_SECRET_DEV: ${{ secrets.DOOR_SECRET_DEV }}',
        '        run: |',
        '          if [ "$REHEARSAL" = true ]; then',
        '            "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" deploy --dry-run --env test --outdir "$RUNNER_TEMP/door-test" || { echo "::error title=deploy-prod failed::the test door did not bundle"; exit 1; }',
        '            "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" deploy --dry-run --env dev --outdir "$RUNNER_TEMP/door-dev" || { echo "::error title=deploy-prod failed::the dev door did not bundle"; exit 1; }',
        '            exit 0',
        '          fi',
        '          "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" deploy --env test || { echo "::error title=deploy-prod failed::the test door did not deploy"; exit 1; }',
        `          printf '%s' "$DOOR_SECRET_TEST" | "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" secret put DOOR_SECRET --env test || { echo "::error title=deploy-prod failed::the test door secret was not set"; exit 1; }`,
        '          "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" deploy --env dev || { echo "::error title=deploy-prod failed::the dev door did not deploy"; exit 1; }',
        `          printf '%s' "$DOOR_SECRET_DEV" | "$GITHUB_WORKSPACE/node_modules/.bin/wrangler" secret put DOOR_SECRET --env dev || { echo "::error title=deploy-prod failed::the dev door secret was not set"; exit 1; }`,
      ),
    );
    const job = jobs()['deploy-prod'] ?? '';
    expect(job.indexOf('name: Put the Oracle mail secrets')).toBeLessThan(job.indexOf('name: Deploy both doors with their secrets'));
  });

  it('then moves main and marks the release latest, last', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(stepNamed('deploy-prod', 'Move main and mark the release latest')).toBe(
      lines(
        '      - name: Move main and mark the release latest',
        '        env:',
        '          GH_TOKEN: ${{ steps.app.outputs.token || github.token }}',
        `          REHEARSAL: ${REHEARSAL}`,
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: |',
        '          git config --local http.https://github.com/.extraheader "AUTHORIZATION: basic $(printf x-access-token:%s "$GH_TOKEN" | base64 -w0)"',
        '          node scripts/promote.ts "$TAG" live-notes.md',
      ),
    );
    expect(stepsOf(job).at(-1)?.trimEnd()).toBe(stepNamed('deploy-prod', 'Move main and mark the release latest'));
  });
});

describe('release-checks.json', () => {
  it('names every check a ShyTalk release needs on its develop commit', () => {
    expect(JSON.parse(readFileSync('release-checks.json', 'utf8'))).toEqual({
      required: [
        'build-and-test',
        'coverage',
        'integration',
        'web-e2e',
        'sonarcloud / sonarcloud',
        'SonarCloud Code Analysis',
        'smoke-dev / smoke',
      ],
    });
  });
});

// shyden-labs/ShyTalk#587 AC2, from shyden-labs/repo-template#244: the smoke after the PROD deploy runs inside the
// deploy job, after everything production deploys and before main moves, so a failed smoke fails the run and main
// stays where it was; a second job in production would ask for approval again.
describe('the smoke after the production deploy', () => {
  const REHEARSING = "(github.event_name == 'pull_request' || inputs.rehearsal)";

  it('runs between the last deploy step and moving main', () => {
    const names = stepsOf(jobs()['deploy-prod'] ?? '')
      .map((step) => /name: (.*)\n/.exec(step)?.[1])
      .filter((name) => name !== undefined);
    expect(names.slice(names.indexOf('Deploy to production'))).toEqual(
      lines(
        'Deploy to production',
        'Put the Oracle mail secrets',
        'Deploy both doors with their secrets',
        'Serve the rehearsal site',
        'Check production is healthy',
        "Act as the project's App",
        'Move main and mark the release latest',
      ).split('\n'),
    );
  });

  // Production holds (workers/web/wrangler.json sets HOLDING), so it serves no built home and no sign-in page; its smoke
  // reads the holding checks alone, and must change with it when the site opens (shyden-labs/ShyTalk#742).
  it('checks the holding page alone while production holds', () => {
    const holds =
      (JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as { env: { prod: { vars: { HOLDING?: string } } } }).env.prod.vars
        .HOLDING === 'true';
    const step = stepNamed('deploy-prod', 'Check production is healthy');
    expect({ holds, holding: step.includes('|| smoke-checks.holding.json }}') }).toEqual({ holds: true, holding: true });
  });

  it('checks the address the deploy wrote, or the rehearsal site when rehearsing', () => {
    expect(stepNamed('deploy-prod', 'Check production is healthy')).toBe(
      lines(
        '      - name: Check production is healthy',
        '        timeout-minutes: 15',
        '        env:',
        '          NODE_VERSION: ${{ steps.node.outputs.version }}',
        `          SMOKE_ADDRESS: \${{ ${REHEARSING} && 'http://127.0.0.1:8080' || steps.deploy.outputs.address }}`,
        `          SMOKE_CHECKS: \${{ ${REHEARSING} && 'tests/fixtures/smoke-site/smoke-checks.json' || 'smoke-checks.holding.json' }}`,
        '        run: |',
        '          docker run --rm --network host --volume "$PWD:/source:ro" --env SMOKE_ADDRESS --env SMOKE_CHECKS "node:$NODE_VERSION" \\',
        "            sh -c 'cp -R /source /work && cd /work && node scripts/npm-ci.ts && node_modules/.bin/playwright install --with-deps --only-shell chromium && node scripts/smoke.ts'",
      ),
    );
    expect(stepNamed('deploy-prod', 'Serve the rehearsal site')).toContain(lines(`        if: \${{ ${REHEARSING} }}`));
  });

  // Shyden 2026-12-06 (shyden-labs/repo-template#244): the packages the smoke downloads run only in a throwaway
  // container that reads the checkout and cannot change it, so nothing they leave behind meets the App token.
  it('runs every package the smoke downloads in a throwaway container, never on the runner', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(job).not.toContain('playwright install --with-deps --only-shell chromium\n');
    expect(job.split('docker run --rm').length - 1).toBe(1);
  });
});

// The gate waits for CI's checks, so its ceiling outlasts their longest path: a browser's end-to-end job, then the
// job that merges their reports (shyden-labs/ShyTalk#662). Its own job outlasts the wait.
describe('the gate outlasts the checks it waits for', () => {
  const minutes = (workflow: string, job: string): number => {
    const text = readFileSync(`.github/workflows/${workflow}`, 'utf8');
    const start = text.indexOf(`\n  ${job}:\n`);
    const match = /\n {4}timeout-minutes: (\d+)/.exec(text.slice(start));
    return Number(match?.[1]);
  };

  it('waits longer than web-e2e-browser and web-e2e together', () => {
    expect(minutes('ci.yml', 'web-e2e-browser') + minutes('ci.yml', 'web-e2e')).toBeLessThan(30);
  });

  it('gives the gate job more time than its 30-minute wait', () => {
    expect(minutes('deploy-prod.yml', 'gate')).toBeGreaterThan(30);
  });
});
