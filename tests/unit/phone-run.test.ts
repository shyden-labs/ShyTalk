import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { runCases, phoneVerdict, capabilities, runPhones, type PhoneDeps, WDA_LOCAL_PORT } from '../phones/run.ts';
import type { IphoneCase, SafariPage } from '../phones/iphone-cases.ts';
import { countingCheck } from '../phones/check.ts';

/** Each environment's address, as the Worker's own settings give it: tests never name a door host. */
const WORKER = JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as {
  env: Record<'dev' | 'test' | 'prod', { vars: { SITE_ORIGIN: string } }>;
};
const DEV_ORIGIN = WORKER.env.dev.vars.SITE_ORIGIN;
const TEST_ORIGIN = WORKER.env.test.vars.SITE_ORIGIN;
const PROD_ORIGIN = WORKER.env.prod.vars.SITE_ORIGIN;

/**
 * The phone run (shyden-labs/ShyTalk#112 AC4, AC6): one command runs the end-to-end suite
 * suite on the OnePlus (Playwright over adb) and its Appium copy on the iPhone
 * Air, then holds both phones to the CI browsers' total with nothing skipped
 * or failed. Every process and request is stood in here.
 */

const page = { freshStart: () => Promise.resolve() } as unknown as SafariPage;
const passing = (title: string): IphoneCase => ({ title, run: () => Promise.resolve() });
const failing = (title: string, message: string): IphoneCase => ({ title, run: () => Promise.reject(new Error(message)) });
/** A case running `n` passing checks, then failing with `message` if one is given. */
const checking = (title: string, n: number, message?: string): IphoneCase => ({
  title,
  run: (_page, check = countingCheck()) => {
    for (let i = 0; i < n; i++) check.ok(true);
    return message === undefined ? Promise.resolve() : Promise.reject(new Error(message));
  },
});

/** A Playwright JSON report of `titles` on the OnePlus, each with `status`. */
const oneplusReport = (titles: string[], status = 'expected') => ({
  suites: [{ title: 'site.spec.ts', specs: titles.map((title) => ({ title, tests: [{ projectName: 'oneplus', status }] })) }],
});

describe('runCases', () => {
  it('runs every case in order, past a failure, recording each outcome and why', async () => {
    const results = await runCases([passing('a'), failing('b', 'expected 200, got 404'), passing('c')], page);
    expect(results).toEqual([
      { title: 'a', status: 'expected', assertions: 0 },
      { title: 'b', status: 'unexpected', error: 'expected 200, got 404', assertions: 0 },
      { title: 'c', status: 'expected', assertions: 0 },
    ]);
  });

  it('counts the checks each case ran, apart, a failed case counting those before it failed (shyden-labs/ShyTalk#180)', async () => {
    const results = await runCases([checking('a', 3), checking('b', 2, 'no visible navigation'), checking('c', 1)], page);
    expect(results.map(({ title, assertions }) => [title, assertions])).toEqual([
      ['a', 3],
      ['b', 2],
      ['c', 1],
    ]);
  });
});

describe('runCases: each case starts fresh', () => {
  it('starts each case from a fresh page, as each Playwright test gets a fresh context: run 8 left Safari signed in (#190)', async () => {
    const steps: string[] = [];
    const fresh = { freshStart: () => (steps.push('fresh'), Promise.resolve()) } as unknown as SafariPage;
    const stepping = (title: string): IphoneCase => ({ title, run: () => (steps.push(title), Promise.resolve()) });
    await runCases([stepping('a'), stepping('b')], fresh);
    expect(steps).toEqual(['fresh', 'a', 'fresh', 'b']);
  });

  it('records a case whose fresh start fails as failed, naming why, and runs the next', async () => {
    const fresh = { freshStart: () => Promise.reject(new Error('cookies not cleared')) } as unknown as SafariPage;
    const results = await runCases([passing('a'), passing('b')], fresh);
    expect(results).toEqual([
      { title: 'a', status: 'unexpected', error: 'cookies not cleared', assertions: 0 },
      { title: 'b', status: 'unexpected', error: 'cookies not cleared', assertions: 0 },
    ]);
  });
});

