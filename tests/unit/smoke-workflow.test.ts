import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { parsePlan, type Plan } from '../../scripts/smoke.ts';
import { withoutPinnedShas, withoutYamlComments, withoutYamlQuotes, yamlBlock } from './source-text.ts';
import { jobsOf } from './workflow-honesty.ts';

/**
 * The after-deploy smoke's workflow (shyden-labs/repo-template#243; Shyden 2026-11-30: "the
 * smoke test happens after the deploy is completed to ensure that it is healthy"). Every deploy
 * calls .github/workflows/smoke.yml as its last job, so a failed smoke fails the deploy run;
 * deploy-dev.yml is the first. Read from comment-stripped, quote-free text, so a comment cannot
 * stand in for a line.
 */

const WORKFLOWS = '.github/workflows';
const read = (file: string) => withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync(`${WORKFLOWS}/${file}`, 'utf8'))));
const smokeJob = () => jobsOf(read('smoke.yml')).smoke ?? '';
/** A job's steps, each as its own text. */
const stepsOf = (job: string): string[] => job.split(/^(?= {6}- )/m).slice(1);
const steps = () => stepsOf(smokeJob());
const stepNamed = (name: string) => (steps().find((step) => step.includes(`name: ${name}\n`)) ?? '').trimEnd();

