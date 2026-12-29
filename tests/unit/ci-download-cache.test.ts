import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { withoutActionVersions, withoutYamlComments } from './source-text.ts';

/**
 * CI caches every download, and still takes a newer version (global rule 2026-11-26; shyden-labs/ShyTalk#375). A cache
 * key is a name, not a lock: any job in the same cache scope can write any key, so only a job holding no secret and
 * no write permission may restore from the cache; every other job downloads fresh. Every job in every workflow is
 * sorted into one kind or the other here, so a new job cannot slip past unsorted. Read from comment-stripped text.
 */

const WORKFLOWS = '.github/workflows';

/** Jobs holding no secret and no write permission: they may restore downloads from the cache. */
const MAY_CACHE = ['web-e2e.yml:web-e2e-browser', 'web-e2e.yml:web-e2e'];

/** Jobs holding a secret, an environment or a write permission: they download fresh. */
const DOWNLOADS_FRESH = [
  'deploy-dev.yml:deploy-dev',
  'deploy-dev.yml:smoke-dev',
  'deploy-prod.yml:gate',
  'deploy-prod.yml:deploy-prod',
  'deploy-test.yml:deploy-test',
  'deploy-test.yml:pre-release',
  'deploy-test.yml:smoke-test',
  'dev-tail.yml:dev-tail',
  'door-count-trigger.yml:dispatch',
  'door-count.yml:door-count',
  'pull-request.yml:checks',
  'pull-request.yml:dependabot-automerge',
  'pull-request.yml:sonarcloud',
  'pull-request.yml:workflow-lint',
  'smoke.yml:smoke',
];

/** Each job of each workflow, as `<file>:<job>`, with its comment-stripped text. */
function jobs(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of readdirSync(WORKFLOWS).filter((name) => name.endsWith('.yml'))) {
    const lines = withoutYamlComments(readFileSync(`${WORKFLOWS}/${file}`, 'utf8')).split('\n');
    const start = lines.findIndex((line) => line === 'jobs:');
    let name: string | undefined;
    let body: string[] = [];
    for (const line of lines.slice(start + 1)) {
      const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
      if (header?.[1] !== undefined) {
        if (name !== undefined) found.set(`${file}:${name}`, body.join('\n'));
        name = header[1];
        body = [];
      } else if (/^\S/.test(line)) {
        break;
      } else {
        body.push(line);
      }
    }
    if (name !== undefined) found.set(`${file}:${name}`, body.join('\n'));
  }
  return found;
}

const ALL = jobs();
const text = (job: string): string => ALL.get(job) ?? '';
const SECRET = /\$\{\{\s*secrets\.|secrets:\s*inherit|^\s*environment:/m;

/** The job's own `permissions:` values, or null when it declares none (and so takes the repository's default). */
function permissions(job: string): string[] | null {
  const lines = text(job).split('\n');
  const at = lines.findIndex((line) => /^ {4}permissions:/.test(line));
  if (at === -1) return null;
  const inline = /^ {4}permissions:\s*(\S.*)$/.exec(lines[at] ?? '')?.[1];
  if (inline !== undefined) return [inline.trim()];
  const values: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const entry = /^ {6}[a-z-]+:\s*(\S+)/.exec(line);
    if (entry?.[1] === undefined) break;
    values.push(entry[1]);
  }
  return values;
}

describe('CI download caching (shyden-labs/ShyTalk#375)', () => {
  it('sorts every job of every workflow into exactly one kind', () => {
    expect([...ALL.keys()].sort()).toEqual([...MAY_CACHE, ...DOWNLOADS_FRESH].sort());
  });

  it.each(MAY_CACHE)('%s holds no secret and declares only read permissions, so it may cache', (job) => {
    expect(SECRET.test(text(job)), 'holds a secret or an environment').toBe(false);
    const declared = permissions(job);
    expect(declared, 'declares no permissions, so it takes the repository default').not.toBeNull();
    expect((declared ?? []).filter((value) => value !== 'read' && value !== 'none')).toEqual([]);
  });

  it.each(DOWNLOADS_FRESH)('%s restores nothing from the cache', (job) => {
    expect(text(job)).not.toMatch(/actions\/cache(?:\/restore)?@|cache:\s*'?npm'?/);
  });

  // shyden-labs/ShyTalk#667: Playwright's image has no Node 26 in the runner's tool folder, and one slow download of it
  // used up a browser job's whole time.
  it('a browser job keeps Node in the cache under its exact version, restored before setup-node looks for it', () => {
    const job = withoutActionVersions(text('web-e2e.yml:web-e2e-browser'));
    const cache = job.indexOf(
      [
        '      - name: Keep Node in the cache',
        '        uses: actions/cache@<version>',
        '        timeout-minutes: 3',
        '        with:',
        '          path: /__t/node',
        '          key: node-tool-${{ steps.node.outputs.version }}-x64',
      ].join('\n'),
    );
    expect(cache).toBeGreaterThan(job.indexOf('- id: node'));
    expect(job.indexOf('uses: actions/setup-node@')).toBeGreaterThan(cache);
  });

  it.each(['web-e2e.yml:web-e2e-browser', 'web-e2e.yml:web-e2e'])('%s stops a stalled Node set-up at 5 minutes, by its step', (job) => {
    expect(text(job)).toMatch(/ {6}- uses: actions\/setup-node@\S+\n {8}timeout-minutes: 5\n/);
  });

  it('web-e2e restores Edge and its OS packages by prefix, and saves them under the installed version', () => {
    const e2e = text('web-e2e.yml:web-e2e-browser');
    expect(e2e).toMatch(/uses: actions\/cache\/restore@v\d/);
    expect(e2e).toMatch(/restore-keys: msedge-debs-/);
    expect(e2e).toMatch(/uses: actions\/cache\/save@v\d/);
    expect(e2e).toMatch(/key: msedge-debs-\$\{\{ steps\.edge\.outputs\.version \}\}/);
    expect(e2e).toMatch(/Dir::Cache::Archives/);
  });

  it('web-e2e installs Edge inside a timeout shorter than its step, naming the last download when it stalls', () => {
    const e2e = text('web-e2e.yml:web-e2e-browser');
    expect(e2e).toMatch(/timeout --kill-after=\d+ \d+ [^\n]*playwright install --with-deps msedge/);
    expect(e2e).toMatch(/stalled[^\n]*last download/);
  });
});