describe('phoneVerdict', () => {
  it('passes when both phones ran the CI total and every test passed, printing each total', () => {
    const verdict = phoneVerdict(
      oneplusReport(['a', 'b']),
      { a: 3, b: 1 },
      [
        { title: 'a', status: 'expected', assertions: 3 },
        { title: 'b', status: 'expected', assertions: 1 },
      ],
      2,
    );
    expect(verdict).toEqual({
      lines: [
        'oneplus: 2 tests, 0 skipped',
        'iphone-air: 2 tests, 0 skipped',
        'assertions in "a": oneplus 3, iphone-air 3',
        'assertions in "b": oneplus 1, iphone-air 1',
      ],
      errors: [],
    });
  });

  it('fails on a test whose checks the phones counted differently, or one phone did not count (shyden-labs/ShyTalk#180)', () => {
    const verdict = phoneVerdict(
      oneplusReport(['a', 'b']),
      { a: 3 },
      [
        { title: 'a', status: 'expected', assertions: 2 },
        { title: 'b', status: 'expected', assertions: 1 },
      ],
      2,
    );
    expect(verdict.errors).toEqual([
      '"a" ran different numbers of assertions: oneplus 3, iphone-air 2',
      '"b" ran different numbers of assertions: oneplus none, iphone-air 1',
    ]);
  });

  it('fails on a phone short of the CI total', () => {
    const verdict = phoneVerdict(oneplusReport(['a', 'b']), { a: 0 }, [{ title: 'a', status: 'expected', assertions: 0 }], 2);
    expect(verdict.errors).toContain('iphone-air ran 1 tests, the CI browsers each run 2');
  });

  it('fails naming each failed test on either phone, with the iPhone’s reason', () => {
    const verdict = phoneVerdict(
      oneplusReport(['a'], 'unexpected'),
      { a: 0 },
      [{ title: 'a', status: 'unexpected', error: 'no visible navigation', assertions: 0 }],
      1,
    );
    expect(verdict.errors).toEqual(['oneplus failed "a"', 'iphone-air failed "a": no visible navigation']);
  });

  it('fails on a skipped test, and on a flaky one, which a retry would hide', () => {
    expect(
      phoneVerdict(oneplusReport(['a'], 'skipped'), { a: 0 }, [{ title: 'a', status: 'expected', assertions: 0 }], 1).errors,
    ).toContain('oneplus skipped "a"');
    expect(phoneVerdict(oneplusReport(['a'], 'flaky'), { a: 0 }, [{ title: 'a', status: 'expected', assertions: 0 }], 1).errors).toContain(
      'oneplus failed "a"',
    );
  });
});

describe('capabilities', () => {
  it('asks Appium for Safari on that iPhone, signed by this Mac’s team, with both logs and never the performance log', () => {
    const caps = capabilities('00008150-ABC');
    expect(caps).toMatchObject({
      platformName: 'iOS',
      browserName: 'Safari',
      'appium:automationName': 'XCUITest',
      'appium:udid': '00008150-ABC',
      'appium:xcodeOrgId': '2YV2Y2GFD3',
      'appium:xcodeSigningId': 'Apple Development',
      'appium:updatedWDABundleId': 'com.shyden.WebDriverAgentRunner',
      'appium:showSafariConsoleLog': true,
      // A press is a real tap on the screen, never a script's click (global rule 2026-10-31).
      'appium:nativeWebTap': true,
      'appium:showSafariNetworkLog': true,
    });
    // Measured 2026-11-06: the performance log crashes appium-xcuitest-driver 11.11.2.
    expect(caps).not.toHaveProperty('appium:enablePerformanceLogging');
  });

  it('gives the real iPhone its own local WebDriverAgent port, never the simulators’ 8100 (shyden-labs/ShyTalk#224)', () => {
    // 2026-11-16: a simulator's WebDriverAgent held the Mac's port 8100 and the iPhone's session was refused.
    expect(capabilities('00008150-ABC')).toMatchObject({ 'appium:wdaLocalPort': WDA_LOCAL_PORT });
    expect(WDA_LOCAL_PORT).toBe(8199);
  });
});