describe('smoke.yml', () => {
  // A called workflow reads a secret only when it declares it and its caller passes it; an undeclared one
  // arrives as an empty string with no error (shyden-labs/repo-template#252). Optional: the rehearsal has none.
  it('runs only when a deploy calls it, with the environment, the address it deployed, whether it rehearses, the two pass secrets and the two ShyDesk fixture tokens', () => {
    expect(yamlBlock(read('smoke.yml'), 'on')).toBe(
      [
        'on:',
        '  workflow_call:',
        '    inputs:',
        '      environment:',
        '        type: string',
        '        required: true',
        '      address:',
        '        type: string',
        '        default: ',
        '      rehearsal:',
        '        type: boolean',
        '        default: false',
        '      dev-door:',
        '        type: boolean',
        '        default: false',
        '    secrets:',
        '      DEV_ACCESS_CLIENT_ID:',
        '        required: false',
        '      DEV_ACCESS_CLIENT_SECRET:',
        '        required: false',
        '      SHYDESK_SMOKE_TICKET_TOKEN:',
        '        required: false',
        '      SHYDESK_SMOKE_APPEAL_TOKEN:',
        '        required: false',
      ].join('\n'),
    );
  });

  it('has one job, smoke, in the environment it was given, with a time limit and no key that could pass a failure', () => {
    const job = smokeJob();
    expect(Object.keys(jobsOf(read('smoke.yml')))).toEqual(['smoke']);
    expect(
      job
        .split('\n')
        .filter((line) => /^ {4}\S/.test(line))
        .map((line) => line.trim()),
    ).toEqual([
      'permissions:',
      'runs-on: ubuntu-26.04',
      'timeout-minutes: 15',
      'environment: ${{ inputs.environment }}',
      'container:',
      'steps:',
    ]);
  });

  // shyden-labs/ShyTalk#734: on 29 Dec 2026 deploy-dev run 52486213541's smoke timed out installing Chromium's fonts from
  // azure.archive.ubuntu.com. The smoke holds secrets, so it may not restore a cache; it runs in the same Microsoft image,
  // pinned by digest, that the end-to-end browsers use (shyden-labs/ShyTalk#281), so no run waits on the apt mirror.
  it('runs in the end-to-end jobs’ Playwright image, the browser and its libraries already in it', () => {
    const image = (text: string) => /^ {6}image: (.*)$/m.exec(text)?.[1];
    const e2e = yamlBlock(read('ci.yml'), 'web-e2e-browser', '  ');
    const pinned = image(e2e) ?? '';
    expect(pinned).toMatch(/^mcr\.microsoft\.com\/playwright:v\d+\.\d+\.\d+-resolute@sha256:[0-9a-f]{64}$/);
    expect(smokeJob()).toContain(`    container:\n      image: ${pinned}\n`);
    expect(smokeJob()).not.toMatch(/playwright install|apt-get|python3/);
  });

  // shyden-labs/ShyTalk#734: PR 735's first run (52489590558) failed at the install with "fatal: not in a git directory":
  // the image runs as root and the checkout belongs to the runner's user, so git refuses it, as in the end-to-end jobs.
  it('marks the checkout safe for git before anything runs git, with the end-to-end jobs’ own line', () => {
    const line = '      - run: git config --global --add safe.directory $GITHUB_WORKSPACE';
    expect(read('ci.yml')).toContain(`${line}\n`);
    expect(steps()[1]?.trimEnd()).toBe(line);
  });

  it('runs its steps in order: Node, the pass, the install, the rehearsal site, the checks', () => {
    expect(steps().map((step) => step.split('\n')[0]?.trim())).toEqual([
      '- uses: actions/checkout@<sha>',
      '- run: git config --global --add safe.directory $GITHUB_WORKSPACE',
      '- id: node',
      '- uses: actions/setup-node@<sha>',
      '- name: Mint the DEV pass',
      '- name: Install',
      '- name: Serve the rehearsal site',
      '- name: Check the deployed environment is healthy',
    ]);
  });

  // The service token is long-lived and opens every product's DEV, so it is read only by the
  // pass step, which imports nothing installed, before any dependency is installed (the
  // shyden-labs/repo-template#193 rule). The checks hold only the 1-hour pass.
  it('gives the service token to the pass step alone, which runs before anything is installed', () => {
    const holding = steps().filter((step) => step.includes('secrets.DEV_ACCESS'));
    expect(holding.map((step) => step.trimEnd())).toEqual([stepNamed('Mint the DEV pass')]);
    // The pass reaches the checks step alone, never the installs' environment.
    expect(
      steps()
        .filter((step) => step.includes('steps.pass.outputs'))
        .map((step) => step.trimEnd()),
    ).toEqual([stepNamed('Check the deployed environment is healthy')]);
    expect(stepNamed('Mint the DEV pass')).toBe(
      [
        '      - name: Mint the DEV pass',
        '        id: pass',
        '        timeout-minutes: 2',
        '        env:',
        '          SMOKE_ADDRESS: ${{ inputs.rehearsal && http://127.0.0.1:8080 || inputs.address }}',
        '          SMOKE_DEV_DOOR: ${{ inputs.dev-door }}',
        '          DEV_PASS_SIGNIN: ${{ vars.DEV_PASS_SIGNIN }}',
        '          DEV_PASS_CLIENT_ID: ${{ secrets.DEV_ACCESS_CLIENT_ID }}',
        '          DEV_PASS_CLIENT_SECRET: ${{ secrets.DEV_ACCESS_CLIENT_SECRET }}',
        '        run: node scripts/smoke-pass.ts',
      ].join('\n'),
    );
  });

  it('downloads Node and the packages fresh, each under its own time limit', () => {
    expect(steps().filter((step) => step.includes('timeout-minutes: 5') || step.includes('timeout-minutes: 10'))).toHaveLength(3);
    expect(stepNamed('Install')).toBe(
      ['      - name: Install', '        timeout-minutes: 10', '        run: node scripts/npm-ci.ts'].join('\n'),
    );
  });

  // DEV adds its own checks, ShyDesk's fixture ticket and appeal among them, whose tokens exist on DEV alone
  // (shyden-labs/ShyTalk#700); they read nothing elsewhere.
  it('runs the checks against the address deployed, or the rehearsal site, holding the pass and the fixture tokens, and on DEV its own checks too', () => {
    expect(stepNamed('Check the deployed environment is healthy')).toBe(
      [
        '      - name: Check the deployed environment is healthy',
        '        timeout-minutes: 5',
        '        env:',
        '          SMOKE_ADDRESS: ${{ inputs.rehearsal && http://127.0.0.1:8080 || inputs.address }}',
        '          SMOKE_CHECKS: ${{ inputs.rehearsal && tests/fixtures/smoke-site/smoke-checks.json || inputs.environment == dev && smoke-checks.json,smoke-checks.dev.json,smoke-checks.live.json || smoke-checks.json,smoke-checks.home.json }}',
        '          SMOKE_DEV_DOOR: ${{ inputs.dev-door }}',
        '          DEV_PASS: ${{ steps.pass.outputs.pass }}',
        '          SMOKE_SHYDESK_TICKET: ${{ secrets.SHYDESK_SMOKE_TICKET_TOKEN }}',
        '          SMOKE_SHYDESK_APPEAL: ${{ secrets.SHYDESK_SMOKE_APPEAL_TOKEN }}',
        '        run: node scripts/smoke.ts',
      ].join('\n'),
    );
  });

  it('serves the rehearsal site on 127.0.0.1 only when rehearsing, failing by name if it does not come up', () => {
    const step = stepNamed('Serve the rehearsal site');
    expect(step.split('\n').slice(0, 3)).toEqual([
      '      - name: Serve the rehearsal site',
      '        if: ${{ inputs.rehearsal }}',
      '        run: |',
    ]);
    // Node, since the Playwright image has no python3 (shyden-labs/ShyTalk#734).
    expect(step).toContain('node scripts/serve-static.ts tests/fixtures/smoke-site 8080 > ');
    expect(step).toContain('::error title=Rehearsal site did not start::');
  });
});

