/**
 * The after-deploy smoke's config (shyden-labs/ShyTalk#314; Shyden 2026-11-27, "Check after dev deploy"): the
 * ShyDesk widget checks run against the real dev.shytalk.app, which lets in only a DEV pass, so every browser starts
 * holding CI's machine pass as the door's own cookie, for dev.shytalk.app alone. The pull-request smoke leaves those
 * checks out: ShyDesk DEV refuses CI's local address.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';

// Each config is loaded once, as the file loads: loading Playwright inside a test runs past the 1 s a unit test may
// take (tests/unit/oneplus-config.test.ts). Computed specifiers, so the root type check never pulls in Playwright's
// DOM-typed declarations.
type Config = {
  grep?: RegExp;
  grepInvert?: RegExp;
  testMatch?: string;
  retries?: number;
  forbidOnly?: boolean;
  webServer?: unknown;
  use?: { baseURL?: string; storageState?: unknown; httpCredentials?: unknown; extraHTTPHeaders?: unknown };
  projects?: { name?: string }[];
};
const load = async (file: string): Promise<Config> =>
  ((await import(/* @vite-ignore */ new URL(file, import.meta.url).href)) as { default: Config }).default;

vi.stubEnv('SMOKE_DEV_PASS', 'the-dev-pass');
vi.stubEnv('SMOKE_DOOR_SECRET', 'the-door-secret');
const dev = await load('../smoke/dev.config.ts');
const pullRequest = await load('../smoke/playwright.config.ts');
vi.stubEnv('SMOKE_DEV_PASS', '');
const devError = await load('../smoke/dev.config.ts?unset').then(
  () => '',
  (error: unknown) => (error instanceof Error ? error.message : String(error)),
);

describe('the after-deploy smoke config', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('runs only the @after-deploy checks of the site smoke, against dev.shytalk.app, with no server of its own', () => {
    expect(dev.testMatch).toBe('site.spec.ts');
    expect(dev.grep).toEqual(/@after-deploy/);
    expect(dev.grepInvert).toBeUndefined();
    expect(dev.webServer).toBeUndefined();
    expect(dev.use?.baseURL).toBe('https://dev.shytalk.app');
    expect(dev.retries).toBe(0);
    expect(dev.forbidOnly).toBe(true);
  });

  it('starts every browser holding the machine pass as the door’s cookie for dev.shytalk.app alone, sending it nowhere else', () => {
    expect(dev.use?.storageState).toEqual({
      cookies: [
        {
          name: '__Host-devpass',
          value: 'the-dev-pass',
          domain: 'dev.shytalk.app',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    });
    expect(dev.use?.extraHTTPHeaders).toBeUndefined();
    expect(dev.use?.httpCredentials).toBeUndefined();
  });

  it('runs on the same four desktop browsers as the pull-request smoke', () => {
    expect(dev.projects?.map(({ name }) => name)).toEqual(pullRequest.projects?.map(({ name }) => name));
    expect(dev.projects).toHaveLength(4);
  });

  it('fails naming SMOKE_DEV_PASS when the run gives it none', () => {
    expect(devError).toBe('SMOKE_DEV_PASS is unset: dev.shytalk.app lets in only a DEV pass');
  });

  it('leaves the @after-deploy checks out of the pull-request smoke', () => {
    expect(pullRequest.grepInvert).toEqual(/@after-deploy/);
    expect(pullRequest.grep).toBeUndefined();
  });
});
