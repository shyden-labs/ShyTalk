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
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        `          REHEARSAL: ${REHEARSAL}`,
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: node scripts/prod-gate.ts "$TAG"',
      ),
    );
  });

  it('hands the deploy the commit it judged, read from the tag in its own clone', () => {
    const job = jobs().gate ?? '';
    expect(yamlBlock(job, 'outputs', '    ')).toBe(lines('    outputs:', '      sha: ${{ steps.gated.outputs.sha }}'));
    expect(stepNamed('gate', 'Record the commit the gate judged')).toBe(
      lines(
        '      - name: Record the commit the gate judged',
        '        id: gated',
        '        env:',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: echo "sha=$(git rev-parse "refs/tags/$TAG^{commit}")" >> "$GITHUB_OUTPUT"',
      ),
    );
    expect(job.indexOf('name: Refuse unless every check on the tag is green')).toBeLessThan(
      job.indexOf('name: Record the commit the gate judged'),
    );
  });

  it('names the release from the input; a pull request tags develop locally, as no tag exists', () => {
    for (const job of ['gate', 'deploy-prod']) {
      expect(stepNamed(job, 'Name the release')).toBe(
        lines(
          '      - name: Name the release',
          '        id: tag',
          '        env:',
          "          PULL_REQUEST: ${{ github.event_name == 'pull_request' }}",
          '          TAG: ${{ inputs.tag }}',
          '        run: |',
          '          if [ "$PULL_REQUEST" = true ]; then',
          '            git tag -f v0.0.1 origin/develop',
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
      lines(
        '      - uses: actions/checkout@<sha>',
        '        with:',
        '          token: ${{ github.token }}',
        '          persist-credentials: false',
        '          fetch-depth: 0',
      ),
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

  it('deploys the commit the gate judged, only from develop; a real run checks it out before Node is chosen, a pull request rehearses its own code', () => {
    const job = jobs()['deploy-prod'] ?? '';
    expect(stepNamed('deploy-prod', 'Check out the release')).toBe(
      lines(
        '      - name: Check out the release',
        "        if: ${{ github.event_name != 'pull_request' }}",
        '        env:',
        '          GATED: ${{ needs.gate.outputs.sha }}',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: |',
        '          sha=$(git rev-parse "refs/tags/$TAG^{commit}")',
        '          if [ -z "$GATED" ] || [ "$sha" != "$GATED" ]; then',
        '            echo "::error title=Tag moved::$TAG is on $sha now, not on the commit the gate judged ($GATED)"',
        '            exit 1',
        '          fi',
        '          if ! git merge-base --is-ancestor "$sha" origin/develop; then',
        '            echo "::error title=Tag not on develop::$TAG is on a commit develop does not hold: a release tags a develop commit"',
        '            exit 1',
        '          fi',
        '          git checkout --detach "$sha"',
      ),
    );
    expect(job.indexOf('name: Name the release')).toBeLessThan(job.indexOf('name: Check out the release'));
    expect(job.indexOf('name: Check out the release')).toBeLessThan(job.indexOf('.github/node/Dockerfile'));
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
