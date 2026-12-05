import { describe, it, expect, vi, beforeEach } from 'vitest';
import { openChromium } from '../../scripts/smoke-browser.ts';

/**
 * The smoke's real browser (shyden-labs/repo-template#243 AC1c, AC2): headless Chromium, the
 * DEV pass as a host-only `__Host-devpass` cookie for the deployed host alone, and a ready
 * check that waits for an element with a role and accessible name to read its text. Playwright
 * is stood in: a unit test starts no browser.
 */

const launch = vi.hoisted(() => vi.fn<(options: unknown) => Promise<unknown>>());
vi.mock('@playwright/test', () => ({ chromium: { launch } }));

const HOST = 'dev.example.com';
const PASS = 'v1.2026-11.payload.signature';
const CHECK = { kind: 'ready', name: 'support status', path: '/', role: 'status', label: 'Support status', text: 'Ready' } as const;
const PIECE = { kind: 'ready', name: 'embedded piece', path: '/', selector: 'shydesk-support[data-state="ready"]' } as const;

/** An element as the page's evaluateAll hands it over: its tag and its data-state. */
const element = (localName: string, state: string) => ({ localName, dataset: { state } });

function standIn({
  waits = true,
  read = 'Starting',
  missing = false,
  states = [] as ReturnType<typeof element>[],
  unreadable = false,
}: { waits?: boolean; read?: string | null; missing?: boolean; states?: ReturnType<typeof element>[]; unreadable?: boolean } = {}) {
  const calls: unknown[][] = [];
  const first = {
    waitFor: vi.fn((options: unknown) => {
      calls.push(['waitFor', options]);
      return waits ? Promise.resolve() : Promise.reject(new Error('Timeout 30000ms exceeded'));
    }),
    textContent: vi.fn((options: unknown) => {
      calls.push(['textContent', options]);
      return missing ? Promise.reject(new Error('no element')) : Promise.resolve(read);
    }),
  };
  const byRole = {
    filter: vi.fn((options: unknown) => {
      calls.push(['filter', options]);
      return { first: () => first };
    }),
    first: () => first,
  };
  const page = {
    goto: vi.fn((url: string, options: unknown) => {
      calls.push(['goto', url, options]);
      return Promise.resolve(null);
    }),
    locator: vi.fn((selector: string) => {
      calls.push(['locator', selector]);
      return {
        first: () => first,
        evaluateAll: (read: (elements: unknown[]) => unknown) =>
          unreadable ? Promise.reject(new Error('page closed')) : Promise.resolve(read(states)),
      };
    }),
    getByRole: vi.fn((role: string, options: unknown) => {
      calls.push(['getByRole', role, options]);
      return byRole;
    }),
    close: vi.fn(() => {
      calls.push(['page.close']);
      return Promise.resolve();
    }),
  };
  const context = {
    addCookies: vi.fn((cookies: unknown) => {
      calls.push(['addCookies', cookies]);
      return Promise.resolve();
    }),
    newPage: vi.fn(() => Promise.resolve(page)),
  };
  const browser = {
    newContext: vi.fn(() => Promise.resolve(context)),
    close: vi.fn(() => {
      calls.push(['browser.close']);
      return Promise.resolve();
    }),
  };
  launch.mockImplementation((options) => {
    calls.push(['launch', options]);
    return Promise.resolve(browser);
  });
  return calls;
}

beforeEach(() => {
  launch.mockReset();
});

describe('openChromium', () => {
  it('launches headless Chromium and gives the pass to the deployed host alone, as a host-only cookie', async () => {
    const calls = standIn();
    await openChromium({ host: HOST, value: PASS });
    expect(calls).toEqual([
      ['launch', { headless: true }],
      ['addCookies', [{ name: '__Host-devpass', value: PASS, url: `https://${HOST}/`, secure: true, httpOnly: true, sameSite: 'Lax' }]],
    ]);
  });

  it('sets no cookie without a pass', async () => {
    const calls = standIn();
    await openChromium(undefined);
    expect(calls).toEqual([['launch', { headless: true }]]);
  });

  it('passes a ready check when the element reaches its text, closing its page', async () => {
    const calls = standIn();
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), CHECK, 20_000)).toEqual({ ok: true, got: 'Ready' });
    expect(calls.slice(1)).toEqual([
      ['goto', `https://${HOST}/`, { timeout: 20_000 }],
      ['getByRole', 'status', { name: 'Support status', exact: true }],
      ['filter', { hasText: 'Ready' }],
      ['waitFor', { state: 'visible', timeout: 20_000 }],
      ['page.close'],
    ]);
  });

  it('names what the element read when it never reached its text', async () => {
    standIn({ waits: false, read: '  Starting \n' });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), CHECK, 20_000)).toEqual({ ok: false, got: 'Starting' });
  });

  it('names an element that holds no text', async () => {
    standIn({ waits: false, read: null });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), CHECK, 20_000)).toEqual({ ok: false, got: '' });
  });

  it('says so when no element has that role and name', async () => {
    standIn({ waits: false, missing: true });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), CHECK, 20_000)).toEqual({
      ok: false,
      got: 'nothing: no element with that role and name',
    });
  });

  it('passes a selector check once a matching element is attached, closing its page', async () => {
    const calls = standIn();
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), PIECE, 20_000)).toEqual({ ok: true, got: PIECE.selector });
    expect(calls.slice(1)).toEqual([
      ['goto', `https://${HOST}/`, { timeout: 20_000 }],
      ['locator', PIECE.selector],
      ['waitFor', { state: 'attached', timeout: 20_000 }],
      ['page.close'],
    ]);
  });

  it('names the data-state of every element that has one when nothing matched', async () => {
    const calls = standIn({ waits: false, states: [element('shydesk-support', 'failed'), element('other-piece', '')] });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), PIECE, 20_000)).toEqual({
      ok: false,
      got: 'data-state on the page: shydesk-support "failed", other-piece ""',
    });
    expect(calls).toContainEqual(['locator', '[data-state]']);
  });

  it('says so when no element on the page has a data-state', async () => {
    standIn({ waits: false });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), PIECE, 20_000)).toEqual({
      ok: false,
      got: 'no element on the page has a data-state',
    });
  });

  it('names why the page could not be read when nothing matched', async () => {
    standIn({ waits: false, unreadable: true });
    const browser = await openChromium(undefined);
    expect(await browser.ready(new URL(`https://${HOST}/`), PIECE, 20_000)).toEqual({
      ok: false,
      got: 'the page could not be read (page closed)',
    });
  });

  it('closes the browser', async () => {
    const calls = standIn();
    const browser = await openChromium(undefined);
    await browser.close();
    expect(calls.at(-1)).toEqual(['browser.close']);
  });
});
