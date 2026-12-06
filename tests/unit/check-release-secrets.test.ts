import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { main, RELEASE_SECRETS_FILE } from '../../scripts/check-release-secrets.ts';
import { withoutYamlComments, withoutYamlQuotes, yamlBlock as topLevel } from './source-text.ts';

/**
 * A release finds a missing secret before anything deploys (shyden-labs/ShyTalk#330; Shyden 2026-11-23: check at
 * job start, no new credential). One list names every secret each release environment's workflow reads: `test` for
 * deploy-test.yml and `production` for deploy-prod.yml (shyden-labs/ShyTalk#597). Each deploy job's first step after Node
 * is set up checks each is set, by name only, and fails naming each one missing.
 */

const WORKFLOWS = { test: '.github/workflows/deploy-test.yml', production: '.github/workflows/deploy-prod.yml' } as const;
const workflow = (environment: keyof typeof WORKFLOWS) =>
  withoutYamlQuotes(withoutYamlComments(readFileSync(WORKFLOWS[environment], 'utf8')));
/** Every secret a workflow reads, but the App's key, which creates the App's token and is checked by that step itself. */
const secretsRead = (environment: keyof typeof WORKFLOWS) =>
  [...new Set([...workflow(environment).matchAll(/secrets\.([A-Z0-9_]+)/g)].map((match) => match[1]))]
    .filter((name) => name !== 'APP_PRIVATE_KEY')
    .sort();
const list = JSON.parse(readFileSync(RELEASE_SECRETS_FILE, 'utf8')) as Record<string, string[]>;
const read = (path: string): string => {
  if (path !== RELEASE_SECRETS_FILE) throw new Error(`read an unexpected file: ${path}`);
  return JSON.stringify({ test: ['CLOUDFLARE_API_TOKEN', 'DOOR_SECRET'], production: ['CLOUDFLARE_API_TOKEN', 'TOTP_KEY', 'OCI_USER'] });
};

const run = async (env: Record<string, string | undefined>) => {
  const lines: string[] = [];
  const code = await main([], env, read, (line) => lines.push(line));
  return { code, lines };
};

describe('check-release-secrets', () => {
  it('passes and says so when the environment holds every listed secret', async () => {
    expect(await run({ RELEASE_ENVIRONMENT: 'production', CLOUDFLARE_API_TOKEN: 'a', TOTP_KEY: 'b', OCI_USER: 'c' })).toEqual({
      code: 0,
      lines: ['check-release-secrets: production holds all 3 secrets this release reads'],
    });
  });

  it('fails naming each missing or empty secret, and never a value', async () => {
    const failing = run({ RELEASE_ENVIRONMENT: 'production', CLOUDFLARE_API_TOKEN: 'the-token-value', TOTP_KEY: '' });
    await expect(failing).rejects.toThrow(
      'check-release-secrets: production is missing TOTP_KEY, OCI_USER; set each in the production environment before releasing',
    );
    await expect(failing).rejects.not.toThrow('the-token-value');
  });

  it('checks the test environment against its own list', async () => {
    await expect(run({ RELEASE_ENVIRONMENT: 'test', CLOUDFLARE_API_TOKEN: 'a', TOTP_KEY: 'b' })).rejects.toThrow(
      'check-release-secrets: test is missing DOOR_SECRET; set each in the test environment before releasing',
    );
  });

  it.each([
    [{ CLOUDFLARE_API_TOKEN: 'a' }, 'check-release-secrets: missing RELEASE_ENVIRONMENT'],
    [{ RELEASE_ENVIRONMENT: 'dev' }, `check-release-secrets: ${RELEASE_SECRETS_FILE} lists no secrets for dev`],
  ])('refuses %j', async (env, message) => {
    await expect(run(env)).rejects.toThrow(message);
  });

  it('reads the real list and prints to standard output when nothing is stood in', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const secrets = Object.fromEntries((list['production'] ?? []).map((name) => [name, 'set']));
    expect(await main([], { RELEASE_ENVIRONMENT: 'production', ...secrets })).toBe(0);
    expect(write).toHaveBeenCalledWith('check-release-secrets: production holds all 13 secrets this release reads\n');
    write.mockRestore();
  });

  it('takes no arguments', async () => {
    await expect(main(['extra'], {}, read, () => undefined)).rejects.toThrow('usage: node scripts/check-release-secrets.ts');
  });

  it.each(['test', 'production'] as const)('lists every secret %s reads, and only those', (environment) => {
    expect([...(list[environment] ?? [])].sort()).toEqual(secretsRead(environment));
    expect(Object.keys(list).sort()).toEqual(['production', 'test']);
  });

  it('lists for production every secret TEST reads, but its door secret, and the two door secrets production deploys', () => {
    expect([...(list['test'] ?? [])].filter((name) => name !== 'DOOR_SECRET').sort()).toEqual(
      [...(list['production'] ?? [])].filter((name) => !['DOOR_SECRET_TEST', 'DOOR_SECRET_DEV'].includes(name)).sort(),
    );
    expect(list['test']).toContain('DOOR_SECRET');
    expect(list['production']).toEqual(expect.arrayContaining(['DOOR_SECRET_TEST', 'DOOR_SECRET_DEV']));
  });

  it.each(['test', 'production'] as const)('runs the check in %s after Node is set up, before any install or deploy', (environment) => {
    const steps = topLevel(workflow(environment), 'jobs').split('\n');
    const check = steps.indexOf('      - name: Every secret this release reads is set');
    const setupNode = steps.findIndex((line) => line.includes('uses: actions/setup-node@'));
    const install = steps.indexOf('      - run: node scripts/npm-ci.ts');
    expect(setupNode).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(setupNode);
    expect(install).toBeGreaterThan(check);
  });
});
