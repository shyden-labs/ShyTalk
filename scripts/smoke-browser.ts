/**
 * The after-deploy smoke's real browser (issue shyden-labs/repo-template#243): headless
 * Chromium, installed in the smoke job by `npx playwright install --with-deps --only-shell
 * chromium`. A DEV pass goes in as a host-only `__Host-devpass` cookie for the deployed host,
 * so no other host the page loads from ever receives it.
 */
import { chromium, type Page } from '@playwright/test';
import type { Browser, RoleReadyCheck, SelectorReadyCheck } from './smoke.ts';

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
    // Stub (shyden-labs/ShyTalk#700, red first): a drawn check is not built yet.
    drawn: () => Promise.reject(new Error('drawn checks are not built yet')),
    close: () => browser.close(),
  };
}
