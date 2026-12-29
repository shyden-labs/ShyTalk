import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { withoutPinnedShas, withoutYamlComments, withoutYamlQuotes, yamlBlock } from './source-text.ts';
import { jobsOf } from './workflow-honesty.ts';

/**
 * A release tag deploys TEST (shyden-labs/ShyTalk#597 AC1, from shyden-labs/repo-template#234; Shyden 2026-11-29,
 * global CLAUDE.md "One release process, every project"): pushing a `vX.Y.Z` tag on a `develop` commit deploys TEST
 * with no approval and makes a GitHub pre-release holding both change logs. Every pull request rehearses the deploy
 * job, as deploy-dev.yml does. Read from comment-stripped, quote-free text, so a comment cannot stand in for a line.
 */

const read = () => withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync('.github/workflows/deploy-test.yml', 'utf8'))));
const jobs = () => jobsOf(read());
/** Expected text, read the same way: no quotes. */
const lines = (...each: string[]) => withoutYamlQuotes(each.join('\n'));
/** A job's steps, each as its own text. */
const stepsOf = (job: string): string[] => job.split(/^(?= {6}- )/m).slice(1);
const stepNamed = (job: string, name: string) =>
  (stepsOf(jobs()[job] ?? '').find((step) => step.includes(`name: ${name}\n`)) ?? '').trimEnd();

