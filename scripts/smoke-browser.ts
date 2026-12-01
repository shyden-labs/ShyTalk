/**
 * The after-deploy smoke's real browser (issue shyden-labs/repo-template#243): headless
 * Chromium, installed in the smoke job by `npx playwright install --with-deps --only-shell
 * chromium`. A DEV pass goes in as a host-only `__Host-devpass` cookie for the deployed host,
 * so no other host the page loads from ever receives it.
 */
import { chromium, type Page } from '@playwright/test';
import type { Browser, ReadyCheck } from './smoke.ts';

type Role = Parameters<Page['getByRole']>[0];

/** What the element read, on one line, or that there was none. */
async function readText(page: Page, check: ReadyCheck): Promise<string> {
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
        const target = page.getByRole(check.role as Role, { name: check.label, exact: true });
        try {
          await target.filter({ hasText: check.text }).first().waitFor({ state: 'visible', timeout: timeoutMs });
          return { ok: true, got: check.text };
        } catch {
          return { ok: false, got: await readText(page, check) };
        }
      } finally {
        await page.close();
      }
    },
    close: () => browser.close(),
  };
}
