/**
 * The OnePlus phone config's per-test limit (shyden-labs/ShyTalk#185): real
 * mail took 48 s on 2026-11-13, so each test gets 180 s (Shyden's choice),
 * above the mail reader's own ceiling.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { MAIL_CEILING_MS } from '../phones/test-mailbox.ts';

// The config is loaded once, as the file loads: inside the test, loading Playwright took 1,461 ms on a full
// unit run (2026-11-14), past the 1 s a unit test may take. A computed specifier: the config is loaded for
// real, but the root type check never pulls in Playwright's DOM-typed declarations (tests/end-to-end has its own
// tsconfig with the DOM lib).
vi.stubEnv('PHONE_BASE_URL', 'https://phone.example.test');
vi.stubEnv('E2E_CDP_ENDPOINT', 'http://127.0.0.1:9');
vi.stubEnv('E2E_DEV_PASS', 'the-dev-pass');
const configUrl = new URL('../end-to-end/oneplus.config.ts', import.meta.url).href;
const { default: config } = (await import(/* @vite-ignore */ configUrl)) as {
  default: { timeout?: number; use?: { httpCredentials?: unknown; storageState?: unknown } };
};

describe('the OnePlus phone config', () => {
  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('gives each test 180 s, more than the mail reader waits for a mail', () => {
    expect(config.timeout).toBe(180_000);
    expect(MAIL_CEILING_MS).toBe(120_000);
    expect(config.timeout).toBeGreaterThan(MAIL_CEILING_MS);
  });

  // shyden-labs/ShyTalk#314: DEV's door lets in only a DEV pass and no environment asks for a site password, so
  // Chrome starts holding the run's machine pass as the door's own cookie, for the address's host alone.
  it('starts Chrome holding the run’s DEV pass as the door’s cookie, and answers no password box', () => {
    expect(config.use?.httpCredentials).toBeUndefined();
    expect(config.use?.storageState).toEqual({
      cookies: [
        {
          name: '__Host-devpass',
          value: 'the-dev-pass',
          domain: 'phone.example.test',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    });
  });
});