describe('deploy-test.yml', () => {
  it('runs on a pushed release tag, and on every pull request as a rehearsal', () => {
    expect(yamlBlock(read(), 'on')).toBe(['on:', '  push:', '    tags: [v*.*.*]', '  pull_request:'].join('\n'));
  });

  it('grants nothing by default, and never cancels a deploy halfway', () => {
    expect(
      read()
        .split('\n')
        .filter((line) => line.startsWith('permissions:')),
    ).toEqual(['permissions: {}']);
    expect(yamlBlock(read(), 'concurrency')).toBe(
      [
        'concurrency:',
        '  group: ${{ github.event_name == pull_request && format(deploy-test-rehearsal-{0}, github.event.pull_request.number) || deploy-test }}',
        '  cancel-in-progress: false',
      ].join('\n'),
    );
  });

  it('has the deploy job, then the smoke, then the pre-release job, in that order', () => {
    expect(Object.keys(jobs())).toEqual(['deploy-test', 'smoke-test', 'pre-release']);
  });

  it('deploys through the test environment with only read rights; a pull request rehearses in test-rehearsal', () => {
    const job = jobs()['deploy-test'] ?? '';
    expect(job).toContain(['    permissions:', '      contents: read', '      issues: read'].join('\n'));
    expect(job).not.toMatch(/^ {4}if:/m);
    expect(job).toContain('    environment: ${{ github.event_name == pull_request && test-rehearsal || test }}');
    expect(job).toContain('        with:\n          fetch-depth: 0');
  });

  // The pull request's own base, not develop by name, so the rehearsal still runs once develop is deleted
  // (shyden-labs/ShyTalk#638).
  it('rehearses on two local tags over the pull request’s base, so the real lines run on a pull request', () => {
    expect(stepNamed('deploy-test', 'Name the release')).toBe(
      lines(
        '      - name: Name the release',
        '        id: tag',
        '        env:',
        '          REHEARSAL: ${{ github.event_name == pull_request }}',
        '          BASE: ${{ github.base_ref }}',
        '          TAG: ${{ github.ref_name }}',
        '        run: |',
        '          if [ $REHEARSAL = true ]; then',
        '            git tag -f v0.0.0 "origin/$BASE~5"',
        '            git tag -f v0.0.1 "origin/$BASE"',
        '            TAG=v0.0.1',
        '          fi',
        '          echo "tag=$TAG" >> "$GITHUB_OUTPUT"',
      ),
    );
  });

  // shyden-labs/repo-template#279: a Dependabot security release tags a main commit (process step 10).
  it('refuses a tag on a commit neither develop nor main holds, naming it', () => {
    expect(stepNamed('deploy-test', 'Refuse a tag on neither develop nor main')).toBe(
      lines(
        '      - name: Refuse a tag on neither develop nor main',
        '        env:',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: |',
        '          if ! git merge-base --is-ancestor "$TAG^{commit}" origin/develop && ! git merge-base --is-ancestor "$TAG^{commit}" origin/main; then',
        '            echo "::error title=Tag on neither develop nor main::$TAG is on a commit neither develop nor main holds: a release tags a develop commit, or a main one for a security release"',
        '            exit 1',
        '          fi',
      ),
    );
  });

  it('builds both change logs before deploying, which also refuses a tag that is not vX.Y.Z', () => {
    const job = jobs()['deploy-test'] ?? '';
    expect(stepNamed('deploy-test', 'Build the change logs')).toBe(
      lines(
        '      - name: Build the change logs',
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        '          TAG: ${{ steps.tag.outputs.tag }}',
        '        run: node scripts/changelog.ts pre "$TAG" release-notes.md',
      ),
    );
    expect(job.indexOf('name: Build the change logs')).toBeLessThan(job.indexOf('name: Deploy to test'));
  });

  // TEST is deployed exactly as production is (global CLAUDE.md, "identical to prod, its own database"): the same
  // checks and steps as deploy-prod.yml's (shyden-labs/ShyTalk#597), with the target fixed to test.
  const releaseStep = (name: string) => {
    const release = jobsOf(
      withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync('.github/workflows/deploy-prod.yml', 'utf8')))),
    );
    return (stepsOf(release['deploy-prod'] ?? '').find((step) => step.includes(`name: ${name}\n`)) ?? '').trimEnd();
  };
  const runOf = (step: string) => step.slice(step.indexOf('        run: |'));

  it('checks every secret the release reads before anything installs, except on a rehearsal', () => {
    const testSecrets = (JSON.parse(readFileSync('.github/release-secrets.json', 'utf8')) as Record<string, string[]>)['test'] ?? [];
    expect(stepNamed('deploy-test', 'Every secret this release reads is set')).toBe(
      lines(
        '      - name: Every secret this release reads is set',
        "        if: ${{ github.event_name != 'pull_request' }}",
        '        env:',
        '          RELEASE_ENVIRONMENT: test',
        ...testSecrets.map((name) => `          ${name}: \${{ secrets.${name} }}`),
        '        run: node scripts/check-release-secrets.ts',
      ),
    );
    const job = jobs()['deploy-test'] ?? '';
    expect(job.indexOf('name: Every secret this release reads is set')).toBeLessThan(job.indexOf('run: node scripts/npm-ci.ts'));
  });

  it('deploys to test with the very script production deploys with, after the change logs; a rehearsal only bundles', () => {
    const step = stepNamed('deploy-test', 'Deploy to test');
    expect(runOf(step)).toBe(runOf(releaseStep('Deploy to production')));
    expect(step).toContain(
      lines(
        '        id: deploy',
        '        env:',
        '          DEPLOY_REHEARSAL: ${{ github.event_name == pull_request }}',
        '          TARGET: test',
      ),
    );
    expect(step).toContain('--dry-run --env test');
  });

  // shyden-labs/ShyTalk#428: the busy gate reads the account's usage with its own read-only analytics token and emails
  // the operator; both are release secrets, so a missing one fails the job-start check by name. The account id is a
  // variable, and a missing one stops the deploy naming it; the limit scale goes in only when it is set.
  it('hands the busy gate its token, alert address and account, and puts them after the ShyDesk secret', () => {
    const releaseSecrets = JSON.parse(readFileSync('.github/release-secrets.json', 'utf8')) as Record<string, string[]>;
    for (const environment of ['test', 'production']) {
      expect(releaseSecrets[environment]).toEqual(expect.arrayContaining(['CF_ANALYTICS_TOKEN', 'OPERATOR_ALERT_EMAIL']));
    }
    const step = stepNamed('deploy-test', 'Deploy to test');
    for (const line of [
      '          CF_ANALYTICS_TOKEN: ${{ secrets.CF_ANALYTICS_TOKEN }}',
      '          OPERATOR_ALERT_EMAIL: ${{ secrets.OPERATOR_ALERT_EMAIL }}',
      '          CF_ACCOUNT_ID: ${{ vars.CF_ACCOUNT_ID }}',
      '          BUSY_LIMITS_SCALE: ${{ vars.BUSY_LIMITS_SCALE }}',
    ]) {
      expect(step).toContain(line);
    }
    const missing = step.indexOf('if [ -z $CF_ACCOUNT_ID ]; then');
    const named = step.indexOf(
      'echo ::error title=CF_ACCOUNT_ID missing::Set CF_ACCOUNT_ID in the $TARGET environment variables (shyden-labs/ShyTalk#428); until then the busy gate cannot read the usage.',
    );
    const scale = step.indexOf(
      'busy_scale=(); if [ -n $BUSY_LIMITS_SCALE ]; then busy_scale=(--var BUSY_LIMITS_SCALE:$BUSY_LIMITS_SCALE); fi',
    );
    const deploy = step.indexOf(
      '$GITHUB_WORKSPACE/node_modules/.bin/wrangler deploy --env $TARGET --var SIGNUPS_OPEN:$SIGNUPS_OPEN --var CF_ACCOUNT_ID:$CF_ACCOUNT_ID ${busy_scale[@]} ||',
    );
    const shydesk = step.indexOf('wrangler secret put SHYDESK_CALLBACK_SECRET --env $TARGET ||');
    const token = step.indexOf(
      'printf %s $CF_ANALYTICS_TOKEN | $GITHUB_WORKSPACE/node_modules/.bin/wrangler secret put CF_ANALYTICS_TOKEN --env $TARGET || { echo ::error title=deploy-$TARGET failed::the $TARGET analytics token was not set; exit 1; }',
    );
    const email = step.indexOf(
      'printf %s $OPERATOR_ALERT_EMAIL | $GITHUB_WORKSPACE/node_modules/.bin/wrangler secret put OPERATOR_ALERT_EMAIL --env $TARGET || { echo ::error title=deploy-$TARGET failed::the $TARGET alert address was not set; exit 1; }',
    );
    expect(missing).toBeGreaterThan(-1);
    expect(named).toBeGreaterThan(missing);
    expect(scale).toBeGreaterThan(named);
    expect(deploy).toBeGreaterThan(scale);
    expect(shydesk).toBeGreaterThan(deploy);
    expect(token).toBeGreaterThan(shydesk);
    expect(email).toBeGreaterThan(token);
  });

  it('puts the Oracle mail secrets on test only after the deploy, as production does', () => {
    const step = stepNamed('deploy-test', 'Put the Oracle mail secrets');
    expect(runOf(step)).toBe(runOf(releaseStep('Put the Oracle mail secrets')));
    expect(step).toContain(lines("        if: steps.deploy.outputs.deployed == 'true'"));
    expect(step).toContain('          TARGET: test\n');
  });

  it('hands the notes to the pre-release job', () => {
    expect(stepNamed('deploy-test', 'Keep the change logs')).toBe(
      lines(
        '      - name: Keep the change logs',
        '        uses: actions/upload-artifact@<sha>',
        '        with:',
        '          name: release-notes',
        '          path: release-notes.md',
        '          if-no-files-found: error',
      ),
    );
  });

  // A skipped job is not a green check (shyden-labs/repo-template#120), so the job always runs:
  // a pull request rehearses it, printing what it would publish.
  it('makes the pre-release after the deploy, with write rights to contents alone, publishing only for a pushed tag', () => {
    const job = jobs()['pre-release'] ?? '';
    expect(job).toContain('    needs: [deploy-test, smoke-test]');
    expect(job).not.toMatch(/^ {4}if:/m);
    expect(job).toContain(['    permissions:', '      contents: write'].join('\n'));
    expect(job).not.toContain('issues:');
    expect(jobs()['deploy-test']).toContain(['    outputs:', '      tag: ${{ steps.tag.outputs.tag }}'].join('\n'));
    expect(stepNamed('pre-release', 'Make the pre-release')).toBe(
      lines(
        '      - name: Make the pre-release',
        '        env:',
        '          GH_TOKEN: ${{ github.token }}',
        '          GH_REPO: ${{ github.repository }}',
        "          REHEARSAL: ${{ github.event_name == 'pull_request' }}",
        '          TAG: ${{ needs.deploy-test.outputs.tag }}',
        '        run: |',
        '          if [ "$REHEARSAL" = true ]; then',
        '            echo "Rehearsal, so not run: gh release create $TAG --verify-tag --prerelease --title $TAG --notes-file release-notes.md"',
        '            exit 0',
        '          fi',
        '          gh release create "$TAG" --verify-tag --prerelease --title "$TAG" --notes-file release-notes.md',
      ),
    );
  });
});

