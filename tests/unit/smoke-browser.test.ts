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

/**
 * A drawn check (shyden-labs/ShyTalk#700): another product's piece drawn on the deployed page in light and dark, a
 * field it fills (Turnstile's token) holding a value, and every `securitypolicyviolation` the page fires, recorded
 * before its own scripts run. Each scheme gets its own page.
 */
const DRAWN = {
  kind: 'drawn',
  name: 'support form',
  path: '/support',
  selector: 'shydesk-support form',
  filled: '[name="cf-turnstile-response"]',
} as const;
const URL_SUPPORT = new URL(`https://${HOST}/support`);

interface DrawnPage {
  scheme?: string;
  calls: unknown[][];
  holdsValue?: (selector: string) => boolean;
}

function drawnStandIn({
  attached = true,
  filled = true,
  violations = {},
  states = [],
}: { attached?: boolean; filled?: boolean; violations?: Record<string, string[]>; states?: ReturnType<typeof element>[] } = {}) {
  const pages: DrawnPage[] = [];
  const context = {
    addCookies: vi.fn(() => Promise.resolve()),
    newPage: vi.fn(() => {
      const record: DrawnPage = { calls: [] };
      pages.push(record);
      let report: ((violation: string) => void) | undefined;
      const page = {
        emulateMedia: vi.fn((options: { colorScheme: string }) => {
          record.scheme = options.colorScheme;
          record.calls.push(['emulateMedia', options]);
          return Promise.resolve();
        }),
        exposeFunction: vi.fn((name: string, fn: (violation: string) => void) => {
          record.calls.push(['exposeFunction', name]);
          report = fn;
          return Promise.resolve();
        }),
        addInitScript: vi.fn((script: string) => {
          record.calls.push(['addInitScript', script]);
          return Promise.resolve();
        }),
        goto: vi.fn((url: string, options: unknown) => {
          record.calls.push(['goto', url, options]);
          for (const violation of violations[record.scheme ?? ''] ?? []) report?.(violation);
          return Promise.resolve(null);
        }),
        locator: vi.fn((selector: string) => {
          record.calls.push(['locator', selector]);
          return {
            first: () => ({
              waitFor: (options: unknown) => {
                record.calls.push(['waitFor', options]);
                return attached ? Promise.resolve() : Promise.reject(new Error('Timeout 20000ms exceeded'));
              },
            }),
            evaluateAll: (read: (elements: unknown[]) => unknown) => Promise.resolve(read(states)),
          };
        }),
        waitForFunction: vi.fn((fn: (selector: string) => boolean, selector: string, options: unknown) => {
          record.calls.push(['waitForFunction', selector, options]);
          record.holdsValue = fn;
          return filled ? Promise.resolve() : Promise.reject(new Error('Timeout 20000ms exceeded'));
        }),
        close: vi.fn(() => {
          record.calls.push(['page.close']);
          return Promise.resolve();
        }),
      };
      return Promise.resolve(page);
    }),
  };
  launch.mockImplementation(() => Promise.resolve({ newContext: () => Promise.resolve(context), close: () => Promise.resolve() }));
  return pages;
}

describe('openChromium drawn', () => {
  it('opens a page per colour scheme, records violations before the page runs, waits for the piece and the filled field, and closes each page', async () => {
    const pages = drawnStandIn();
    const browser = await openChromium(undefined);
    expect(await browser.drawn(URL_SUPPORT, DRAWN, 20_000)).toEqual([
      { scheme: 'light', problems: [] },
      { scheme: 'dark', problems: [] },
    ]);
    expect(pages.map((page) => page.scheme)).toEqual(['light', 'dark']);
    for (const page of pages) {
      const names = page.calls.map((call) => call[0]);
      expect(names).toEqual([
        'emulateMedia',
        'exposeFunction',
        'addInitScript',
        'goto',
        'locator',
        'waitFor',
        'waitForFunction',
        'page.close',
      ]);
      expect(page.calls).toContainEqual(['goto', URL_SUPPORT.href, { timeout: 20_000 }]);
      expect(page.calls).toContainEqual(['locator', DRAWN.selector]);
      expect(page.calls).toContainEqual(['waitFor', { state: 'attached', timeout: 20_000 }]);
      expect(page.calls).toContainEqual(['waitForFunction', DRAWN.filled, { timeout: 20_000 }]);
      const script = page.calls.find((call) => call[0] === 'addInitScript')?.[1] as string;
      expect(script).toContain("addEventListener('securitypolicyviolation'");
      expect(script).toContain(page.calls.find((call) => call[0] === 'exposeFunction')?.[1] as string);
    }
  });

  it('names every violation the page fired, in the scheme it fired in', async () => {
    drawnStandIn({ violations: { dark: ['style-src-attr inline', 'script-src https://evil.example/x.js'] } });
    const browser = await openChromium(undefined);
    expect(await browser.drawn(URL_SUPPORT, DRAWN, 20_000)).toEqual([
      { scheme: 'light', problems: [] },
      {
        scheme: 'dark',
        problems: [
          'Content Security Policy violation: style-src-attr inline',
          'Content Security Policy violation: script-src https://evil.example/x.js',
        ],
      },
    ]);
  });

  it('names the piece that never drew, with the states the page held, and skips the field', async () => {
    const pages = drawnStandIn({ attached: false, states: [element('shydesk-support', 'failed')] });
    const browser = await openChromium(undefined);
    const problem = `nothing matched ${DRAWN.selector}; data-state on the page: shydesk-support "failed"`;
    expect(await browser.drawn(URL_SUPPORT, DRAWN, 20_000)).toEqual([
      { scheme: 'light', problems: [problem] },
      { scheme: 'dark', problems: [problem] },
    ]);
    expect(pages[0]?.calls.some((call) => call[0] === 'waitForFunction')).toBe(false);
  });

  it('names a field that never held a value', async () => {
    drawnStandIn({ filled: false });
    const browser = await openChromium(undefined);
    const problem = `${DRAWN.filled} held no value`;
    expect(await browser.drawn(URL_SUPPORT, DRAWN, 20_000)).toEqual([
      { scheme: 'light', problems: [problem] },
      { scheme: 'dark', problems: [problem] },
    ]);
  });

  it('counts the field filled only once the first element matching it holds a non-empty value', async () => {
    const pages = drawnStandIn();
    const browser = await openChromium(undefined);
    await browser.drawn(URL_SUPPORT, DRAWN, 20_000);
    const holdsValue = pages[0]?.holdsValue;
    const asked: string[] = [];
    const field = (value: string | undefined) => ({
      querySelector: (selector: string) => {
        asked.push(selector);
        return value === undefined ? null : { value };
      },
    });
    vi.stubGlobal('document', field('token-1'));
    expect(holdsValue?.(DRAWN.filled)).toBe(true);
    vi.stubGlobal('document', field(''));
    expect(holdsValue?.(DRAWN.filled)).toBe(false);
    vi.stubGlobal('document', field(undefined));
    expect(holdsValue?.(DRAWN.filled)).toBe(false);
    vi.unstubAllGlobals();
    expect(asked).toEqual([DRAWN.filled, DRAWN.filled, DRAWN.filled]);
  });

  it('waits for no field when the check names none', async () => {
    const pages = drawnStandIn();
    const { filled: _filled, ...unfilled } = DRAWN;
    const browser = await openChromium(undefined);
    await browser.drawn(URL_SUPPORT, unfilled, 20_000);
    expect(pages[0]?.calls.some((call) => call[0] === 'waitForFunction')).toBe(false);
  });
});