/** Every step the run takes, as a stand-in that logs each one. */
function deps(overrides: Partial<PhoneDeps> = {}): PhoneDeps & { steps: string[] } {
  const steps: string[] = [];
  const step =
    <T = undefined>(name: string, answer?: T) =>
    (...args: unknown[]): Promise<T> => {
      steps.push(`${name} ${args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`.trim());
      return Promise.resolve(answer as T);
    };
  return {
    steps,
    mailboxPassword: step('mailbox password', 'secret'),
    devPass: (host: string) => (steps.push(`dev pass ${host}`), Promise.resolve(`pass-for-${host}`)),
    devSecret: (name: string) => (steps.push(`dev secret ${name}`), Promise.resolve(`${name}-value`)),
    forward: step('forward', 'http://127.0.0.1:9333'),
    cleanOneplus: step('clean oneplus'),
    unforward: step('unforward'),
    playwright: step('playwright', 0),
    readOneplusReport: () => (steps.push('read report'), Promise.resolve(oneplusReport(['a']))),
    readOneplusCounts: () => (steps.push('read counts'), Promise.resolve({ a: 2 })),
    iphoneUdid: step('udid', 'UDID-1'),
    wdaInstalled: step('wda installed', false),
    removeWda: step('remove wda'),
    startAppium: step('start appium'),
    openSession: step('open session', 's1'),
    page: (_session: string, address: string) => (
      steps.push(`page ${address}`),
      { ...page, clearSite: () => (steps.push('clear site'), Promise.resolve()) }
    ),
    closeSession: step('close session'),
    stopAppium: step('stop appium'),
    cases: [checking('a', 2)],
    print: (line: string) => void steps.push(`print ${line}`),
    onInterrupt: () => (steps.push('on interrupt'), () => void steps.push('off interrupt')),
    ...overrides,
  };
}

