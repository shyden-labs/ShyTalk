/**
 * The after-deploy smoke's real browser (issue shyden-labs/repo-template#243): headless
 * Chromium, installed in the smoke job by `npx playwright install --with-deps --only-shell
 * chromium`. A DEV pass goes in as a host-only `__Host-devpass` cookie for the deployed host,
 * so no other host the page loads from ever receives it.
 */
import { chromium, type BrowserContext, type Page } from '@playwright/test';
import type { Browser, DrawnCheck, DrawnResult, RoleReadyCheck, SelectorReadyCheck } from './smoke.ts';

type Role = Parameters<Page['getByRole']>[0];

/** What the element read, on one line, or that there was none. */
async function readText(page: Page, check: RoleReadyCheck): Promise<string> {
  try {
    const text = await page
      .getByRole(check.role as Role, { name: check.label, exact: true })
      .first()
      .textContent({ timeout: 1_000 });
    return (text ?? '').replaceAll(/\s+/g, ' ').trim();
  } catch {
    return 'nothing: no element with that role and name';
  }
}

/** The element with that role and name reaches its ready text, or what it read instead. */
async function waitForText(page: Page, check: RoleReadyCheck, timeoutMs: number): Promise<{ ok: boolean; got: string }> {
  const target = page.getByRole(check.role as Role, { name: check.label, exact: true });
  try {
    await target.filter({ hasText: check.text }).first().waitFor({ state: 'visible', timeout: timeoutMs });
    return { ok: true, got: check.text };
  } catch {
    return { ok: false, got: await readText(page, check) };
  }
}

/** Every element on the page that says its state, so a miss shows what the piece reached. */
async function pageStates(page: Page): Promise<string> {
  try {
    const states = await page.locator('[data-state]').evaluateAll((elements) =>
      // This runs in the page; the scripts here build without the DOM types. Every element
      // matched [data-state], so each has one.
      (elements as { localName: string; dataset: { state: string } }[]).map((el) => `${el.localName} "${el.dataset.state}"`),
    );
    return states.length > 0 ? `data-state on the page: ${states.join(', ')}` : 'no element on the page has a data-state';
  } catch (error) {
    return `the page could not be read (${(error as Error).message})`;
  }
}

/** An element matching the selector is attached, or the states the page held instead. */
async function waitForSelector(page: Page, check: SelectorReadyCheck, timeoutMs: number): Promise<{ ok: boolean; got: string }> {
  try {
    await page.locator(check.selector).first().waitFor({ state: 'attached', timeout: timeoutMs });
    return { ok: true, got: check.selector };
  } catch {
    return { ok: false, got: await pageStates(page) };
  }
}

/** The page-side name the violation listener reports through, set up before the page's own scripts run. */
const VIOLATION_BINDING = '__smokeCspViolation';

/**
 * Each `securitypolicyviolation` the page fires, as "<directive> <blocked>", recorded from the first script on, the
 * event every engine fires for a refused style, script or frame (shyden-labs/ShyTalk#329, #700).
 */
const VIOLATION_LISTENER = `document.addEventListener('securitypolicyviolation', (event) => {
  window.${VIOLATION_BINDING}(event.effectiveDirective + ' ' + (event.blockedURI || 'inline'));
});`;

/** The first element matching the selector holds a non-empty value. Runs in the page, on its light DOM. */
function holdsValue(selector: string): boolean {
  // This runs in the page; the scripts here build without the DOM types.
  const field = (
    globalThis as unknown as { document: { querySelector(selector: string): { value: string } | null } }
  ).document.querySelector(selector);
  return (field?.value ?? '') !== '';
}

/** One colour scheme's page: the piece drawn, its field filled, and every violation it fired. */
async function drawnIn(
  context: BrowserContext,
  scheme: DrawnResult['scheme'],
  url: URL,
  check: DrawnCheck,
  timeoutMs: number,
): Promise<DrawnResult> {
  const page = await context.newPage();
  try {
    await page.emulateMedia({ colorScheme: scheme });
    const violations: string[] = [];
    await page.exposeFunction(VIOLATION_BINDING, (violation: string) => violations.push(violation));
    await page.addInitScript(VIOLATION_LISTENER);
    await page.goto(url.href, { timeout: timeoutMs });
    const problems: string[] = [];
    const drawn = await waitForSelector(page, { kind: 'ready', name: check.name, path: check.path, selector: check.selector }, timeoutMs);
    if (!drawn.ok) problems.push(`nothing matched ${check.selector}; ${drawn.got}`);
    else if (check.filled !== undefined) {
      try {
        await page.waitForFunction(holdsValue, check.filled, { timeout: timeoutMs });
      } catch {
        problems.push(`${check.filled} held no value`);
      }
    }
    for (const violation of violations) problems.push(`Content Security Policy violation: ${violation}`);
    return { scheme, problems };
  } finally {
    await page.close();
  }
}

export async function openChromium(pass: { host: string; value: string } | undefined): Promise<Browser> {
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  if (pass !== undefined) {
    await context.addCookies([
      { name: '__Host-devpass', value: pass.value, url: `https://${pass.host}/`, secure: true, httpOnly: true, sameSite: 'Lax' },
    ]);
  }
  return {
    async ready(url, check, timeoutMs) {
      const page = await context.newPage();
      try {
        await page.goto(url.href, { timeout: timeoutMs });
        return await ('selector' in check ? waitForSelector(page, check, timeoutMs) : waitForText(page, check, timeoutMs));
      } finally {
        await page.close();
      }
    },
    drawn: (url, check, timeoutMs) =>
      Promise.all([drawnIn(context, 'light', url, check, timeoutMs), drawnIn(context, 'dark', url, check, timeoutMs)]),
    close: () => browser.close(),
  };
}
