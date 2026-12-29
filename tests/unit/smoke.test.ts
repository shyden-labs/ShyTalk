import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { openChromium } from '../../scripts/smoke-browser.ts';
import { addressOf } from '../../scripts/smoke-pass.ts';
import {
  LIVE,
  main,
  parsePlan,
  runChecks,
  type Browser,
  type Deps,
  type DrawnCheck,
  type DrawnResult,
  type Plan,
  type ReadyCheck,
} from '../../scripts/smoke.ts';

/**
 * The after-deploy smoke (shyden-labs/repo-template#243; Shyden 2026-11-30: "the smoke test
 * happens after the deploy is completed to ensure that it is healthy"). A few fast checks
 * the project declares in smoke-checks.json, run at once under one time ceiling with no
 * retry, each failure naming the check and what it got. On a DEV door the step mints a
 * machine pass first and sends it to that host alone. Every request and the browser are
 * stood in: a unit test reaches no service.
 */

const HOST = 'dev.example.com';
const ADDRESS = new URL(`https://${HOST}`);
const PASS = 'v1.2026-11.payload.signature';

interface Call {
  url: string;
  init: RequestInit;
}

/** A stand-in fetch answering each URL from the table, recording every call. */
function fakeFetch(answers: Record<string, () => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetchFn = vi.fn((input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const answer = answers[url];
    if (answer === undefined) return Promise.reject(new TypeError(`fetch failed: no stand-in for ${url}`));
    return Promise.resolve().then(answer);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

const html =
  (body: string, status = 200) =>
  () =>
    new Response(body, { status, headers: { 'content-type': 'text/html' } });

const CLEAN: DrawnResult[] = [
  { scheme: 'light', problems: [] },
  { scheme: 'dark', problems: [] },
];

function fakeBrowser(result: { ok: boolean; got: string }, drawnResults: DrawnResult[] = CLEAN) {
  const browser: Browser & {
    seen: { url: string; check: ReadyCheck; timeoutMs: number }[];
    seenDrawn: { url: string; check: DrawnCheck; timeoutMs: number }[];
    closed: number;
  } = {
    seen: [],
    seenDrawn: [],
    closed: 0,
    ready(url, check, timeoutMs) {
      browser.seen.push({ url: String(url), check, timeoutMs });
      return Promise.resolve(result);
    },
    drawn(url, check, timeoutMs) {
      browser.seenDrawn.push({ url: String(url), check, timeoutMs });
      return Promise.resolve(drawnResults);
    },
    close() {
      browser.closed += 1;
      return Promise.resolve();
    },
  };
  return browser;
}

function deps(fetchFn: typeof fetch, browser = fakeBrowser({ ok: true, got: 'Ready' })) {
  const lines: string[] = [];
  const opened: ({ host: string; value: string } | undefined)[] = [];
  const d: Deps = {
    fetch: fetchFn,
    openBrowser: (pass) => {
      opened.push(pass);
      return Promise.resolve(browser);
    },
    now: () => 0,
    log: (line) => lines.push(line),
    readFile: () => JSON.stringify(PLAN),
  };
  return { d, lines, opened, browser };
}

const PAGE = { kind: 'page', name: 'home page', path: '/', marker: '<title>Example</title>' } as const;
const SIGNIN = { kind: 'signin', name: 'sign-in page', path: '/sign-in', marker: 'Sign in' } as const;
const READY = { kind: 'ready', name: 'support status', path: '/', role: 'status', label: 'Support status', text: 'Ready' } as const;
// The selector form, for another product's embedded piece (shyden-labs/repo-template#246).
const PIECE = { kind: 'ready', name: 'embedded piece', path: '/', selector: 'shydesk-support[data-state="ready"]' } as const;
// Another product's piece drawn in light and dark, with Turnstile's token filled and no CSP violation (shyden-labs/ShyTalk#700).
const DRAWN = {
  kind: 'drawn',
  name: 'support form',
  path: '/support',
  selector: 'shydesk-support form',
  filled: '[name="cf-turnstile-response"]',
} as const;
// DEV answers each address live answers with the same page (shyden-labs/ShyTalk#741).
const LIVE_CHECK = { kind: 'live', name: 'home as live', path: '/', live: 'https://live.example' } as const;
const LIVE_HOME = 'https://live.example/';
const HOLDING_PAGE =
  '<html><head><title>Example</title></head><body><main><h1 class="wordmark">Ex<span>ample</span></h1></main></body></html>';
const PLAN: Plan = { ceilingSeconds: 30, checks: [PAGE, SIGNIN, READY, PIECE, DRAWN] };

const HOME = `https://${HOST}/`;
const SIGNIN_URL = `https://${HOST}/sign-in`;
const SUPPORT = `https://${HOST}/support`;
const healthy = {
  [HOME]: html('<html><title>Example</title></html>'),
  [SIGNIN_URL]: html('<h1>Sign in</h1><form method="post"></form>'),
};

afterEach(() => {
  vi.useRealTimers();
});

describe('parsePlan', () => {
  it('reads a plan of every kind', () => {
    expect(parsePlan(JSON.stringify(PLAN), 'smoke-checks.json')).toEqual(PLAN);
  });

  it('refuses a file that is not JSON', () => {
    expect(parsePlan('{', 'smoke-checks.json')).toEqual(['smoke-checks.json is not JSON']);
  });

  it.each([[0], [301], [1.5], ['30'], [undefined]])('refuses a ceiling of %j', (ceilingSeconds) => {
    expect(parsePlan(JSON.stringify({ ceilingSeconds, checks: [PAGE] }), 'f.json')).toEqual([
      'f.json: ceilingSeconds must be a whole number of seconds from 1 to 300',
    ]);
  });

  it('refuses a plan that is not an object', () => {
    expect(parsePlan('[]', 'f.json')).toEqual(['f.json must hold an object with ceilingSeconds and checks']);
  });

  // An inline empty list, not the shipped file, so a project that has declared its checks keeps
  // this test unchanged (shyden-labs/repo-template#248).
  it('refuses a smoke-checks.json that declares no checks yet, as the template ships it', () => {
    expect(parsePlan(JSON.stringify({ ceilingSeconds: 60, checks: [] }), 'smoke-checks.json')).toEqual([
      'smoke-checks.json declares no checks: list the few fast checks that prove this deploy healthy (README, "After each deploy")',
    ]);
  });

  it('refuses checks that are not a list', () => {
    expect(parsePlan(JSON.stringify({ ceilingSeconds: 30, checks: {} }), 'f.json')).toEqual([
      'f.json declares no checks: list the few fast checks that prove this deploy healthy (README, "After each deploy")',
    ]);
  });

  it.each([
    [{ ...PAGE, kind: 'ping' }, 'f.json check 1: kind must be page, signin, ready, drawn or live'],
    ['page', 'f.json check 1: kind must be page, signin, ready, drawn or live'],
    [{ ...PAGE, name: '' }, 'f.json check 1: name must be a non-empty string'],
    [{ ...LIVE_CHECK, live: '' }, 'f.json check 1: live must be an https origin'],
    [{ ...LIVE_CHECK, live: 7 }, 'f.json check 1: live must be an https origin'],
    [{ ...LIVE_CHECK, live: undefined }, 'f.json check 1: live must be an https origin'],
    [{ ...LIVE_CHECK, live: 'http://site.example' }, 'f.json check 1: live must be an https origin'],
    [{ ...LIVE_CHECK, live: 'https://site.example/privacy' }, 'f.json check 1: live must be an https origin'],
    [{ ...PAGE, path: 'about' }, 'f.json check 1: path must start with one /'],
    [{ ...PAGE, path: '//evil.example/' }, 'f.json check 1: path must start with one /'],
    [{ ...PAGE, marker: '' }, 'f.json check 1: marker must be a non-empty string'],
    [{ ...SIGNIN, marker: 7 }, 'f.json check 1: marker must be a non-empty string'],
    [{ ...READY, role: '' }, 'f.json check 1: role must be a non-empty string'],
    [{ ...READY, label: undefined }, 'f.json check 1: label must be a non-empty string'],
    [{ ...READY, text: '' }, 'f.json check 1: text must be a non-empty string'],
    [{ ...PIECE, selector: '' }, 'f.json check 1: selector must be a non-empty string'],
    [{ ...PIECE, selector: 7 }, 'f.json check 1: selector must be a non-empty string'],
    [{ ...READY, selector: 'x' }, 'f.json check 1: a ready check takes selector, or role, label and text, not both'],
    [{ ...PIECE, text: 'Ready' }, 'f.json check 1: a ready check takes selector, or role, label and text, not both'],
    [{ kind: 'ready', name: 'n', path: '/' }, 'f.json check 1: a ready check needs selector, or role, label and text'],
    [{ ...DRAWN, selector: '' }, 'f.json check 1: selector must be a non-empty string'],
    [{ ...DRAWN, selector: undefined }, 'f.json check 1: selector must be a non-empty string'],
    [{ ...DRAWN, filled: '' }, 'f.json check 1: filled, when given, must be a non-empty string'],
    [{ ...DRAWN, filled: 7 }, 'f.json check 1: filled, when given, must be a non-empty string'],
  ])('refuses %j', (check, error) => {
    expect(parsePlan(JSON.stringify({ ceilingSeconds: 30, checks: [check] }), 'f.json')).toEqual([error]);
  });

  it('reads a drawn check with no field to fill', () => {
    const { filled: _filled, ...unfilled } = DRAWN;
    const plan = { ceilingSeconds: 30, checks: [unfilled] };
    expect(parsePlan(JSON.stringify(plan), 'f.json')).toEqual(plan);
  });

  it('refuses two checks with one name', () => {
    expect(parsePlan(JSON.stringify({ ceilingSeconds: 30, checks: [PAGE, PAGE] }), 'f.json')).toEqual([
      'f.json check 2: name "home page" is used twice',
    ]);
  });
});

describe('runChecks', () => {
  it('passes a healthy deploy, opening one browser for the ready check and closing it', async () => {
    const { fetchFn } = fakeFetch(healthy);
    const { d, opened, browser } = deps(fetchFn);
    expect(await runChecks(PLAN, { address: ADDRESS }, d)).toEqual([]);
    expect({ opened, seen: browser.seen, seenDrawn: browser.seenDrawn, closed: browser.closed }).toEqual({
      opened: [undefined],
      seen: [
        { url: HOME, check: READY, timeoutMs: 28_000 },
        { url: HOME, check: PIECE, timeoutMs: 28_000 },
      ],
      seenDrawn: [{ url: SUPPORT, check: DRAWN, timeoutMs: 28_000 }],
      closed: 1,
    });
  });

  it('names a page that answers other than 200', async () => {
    const { fetchFn } = fakeFetch({ [HOME]: html('down', 503) });
    expect(await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home page: expected 200 from ${HOME}, got 503`,
    ]);
  });

  it('follows no redirect, so a redirect is a failure and no pass leaves the host', async () => {
    const { fetchFn, calls } = fakeFetch({
      [HOME]: () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
    });
    expect(await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS, pass: PASS }, deps(fetchFn).d)).toEqual([
      `home page: expected 200 from ${HOME}, got 302`,
    ]);
    expect(calls.map((c) => [c.url, c.init.redirect])).toEqual([[HOME, 'manual']]);
  });

  it('names a page missing its marker, quoting how it began', async () => {
    const { fetchFn } = fakeFetch({ [HOME]: html(`<html>   <p>Maintenance\n\n${'x'.repeat(200)}</p>`) });
    const [failure] = await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS }, deps(fetchFn).d);
    expect(failure).toBe(`home page: ${HOME} did not hold "<title>Example</title>"; it began "<html> <p>Maintenance ${'x'.repeat(98)}"`);
  });

  it('passes a sign-in page holding its marker and a form, and names one without a form', async () => {
    const plan: Plan = { ceilingSeconds: 30, checks: [SIGNIN] };
    expect(await runChecks(plan, { address: ADDRESS }, deps(fakeFetch(healthy).fetchFn).d)).toEqual([]);
    const { fetchFn } = fakeFetch({ [SIGNIN_URL]: html('<h1>Sign in</h1> coming soon') });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([`sign-in page: ${SIGNIN_URL} held no sign-in form`]);
  });

  it('names a ready check that did not reach its text, with what it read, and still closes the browser', async () => {
    const browser = fakeBrowser({ ok: false, got: 'Starting' });
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    expect(await runChecks({ ceilingSeconds: 30, checks: [READY] }, { address: ADDRESS }, d)).toEqual([
      `support status: the status "Support status" on ${HOME} never read "Ready"; it read "Starting"`,
    ]);
    expect(browser.closed).toBe(1);
  });

  it('names a selector check that never matched, with what the page held', async () => {
    const browser = fakeBrowser({ ok: false, got: 'data-state on the page: shydesk-support "failed"' });
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    expect(await runChecks({ ceilingSeconds: 30, checks: [PIECE] }, { address: ADDRESS }, d)).toEqual([
      `embedded piece: nothing on ${HOME} matched shydesk-support[data-state="ready"]; data-state on the page: shydesk-support "failed"`,
    ]);
  });

  it('names a page the browser could not load', async () => {
    const browser = fakeBrowser({ ok: true, got: 'Ready' });
    browser.ready = () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED'));
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    expect(await runChecks({ ceilingSeconds: 30, checks: [READY] }, { address: ADDRESS }, d)).toEqual([
      `support status: ${HOME} did not load in the browser (net::ERR_NAME_NOT_RESOLVED)`,
    ]);
  });

  it('names each colour scheme’s problems with a drawn check, and still closes the browser', async () => {
    const browser = fakeBrowser({ ok: true, got: 'Ready' }, [
      { scheme: 'light', problems: [] },
      {
        scheme: 'dark',
        problems: ['[name="cf-turnstile-response"] held no value', 'Content Security Policy violation: style-src-attr inline'],
      },
    ]);
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    expect(await runChecks({ ceilingSeconds: 30, checks: [DRAWN] }, { address: ADDRESS }, d)).toEqual([
      `support form (dark) on ${SUPPORT}: [name="cf-turnstile-response"] held no value`,
      `support form (dark) on ${SUPPORT}: Content Security Policy violation: style-src-attr inline`,
    ]);
    expect(browser.closed).toBe(1);
  });

  it('opens a browser for a drawn check alone', async () => {
    const { d, opened } = deps(fakeFetch({}).fetchFn);
    expect(await runChecks({ ceilingSeconds: 30, checks: [DRAWN] }, { address: ADDRESS }, d)).toEqual([]);
    expect(opened).toEqual([undefined]);
  });

  it('names a drawn page the browser could not load', async () => {
    const browser = fakeBrowser({ ok: true, got: 'Ready' });
    browser.drawn = () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED'));
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    expect(await runChecks({ ceilingSeconds: 30, checks: [DRAWN] }, { address: ADDRESS }, d)).toEqual([
      `support form: ${SUPPORT} did not load in the browser (net::ERR_NAME_NOT_RESOLVED)`,
    ]);
  });

  it('names a browser that failed to start for a drawn check', async () => {
    const { d } = deps(fakeFetch({}).fetchFn);
    d.openBrowser = () => Promise.reject(new Error('chromium is not installed'));
    expect(await runChecks({ ceilingSeconds: 30, checks: [DRAWN] }, { address: ADDRESS }, d)).toEqual([
      'support form: the browser did not start (chromium is not installed)',
    ]);
  });

  it('opens no browser when no check needs one', async () => {
    const { d, opened } = deps(fakeFetch(healthy).fetchFn);
    await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS }, d);
    expect(opened).toEqual([]);
  });

  it('names a page that gave no answer, with the error', async () => {
    const { fetchFn } = fakeFetch({});
    expect(await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home page: no answer from ${HOME} (fetch failed: no stand-in for ${HOME})`,
    ]);
  });

  it('names a browser that failed to start', async () => {
    const { d } = deps(fakeFetch({}).fetchFn);
    d.openBrowser = () => Promise.reject(new Error('chromium is not installed'));
    expect(await runChecks({ ceilingSeconds: 30, checks: [READY] }, { address: ADDRESS }, d)).toEqual([
      'support status: the browser did not start (chromium is not installed)',
    ]);
  });

  it('fails every check still running at the ceiling, with no retry, and aborts its request', async () => {
    vi.useFakeTimers();
    const { fetchFn, calls } = fakeFetch({
      [HOME]: () => new Promise<Response>(() => undefined),
      [SIGNIN_URL]: html('<h1>Sign in</h1><form></form>'),
    });
    const run = runChecks({ ceilingSeconds: 5, checks: [PAGE, SIGNIN] }, { address: ADDRESS }, deps(fetchFn).d);
    await vi.advanceTimersByTimeAsync(4_999);
    const signal = calls[0]?.init.signal ?? undefined;
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await run).toEqual(['home page: no result within the 5 s ceiling']);
    expect({ aborted: signal?.aborted, calls: calls.map((c) => c.url) }).toEqual({ aborted: true, calls: [HOME, SIGNIN_URL] });
  });

  // 2 s short of the ceiling, so a ready check that never comes names what the element read.
  it('gives the browser the time left before the ceiling, less 2 s, and at least 1 s', async () => {
    const browser = fakeBrowser({ ok: true, got: 'Ready' });
    const { d } = deps(fakeFetch({}).fetchFn, browser);
    let clock = 1_000_000;
    d.now = () => (clock += 2_000);
    await runChecks({ ceilingSeconds: 30, checks: [READY] }, { address: ADDRESS }, d);
    expect(browser.seen.map((s) => s.timeoutMs)).toEqual([26_000]);
    clock = 1_000_000;
    d.now = () => (clock += 28_500);
    await runChecks({ ceilingSeconds: 30, checks: [READY] }, { address: ADDRESS }, d);
    expect(browser.seen.map((s) => s.timeoutMs)).toEqual([26_000, 1_000]);
  });

  it('sends the pass as X-Dev-Pass on every check to the host, and to nothing else', async () => {
    const { fetchFn, calls } = fakeFetch(healthy);
    const { d, opened } = deps(fetchFn);
    await runChecks(PLAN, { address: ADDRESS, pass: PASS }, d);
    expect(calls.map((c) => [new URL(c.url).host, new Headers(c.init.headers).get('x-dev-pass')])).toEqual([
      [HOST, PASS],
      [HOST, PASS],
    ]);
    expect(opened).toEqual([{ host: HOST, value: PASS }]);
  });

  it('sends no pass header when there is no pass', async () => {
    const { fetchFn, calls } = fakeFetch(healthy);
    await runChecks({ ceilingSeconds: 30, checks: [PAGE] }, { address: ADDRESS }, deps(fetchFn).d);
    expect(new Headers(calls[0]?.init.headers).has('x-dev-pass')).toBe(false);
  });
});

describe('runChecks, a live check (shyden-labs/ShyTalk#741)', () => {
  const plan: Plan = { ceilingSeconds: 30, checks: [LIVE_CHECK] };

  it('accepts a live check', () => {
    expect(parsePlan(JSON.stringify(plan), 'f.json')).toEqual(plan);
  });

  it('passes when DEV answers the status, title and heading live answers, whatever else the page holds', async () => {
    const { fetchFn, calls } = fakeFetch({
      [LIVE_HOME]: html(HOLDING_PAGE),
      [HOME]: html(HOLDING_PAGE.replace('<main>', '<main><p>new on DEV</p>')),
    });
    expect(await runChecks(plan, { address: ADDRESS, pass: PASS }, deps(fetchFn).d)).toEqual([]);
    expect(calls.map(({ url, init }) => [url, new Headers(init.headers).get('X-Dev-Pass'), init.redirect])).toEqual([
      [LIVE_HOME, null, 'manual'],
      [HOME, PASS, 'manual'],
    ]);
  });

  it('names the address where DEV answers another status', async () => {
    const { fetchFn } = fakeFetch({ [LIVE_HOME]: html(HOLDING_PAGE), [HOME]: html('gone', 404) });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home as live: ${HOME} answered 404, live ${LIVE_HOME} answered 200`,
    ]);
  });

  it('names the address where DEV answers another page', async () => {
    const { fetchFn } = fakeFetch({
      [LIVE_HOME]: html(HOLDING_PAGE),
      [HOME]: html('<html><title>Example</title><h1>Learn   languages</h1></html>'),
    });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home as live: ${HOME} is the page "Example" / "Learn languages", live ${LIVE_HOME} is "Example" / "Example"`,
    ]);
  });

  it('tells a page with no title or heading from one with them', async () => {
    const { fetchFn } = fakeFetch({ [LIVE_HOME]: html(HOLDING_PAGE), [HOME]: html('<p>plain</p>') });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home as live: ${HOME} is the page "" / "", live ${LIVE_HOME} is "Example" / "Example"`,
    ]);
  });

  it('names a live address that does not answer', async () => {
    const { fetchFn } = fakeFetch({ [HOME]: html(HOLDING_PAGE) });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home as live: no answer from ${LIVE_HOME} (fetch failed: no stand-in for ${LIVE_HOME})`,
    ]);
  });

  it('names a DEV address that does not answer', async () => {
    const { fetchFn } = fakeFetch({ [LIVE_HOME]: html(HOLDING_PAGE) });
    expect(await runChecks(plan, { address: ADDRESS }, deps(fetchFn).d)).toEqual([
      `home as live: no answer from ${HOME} (fetch failed: no stand-in for ${HOME})`,
    ]);
  });
});