describe('runPhones', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('hands the test mailbox’s password from the Keychain to both phones’ runs', async () => {
    vi.stubEnv('TEST_MAILBOX_PASSWORD', undefined);
    const seen: (string | undefined)[] = [];
    const d = deps({
      playwright: () => (seen.push(process.env.TEST_MAILBOX_PASSWORD), Promise.resolve(0)),
      readOneplusCounts: () => Promise.resolve({ a: 0 }),
      cases: [{ title: 'a', run: () => (seen.push(process.env.TEST_MAILBOX_PASSWORD), Promise.resolve()) }],
    });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(0);
    expect(seen).toEqual(['secret', 'secret']);
  });

  it.each([
    [DEV_ORIGIN, 'dev'],
    [TEST_ORIGIN, 'test'],
  ])(
    'tells both phones’ runs that %s was built for %s, so a preview’s addresses are checked on it (shyden-labs/ShyTalk#198)',
    async (address, environment) => {
      vi.stubEnv('SITE_ENVIRONMENT', undefined);
      const seen: (string | undefined)[] = [];
      const d = deps({
        playwright: () => (seen.push(process.env.SITE_ENVIRONMENT), Promise.resolve(0)),
        readOneplusCounts: () => Promise.resolve({ a: 0 }),
        cases: [{ title: 'a', run: () => (seen.push(process.env.SITE_ENVIRONMENT), Promise.resolve()) }],
      });
      await expect(runPhones(address, d)).resolves.toBe(0);
      expect(seen).toEqual([environment, environment]);
    },
  );

  it('refuses an address that no environment serves, naming it, before touching a phone', async () => {
    const d = deps();
    await expect(runPhones('https://site.example', d)).resolves.toBe(1);
    expect(d.steps).toEqual(['print phone-e2e: https://site.example is the SITE_ORIGIN of no environment in workers/web/wrangler.json']);
  });

  // shyden-labs/ShyTalk#314: DEV's door lets in only a DEV pass, so the run mints a machine pass for DEV's host and
  // both phones' runs send it; DEV, TEST and production ask for no site password any more.
  it('hands a DEV machine pass, minted for the address’s own host, to both phones’ runs (shyden-labs/ShyTalk#314)', async () => {
    vi.stubEnv('E2E_DEV_PASS', undefined);
    vi.stubEnv('E2E_SITE_PASSWORD', undefined);
    const host = new URL(DEV_ORIGIN).host;
    const seen: (string | undefined)[] = [];
    const d = deps({
      playwright: () => (seen.push(process.env.E2E_DEV_PASS), Promise.resolve(0)),
      readOneplusCounts: () => Promise.resolve({ a: 0 }),
      cases: [{ title: 'a', run: () => (seen.push(process.env.E2E_DEV_PASS), Promise.resolve()) }],
    });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(0);
    expect(seen).toEqual([`pass-for-${host}`, `pass-for-${host}`]);
    expect(d.steps).toContain(`dev pass ${host}`);
    expect(process.env.E2E_SITE_PASSWORD).toBeUndefined();
  });

  it.each([TEST_ORIGIN, PROD_ORIGIN])('mints no DEV pass for %s, which has no DEV door (shyden-labs/ShyTalk#314)', async (address) => {
    vi.stubEnv('E2E_DEV_PASS', undefined);
    const seen: (string | undefined)[] = [];
    const d = deps({ playwright: () => (seen.push(process.env.E2E_DEV_PASS), Promise.resolve(0)) });
    await expect(runPhones(address, d)).resolves.toBe(0);
    expect(seen).toEqual([undefined]);
    expect(d.steps.filter((line) => line.startsWith('dev pass'))).toEqual([]);
    expect(d.steps).toContain(`page ${address}`);
  });

  it('fails naming why, before touching a phone, when no DEV pass can be minted (shyden-labs/ShyTalk#314)', async () => {
    const d = deps({ devPass: () => Promise.reject(new Error('machine-pass: refused, x-dev-pass-refused: audience')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toEqual(['mailbox password', 'print phone-e2e: machine-pass: refused, x-dev-pass-refused: audience']);
  });

  it('fails naming why, before touching a phone, when the Keychain gives no password', async () => {
    const d = deps({ mailboxPassword: () => Promise.reject(new Error('security: item not found')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toEqual(['print phone-e2e: security: item not found']);
  });

  it('hands DEV’s roadmap webhook and ShyDesk callback secrets from the Keychain to both phones’ runs on DEV (shyden-labs/ShyTalk#379)', async () => {
    vi.stubEnv('E2E_ROADMAP_WEBHOOK_SECRET', undefined);
    vi.stubEnv('E2E_SHYDESK_CALLBACK_SECRET', undefined);
    const seen: (string | undefined)[][] = [];
    const look = () => seen.push([process.env.E2E_ROADMAP_WEBHOOK_SECRET, process.env.E2E_SHYDESK_CALLBACK_SECRET]);
    const d = deps({
      playwright: () => (look(), Promise.resolve(0)),
      readOneplusCounts: () => Promise.resolve({ a: 0 }),
      cases: [{ title: 'a', run: () => (look(), Promise.resolve()) }],
    });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(0);
    expect(seen).toEqual([
      ['shytalk-dev-roadmap-webhook-secret-value', 'shytalk-dev-shydesk-callback-secret-value'],
      ['shytalk-dev-roadmap-webhook-secret-value', 'shytalk-dev-shydesk-callback-secret-value'],
    ]);
  });

  it.each([TEST_ORIGIN, PROD_ORIGIN])(
    'asks the Keychain for none of DEV’s secrets when the run targets %s (shyden-labs/ShyTalk#379)',
    async (address) => {
      vi.stubEnv('E2E_ROADMAP_WEBHOOK_SECRET', undefined);
      vi.stubEnv('E2E_SHYDESK_CALLBACK_SECRET', undefined);
      const d = deps();
      await expect(runPhones(address, d)).resolves.toBe(0);
      expect(d.steps.filter((line) => line.startsWith('dev secret'))).toEqual([]);
      expect(process.env.E2E_ROADMAP_WEBHOOK_SECRET).toBeUndefined();
      expect(process.env.E2E_SHYDESK_CALLBACK_SECRET).toBeUndefined();
    },
  );

  it('fails naming each of DEV’s secrets the Keychain lacks, before touching a phone, printing no value (shyden-labs/ShyTalk#379)', async () => {
    const d = deps({ devSecret: () => Promise.reject(new Error('security: item not found')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toEqual([
      'mailbox password',
      `dev pass ${new URL(DEV_ORIGIN).host}`,
      "print phone-e2e: DEV's secrets are missing from this Mac's Keychain: shytalk-dev-roadmap-webhook-secret (E2E_ROADMAP_WEBHOOK_SECRET), shytalk-dev-shydesk-callback-secret (E2E_SHYDESK_CALLBACK_SECRET)",
    ]);
  });

  it('fails naming only the DEV secret the Keychain lacks (shyden-labs/ShyTalk#379)', async () => {
    const d = deps({
      devSecret: (name) =>
        name === 'shytalk-dev-shydesk-callback-secret' ? Promise.reject(new Error('security: item not found')) : Promise.resolve('found'),
    });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.at(-1)).toBe(
      "print phone-e2e: DEV's secrets are missing from this Mac's Keychain: shytalk-dev-shydesk-callback-secret (E2E_SHYDESK_CALLBACK_SECRET)",
    );
    expect(d.steps.some((line) => line.includes('found'))).toBe(false);
  });

  it('runs the OnePlus, then the iPhone, then prints the verdict, and passes', async () => {
    const d = deps();
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(0);
    expect(d.steps).toEqual([
      'mailbox password',
      `dev pass ${new URL(DEV_ORIGIN).host}`,
      'dev secret shytalk-dev-roadmap-webhook-secret',
      'dev secret shytalk-dev-shydesk-callback-secret',
      'on interrupt',
      'forward',
      `playwright ${DEV_ORIGIN} http://127.0.0.1:9333`,
      `clean oneplus http://127.0.0.1:9333 ${DEV_ORIGIN}`,
      'unforward',
      'read report',
      'read counts',
      'udid',
      'wda installed UDID-1',
      'start appium',
      "print phone-e2e: Appium's full log: test-results/appium.log",
      'open session UDID-1',
      `page ${DEV_ORIGIN}`,
      'clear site',
      'close session s1',
      'stop appium',
      'remove wda UDID-1',
      'off interrupt',
      'print iphone-air: a passed',
      'print oneplus: 1 tests, 0 skipped',
      'print iphone-air: 1 tests, 0 skipped',
      'print assertions in "a": oneplus 2, iphone-air 2',
    ]);
  });

  it('refuses an address that is not https, before touching a phone', async () => {
    const d = deps();
    await expect(runPhones('http://site.example', d)).resolves.toBe(1);
    expect(d.steps).toEqual(['print phone-e2e: the address must start with https://, not http://site.example']);
  });

  it('gives the reason of a case that fails with something other than an Error', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the point: a case rejecting with a bare string
    const d = deps({ cases: [{ title: 'a', run: () => Promise.reject('the page went away') }] });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('print iphone-air: a FAILED: the page went away');
    expect(d.steps).toContain('print phone-e2e: iphone-air failed "a": the page went away');
  });

  it('fails, printing why, when a phone fails a test', async () => {
    const d = deps({ cases: [failing('a', 'no visible navigation')] });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('print iphone-air: a FAILED: no visible navigation');
    expect(d.steps).toContain('print phone-e2e: iphone-air failed "a": no visible navigation');
    // The iPhone's reason is Appium's last word; its full log holds what led there (shyden-labs/ShyTalk#221).
    expect(d.steps.at(-1)).toBe("print phone-e2e: the iPhone's failures in Appium's full log: test-results/appium.log");
  });

  it('names no Appium log when only the OnePlus failed (shyden-labs/ShyTalk#221)', async () => {
    const d = deps({ readOneplusReport: () => Promise.resolve(oneplusReport(['a'], 'unexpected')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.some((s) => s.includes("the iPhone's failures"))).toBe(false);
  });

  it('removes the adb forward when Playwright cannot run, and fails naming why', async () => {
    const d = deps({ playwright: () => Promise.reject(new Error('npx not found')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toEqual([
      'mailbox password',
      `dev pass ${new URL(DEV_ORIGIN).host}`,
      'dev secret shytalk-dev-roadmap-webhook-secret',
      'dev secret shytalk-dev-shydesk-callback-secret',
      'on interrupt',
      'forward',
      `clean oneplus http://127.0.0.1:9333 ${DEV_ORIGIN}`,
      'unforward',
      'off interrupt',
      'print phone-e2e: npx not found',
    ]);
  });

  it('closes the session and stops Appium when a case throws outside its checks', async () => {
    const d = deps({
      page: () => {
        throw new Error('Safari went away');
      },
    });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.slice(-5)).toEqual([
      'close session s1',
      'stop appium',
      'remove wda UDID-1',
      'off interrupt',
      "print phone-e2e: Safari went away (Appium's full log: test-results/appium.log)",
    ]);
  });

  it('stops Appium when no session opens', async () => {
    const d = deps({ openSession: () => Promise.reject(new Error('WebDriverAgent did not start')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.slice(-4)).toEqual([
      'stop appium',
      'remove wda UDID-1',
      'off interrupt',
      "print phone-e2e: WebDriverAgent did not start (Appium's full log: test-results/appium.log)",
    ]);
    expect(d.steps.some((s) => s.startsWith('close session'))).toBe(false);
  });

  it('fails when the OnePlus run itself failed, even if its report reads clean', async () => {
    const d = deps({ playwright: () => Promise.resolve(1) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('print phone-e2e: Playwright exited 1 on the OnePlus');
  });

  it('fails naming the test when the iPhone ran a different number of checks than the OnePlus (shyden-labs/ShyTalk#180)', async () => {
    const d = deps({ cases: [checking('a', 1)] });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('print phone-e2e: "a" ran different numbers of assertions: oneplus 2, iphone-air 1');
  });

  it('fails naming why when the OnePlus counts cannot be read', async () => {
    const d = deps({ readOneplusCounts: () => Promise.reject(new Error('ENOENT: phone-oneplus-assertions.json')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.at(-1)).toBe('print phone-e2e: ENOENT: phone-oneplus-assertions.json');
  });

  it('runs the iPhone cases against the address it was given, with no password in it (shyden-labs/ShyTalk#262)', async () => {
    // Safari opened no page given the password in the address, and every failure line then printed the password
    // (iPhone Air, 2026-11-20): the iPhone waits for the shared device runner to answer the box (Shyden's ruling).
    const pageFor = vi.fn(() => page);
    await runPhones(TEST_ORIGIN, deps({ page: pageFor }));
    expect(pageFor).toHaveBeenCalledWith('s1', TEST_ORIGIN);
  });

  it('prints no line holding the DEV pass when an iPhone case fails naming its address (shyden-labs/ShyTalk#314)', async () => {
    const d = deps({
      page: (_session: string, address: string) => ({ ...page, goto: () => Promise.reject(new Error(`no document for ${address}`)) }),
      cases: [{ title: 'a', run: (p) => p.goto('/').then(() => undefined) }],
    });
    await runPhones(DEV_ORIGIN, d);
    expect(d.steps.some((line) => line.includes(`no document for ${DEV_ORIGIN}`))).toBe(true);
    expect(d.steps.filter((line) => line.includes(`pass-for-${new URL(DEV_ORIGIN).host}`))).toEqual([]);
  });
});

/**
 * Every phone run leaves each phone as it found it, on pass, failure and Ctrl-C (shyden-labs/ShyTalk#395): the
 * test site's own data in Chrome on the OnePlus and Safari on the iPhone, Chrome's debug-app flag, and a
 * WebDriverAgent the run installed. Nothing the run did not make is removed.
 */
describe('runPhones: clean-up (shyden-labs/ShyTalk#395)', () => {
  it('clears the site from Chrome before the forward goes, even when Playwright cannot run', async () => {
    const d = deps({ playwright: () => Promise.reject(new Error('npx not found')) });
    await expect(runPhones(TEST_ORIGIN, d)).resolves.toBe(1);
    const clean = d.steps.indexOf(`clean oneplus http://127.0.0.1:9333 ${TEST_ORIGIN}`);
    expect(clean).toBeGreaterThan(-1);
    expect(clean).toBeLessThan(d.steps.indexOf('unforward'));
  });

  it('still removes the forward and fails naming why when clearing Chrome fails', async () => {
    const d = deps({ cleanOneplus: () => Promise.reject(new Error('DevTools refused Storage.clearDataForOrigin')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('unforward');
    expect(d.steps).toContain('print phone-e2e: clean-up: DevTools refused Storage.clearDataForOrigin');
  });

  it('clears the site from Safari before the session closes, when a case fails too', async () => {
    const d = deps({ cases: [failing('a', 'no visible navigation')] });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.indexOf('clear site')).toBe(d.steps.indexOf('close session s1') - 1);
  });

  it('removes the WebDriverAgent it installed when no session opens', async () => {
    const d = deps({ openSession: () => Promise.reject(new Error('WebDriverAgent did not start')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps.indexOf('remove wda UDID-1')).toBe(d.steps.indexOf('stop appium') + 1);
  });

  it('removes the WebDriverAgent it installed when Appium cannot start', async () => {
    const d = deps({ startAppium: () => Promise.reject(new Error('Appium exited 1 before it was ready')) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('remove wda UDID-1');
  });

  it('keeps a WebDriverAgent that was on the iPhone before the run', async () => {
    const d = deps({ wdaInstalled: () => Promise.resolve(true) });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(0);
    expect(d.steps.some((s) => s.startsWith('remove wda'))).toBe(false);
  });

  it('on Ctrl-C during the OnePlus run, clears Chrome and removes the forward once, and again never', async () => {
    let interrupt: (() => Promise<void>) | undefined;
    let finish: (code: number) => void = () => undefined;
    const d = deps({
      onInterrupt: (handler) => ((interrupt = handler), () => undefined),
      playwright: () => new Promise<number>((resolve) => (finish = resolve)),
    });
    const running = runPhones(DEV_ORIGIN, d);
    await vi.waitFor(() => {
      expect(interrupt).toBeDefined();
      expect(d.steps).toContain('forward');
    });
    await interrupt?.();
    expect(d.steps.slice(-2)).toEqual([`clean oneplus http://127.0.0.1:9333 ${DEV_ORIGIN}`, 'unforward']);
    finish(130);
    await running;
    expect(d.steps.filter((s) => s.startsWith('clean oneplus'))).toHaveLength(1);
    expect(d.steps.filter((s) => s === 'unforward')).toHaveLength(1);
  });

  it('on Ctrl-C during the iPhone cases, clears Safari, closes the session, stops Appium and removes WebDriverAgent, in that order', async () => {
    let interrupt: (() => Promise<void>) | undefined;
    let finish: () => void = () => undefined;
    const d = deps({
      onInterrupt: (handler) => ((interrupt = handler), () => undefined),
      cases: [{ title: 'a', run: () => new Promise<void>((resolve) => (finish = resolve)) }],
    });
    const running = runPhones(DEV_ORIGIN, d);
    await vi.waitFor(() => {
      expect(d.steps).toContain(`page ${DEV_ORIGIN}`);
    });
    await interrupt?.();
    expect(d.steps.slice(-4)).toEqual(['clear site', 'close session s1', 'stop appium', 'remove wda UDID-1']);
    finish();
    await running;
    expect(d.steps.filter((s) => s === 'close session s1')).toHaveLength(1);
    expect(d.steps.filter((s) => s.startsWith('remove wda'))).toHaveLength(1);
  });

  it('names a clean-up step that fails with something other than an Error (shyden-labs/ShyTalk#395)', async () => {
    // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the point: a step rejecting with a bare string
    const d = deps({ removeWda: () => Promise.reject('devicectl went away') });
    await expect(runPhones(DEV_ORIGIN, d)).resolves.toBe(1);
    expect(d.steps).toContain('print phone-e2e: clean-up: devicectl went away');
  });

  it('undoes each step once when Ctrl-C comes while the run is already cleaning up (shyden-labs/ShyTalk#395)', async () => {
    let interrupt: (() => Promise<void>) | undefined;
    let cleared: () => void = () => undefined;
    const d = deps({
      onInterrupt: (handler) => ((interrupt = handler), () => undefined),
      playwright: () => Promise.reject(new Error('npx not found')),
      cleanOneplus: () => (d.steps.push('clean oneplus'), new Promise<void>((resolve) => (cleared = resolve))),
    });
    const running = runPhones(DEV_ORIGIN, d);
    await vi.waitFor(() => {
      expect(d.steps).toContain('clean oneplus');
    });
    const interrupted = interrupt?.();
    cleared();
    await interrupted;
    await running;
    expect(d.steps.filter((s) => s === 'unforward')).toHaveLength(1);
    expect(d.steps.filter((s) => s === 'clean oneplus')).toHaveLength(1);
  });
});