// shyden-labs/ShyTalk#587 AC2, from shyden-labs/repo-template#244: the smoke after the TEST deploy. TEST has no gate,
// so no pass is sent; a failed smoke fails the run and the tag's status, and no pre-release is made.
describe('the smoke after the TEST deploy', () => {
  it("runs the smoke workflow against the address the deploy wrote, in the deploy's environment", () => {
    expect((jobs()['smoke-test'] ?? '').trimEnd()).toBe(
      lines(
        '  smoke-test:',
        '    needs: deploy-test',
        '    permissions:',
        '      contents: read',
        '    uses: ./.github/workflows/smoke.yml',
        '    with:',
        "      environment: ${{ github.event_name == 'pull_request' && 'test-rehearsal' || 'test' }}",
        '      address: ${{ needs.deploy-test.outputs.address }}',
        "      rehearsal: ${{ github.event_name == 'pull_request' }}",
      ),
    );
  });

  it('takes the address from the deploy step', () => {
    expect(jobs()['deploy-test']).toContain(
      ['    outputs:', '      tag: ${{ steps.tag.outputs.tag }}', '      address: ${{ steps.deploy.outputs.address }}'].join('\n'),
    );
    expect(stepNamed('deploy-test', 'Deploy to test')).toContain('        id: deploy\n');
  });
});