describe('main', () => {
  const DEV_ENV = { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_DEV_DOOR: 'true', DEV_PASS: PASS };

  it('passes a healthy DEV deploy with its pass, printing each check and returning 0', async () => {
    const { fetchFn } = fakeFetch(healthy);
    const { d, lines } = deps(fetchFn);
    expect(await main([], DEV_ENV, d)).toBe(0);
    expect(lines).toEqual([
      `Smoke checks on ${HOME}, ceiling 30 s:`,
      'ok: home page',
      'ok: sign-in page',
      'ok: support status',
      'ok: embedded piece',
      'ok: support form',
    ]);
  });

  it('fails a broken deploy, naming each broken check, and never prints the pass', async () => {
    const { fetchFn } = fakeFetch({ [HOME]: html(PASS, 500) });
    const { d, lines } = deps(fetchFn, fakeBrowser({ ok: false, got: PASS }));
    expect(await main([], DEV_ENV, d)).toBe(1);
    expect(lines.filter((l) => l.startsWith('::error'))).toEqual([
      `::error title=Smoke check failed::home page: expected 200 from ${HOME}, got 500`,
      `::error title=Smoke check failed::sign-in page: no answer from ${SIGNIN_URL} (fetch failed: no stand-in for ${SIGNIN_URL})`,
      `::error title=Smoke check failed::support status: the status "Support status" on ${HOME} never read "Ready"; it read "[the DEV pass]"`,
      `::error title=Smoke check failed::embedded piece: nothing on ${HOME} matched shydesk-support[data-state="ready"]; [the DEV pass]`,
    ]);
    expect(lines.join('\n')).not.toContain(PASS);
  });

  it('prints no ok line for a drawn check that failed in one colour scheme', async () => {
    const { fetchFn } = fakeFetch(healthy);
    const browser = fakeBrowser({ ok: true, got: 'Ready' }, [
      { scheme: 'light', problems: [] },
      { scheme: 'dark', problems: ['Content Security Policy violation: style-src-attr inline'] },
    ]);
    const { d, lines } = deps(fetchFn, browser);
    expect(await main([], DEV_ENV, d)).toBe(1);
    expect(lines).not.toContain('ok: support form');
    expect(lines).toContain(
      `::error title=Smoke check failed::support form (dark) on ${SUPPORT}: Content Security Policy violation: style-src-attr inline`,
    );
  });

  it('reads the checks from SMOKE_CHECKS when set, else smoke-checks.json', async () => {
    const { d } = deps(fakeFetch(healthy).fetchFn);
    const read: string[] = [];
    d.readFile = (file) => {
      read.push(file);
      return JSON.stringify({ ceilingSeconds: 30, checks: [PAGE] });
    };
    await main([], { SMOKE_ADDRESS: 'https://example.com', SMOKE_CHECKS: 'site/checks.json' }, d);
    await main([], { SMOKE_ADDRESS: 'https://example.com' }, d);
    expect(read).toEqual(['site/checks.json', 'smoke-checks.json']);
  });

  // DEV's own checks sit in a second file, read on DEV alone: ShyDesk's fixture ticket and appeal exist on DEV only
  // (shyden-labs/ShyTalk#700).
  it('reads every file SMOKE_CHECKS lists, comma separated, running all their checks under the longest ceiling', async () => {
    const { fetchFn } = fakeFetch(healthy);
    const { d, lines } = deps(fetchFn);
    const files: Record<string, unknown> = {
      'all.json': { ceilingSeconds: 45, checks: [PAGE] },
      'dev.json': { ceilingSeconds: 30, checks: [SIGNIN] },
    };
    d.readFile = (file) => JSON.stringify(files[file]);
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_CHECKS: 'all.json,dev.json' }, d)).toBe(0);
    expect(lines).toEqual([`Smoke checks on ${HOME}, ceiling 45 s:`, 'ok: home page', 'ok: sign-in page']);
  });

  it('refuses a check name used in two of the files', async () => {
    const { d, lines } = deps(fakeFetch(healthy).fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [PAGE] });
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_CHECKS: 'all.json,dev.json' }, d)).toBe(1);
    expect(lines).toEqual(['::error title=Smoke check failed::dev.json: name "home page" is also used in all.json']);
  });

  it('fills a ${SMOKE_...} placeholder in a path from the environment, and never prints its value', async () => {
    const TOKEN = 'secret-ticket-token-1';
    const ticket = { ...PAGE, name: 'ticket page', path: '/support/ticket#t=${SMOKE_TICKET}' };
    const { fetchFn, calls } = fakeFetch({ [`https://${HOST}/support/ticket`]: html('<p>gone</p>') });
    const { d, lines } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [ticket] });
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_TICKET: TOKEN }, d)).toBe(1);
    expect(calls.map((call) => call.url)).toEqual([`https://${HOST}/support/ticket#t=${TOKEN}`]);
    expect(lines.join('\n')).not.toContain(TOKEN);
    expect(lines).toContain(
      '::error title=Smoke check failed::ticket page: no answer from https://dev.example.com/support/ticket#t=[SMOKE_TICKET] (fetch failed: no stand-in for https://dev.example.com/support/ticket#t=[SMOKE_TICKET])',
    );
  });

  it.each([
    [{}, 'f.json: ticket page needs SMOKE_TICKET, which is not set'],
    [{ SMOKE_TICKET: '' }, 'f.json: ticket page needs SMOKE_TICKET, which is not set'],
  ])('fails naming a placeholder whose variable is unset or empty (%j), before any check', async (env, error) => {
    const { fetchFn, calls } = fakeFetch(healthy);
    const { d, lines } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [{ ...PAGE, name: 'ticket page', path: '/t#${SMOKE_TICKET}' }] });
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_CHECKS: 'f.json', ...env }, d)).toBe(1);
    expect(lines).toEqual([`::error title=Smoke check failed::${error}`]);
    expect(calls).toEqual([]);
  });

  it('fills only placeholders named SMOKE_, so a checks file cannot read any other variable', async () => {
    const { fetchFn, calls } = fakeFetch(healthy);
    const { d, lines } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [{ ...PAGE, name: 'home', path: '/#${DEV_PASS}' }] });
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_CHECKS: 'f.json', DEV_PASS: PASS }, d)).toBe(1);
    expect(lines).toEqual(['::error title=Smoke check failed::f.json: home names ${DEV_PASS}; a placeholder is ${SMOKE_<NAME>}']);
    expect(calls).toEqual([]);
  });

  it('fails naming a bad address, the same way the pass step does', async () => {
    const { d, lines } = deps(fakeFetch({}).fetchFn);
    expect(await main([], {}, d)).toBe(1);
    expect(lines).toEqual([`::error title=Smoke check failed::${String(addressOf(undefined))}`]);
  });

  it('takes plain http on 127.0.0.1, where the rehearsal serves its fixture site', async () => {
    const { fetchFn, calls } = fakeFetch({ 'http://127.0.0.1:8080/': html('<title>Example</title>') });
    const { d } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [PAGE] });
    expect(await main([], { SMOKE_ADDRESS: 'http://127.0.0.1:8080' }, d)).toBe(0);
    expect(calls.map((c) => c.url)).toEqual(['http://127.0.0.1:8080/']);
  });

  it('fails a DEV door that has no pass, before any check', async () => {
    const { fetchFn, calls } = fakeFetch(healthy);
    const { d, lines } = deps(fetchFn);
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_DEV_DOOR: 'true' }, d)).toBe(1);
    expect(lines).toEqual([
      `::error title=Smoke check failed::${HOST} is a DEV door, but no DEV_PASS was minted: scripts/smoke-pass.ts runs first (docs/dev-pass.md)`,
    ]);
    expect(calls).toEqual([]);
  });

  it('sends no pass, even to a dev. host, when the deploy says there is no DEV door', async () => {
    const { fetchFn, calls } = fakeFetch({ [`https://${HOST}/`]: html('<title>Example</title>') });
    const { d } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [PAGE] });
    expect(await main([], { ...DEV_ENV, SMOKE_DEV_DOOR: 'false' }, d)).toBe(0);
    expect(calls.map((c) => [c.url, new Headers(c.init.headers).has('x-dev-pass')])).toEqual([[`https://${HOST}/`, false]]);
  });

  it('sends the pass to a DEV door whose host has no dev. prefix', async () => {
    const door = 'https://shydesk.shydesk-non-prod.workers.dev/';
    const { fetchFn, calls } = fakeFetch({ [door]: html('<title>Example</title>') });
    const { d } = deps(fetchFn);
    d.readFile = () => JSON.stringify({ ceilingSeconds: 30, checks: [PAGE] });
    expect(await main([], { ...DEV_ENV, SMOKE_ADDRESS: door }, d)).toBe(0);
    expect(calls.map((c) => [c.url, new Headers(c.init.headers).get('x-dev-pass')])).toEqual([[door, PASS]]);
  });

  it('fails naming each error in the checks file', async () => {
    const { d, lines } = deps(fakeFetch({}).fetchFn);
    d.readFile = () => '{';
    expect(await main([], { SMOKE_ADDRESS: 'https://example.com' }, d)).toBe(1);
    expect(lines).toEqual(['::error title=Smoke check failed::smoke-checks.json is not JSON']);
  });
});

describe('LIVE', () => {
  it('is the real network, browser and files', () => {
    expect({ fetch: LIVE.fetch, openBrowser: LIVE.openBrowser }).toEqual({ fetch: globalThis.fetch, openBrowser: openChromium });
    expect(LIVE.readFile('smoke-checks.json')).toBe(readFileSync('smoke-checks.json', 'utf8'));
  });

  it('reads the real clock', () => {
    const before = Date.now();
    const now = LIVE.now();
    expect(now >= before && now <= Date.now()).toBe(true);
  });

  it('prints to the real output', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    LIVE.log('ok: home page');
    expect(print.mock.calls).toEqual([['ok: home page']]);
    print.mockRestore();
  });
});