describe('the rehearsal site', () => {
  const plan = parsePlan(readFileSync('tests/fixtures/smoke-site/smoke-checks.json', 'utf8'), 'smoke-checks.json') as Plan;

  it('declares a check of every kind, the ready check in both forms', () => {
    expect(plan.checks.map((check) => check.kind)).toEqual(['page', 'signin', 'ready', 'ready', 'drawn']);
    expect(plan.checks.at(-2)).toEqual({ kind: 'ready', name: 'embedded piece', path: '/', selector: 'smoke-piece[data-state="ready"]' });
    expect(plan.checks.at(-1)).toEqual({
      kind: 'drawn',
      name: 'drawn piece',
      path: '/drawn/',
      selector: 'smoke-form form',
      filled: '[name="cf-turnstile-response"]',
    });
  });

  it('holds each page its checks name', () => {
    const files = readdirSync('tests/fixtures/smoke-site', { recursive: true }).map(String).sort();
    expect(files).toEqual([
      'drawn',
      'drawn/index.html',
      'drawn/piece.js',
      'index.html',
      'sign-in',
      'sign-in/index.html',
      'smoke-checks.json',
      'tsconfig.json',
    ]);
  });

  it('reaches its ready text only after the page has loaded, so the check proves it waits', () => {
    const page = readFileSync('tests/fixtures/smoke-site/index.html', 'utf8');
    expect(page).toContain('<p role="status" aria-label="Support status">Starting</p>');
    expect(page).toMatch(/setTimeout\(\(\) => \{\s*document\.querySelector\('\[role=status\]'\)\.textContent = 'Ready';\s*\}, 1000\);/);
  });

  // shyden-labs/ShyTalk#700: the drawn piece's page allows no inline style, so the rehearsal's drawn check meets the
  // support pages' rule (#329); and its widget is the real Turnstile with Cloudflare's always-pass test key.
  it('holds a drawn piece under a policy with no inline style, drawing the real Turnstile with the always-pass test key', () => {
    const page = readFileSync('tests/fixtures/smoke-site/drawn/index.html', 'utf8');
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)?.[1] ?? '';
    expect(policy.split('; ')).toContain("style-src 'self'");
    expect(policy).not.toContain('unsafe-inline');
    const piece = readFileSync('tests/fixtures/smoke-site/drawn/piece.js', 'utf8');
    expect(piece).toContain("const TEST_SITE_KEY = '1x00000000000000000000AA';");
    expect(piece).toContain("api.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=onSmokeTurnstile';");
  });

  // shyden-labs/repo-template#246: a stand-in for another product's embedded piece.
  it('holds an embedded piece that reaches data-state ready only after it is attached, so the selector check proves it waits', () => {
    const page = readFileSync('tests/fixtures/smoke-site/index.html', 'utf8');
    expect(page).toContain('<smoke-piece></smoke-piece>');
    expect(page).toMatch(/this\.dataset\.state = 'loading';\s*setTimeout\(\(\) => \{\s*this\.dataset\.state = 'ready';\s*\}, 1000\);/);
  });
});

describe('deploy-dev.yml', () => {
  const jobs = () => jobsOf(read('deploy-dev.yml'));

  it('runs the smoke as its last job, after the deploy, against the address the deploy wrote, passing the two pass secrets and the two ShyDesk fixture tokens by name, never inherit', () => {
    expect(Object.keys(jobs())).toEqual(['deploy-dev', 'smoke-dev']);
    expect(jobs()['smoke-dev']?.trimEnd()).toBe(
      [
        '  smoke-dev:',
        '    needs: deploy-dev',
        '    permissions:',
        '      contents: read',
        '    uses: ./.github/workflows/smoke.yml',
        '    with:',
        '      environment: ${{ github.event_name == pull_request && dev-rehearsal || dev }}',
        '      address: ${{ needs.deploy-dev.outputs.address }}',
        '      rehearsal: ${{ github.event_name == pull_request }}',
        '      dev-door: ${{ github.event_name != pull_request }}',
        // A called workflow reads an environment secret only when its caller passes it, or it is an empty string
        // with no error (GitHub docs, "Using inputs and secrets in a reusable workflow"; the first DEV run,
        // 46638031033, minted no pass for that reason). Only the two the pass needs are passed.
        '    secrets:',
        '      DEV_ACCESS_CLIENT_ID: ${{ secrets.DEV_ACCESS_CLIENT_ID }}',
        '      DEV_ACCESS_CLIENT_SECRET: ${{ secrets.DEV_ACCESS_CLIENT_SECRET }}',
        '      SHYDESK_SMOKE_TICKET_TOKEN: ${{ secrets.SHYDESK_SMOKE_TICKET_TOKEN }}',
        '      SHYDESK_SMOKE_APPEAL_TOKEN: ${{ secrets.SHYDESK_SMOKE_APPEAL_TOKEN }}',
      ].join('\n'),
    );
  });

  it('hands the smoke the address its deploy step wrote', () => {
    expect(yamlBlock(jobs()['deploy-dev'] ?? '', 'outputs', '    ')).toBe(
      ['    outputs:', '      address: ${{ steps.deploy.outputs.address }}'].join('\n'),
    );
    expect(jobs()['deploy-dev']).toContain('      - name: Deploy the changed areas to dev\n        id: deploy\n');
  });
});
