/**
 * Each language's home answers 200 and an unknown page 404, both in that
 * language (`<html lang>`), with no Content Security Policy refusal in the
 * console (shyden-labs/ShyTalk#51 AC4). Each home shows its own heading,
 * no roadmap button while the roadmap is hidden, and passes axe
 * (shyden-labs/ShyTalk#53 AC4). One test per page and language, each page
 * opened once with all its checks (shyden-labs/ShyTalk#151).
 */
import { APPLE_BUTTON, APPLE_BUTTON_LOOK, appleButtonLook, type AppleButtonLook } from '../support/apple-button-look.ts';
import { BRAND_LOOK, SITE_LOOK, lookedInItsJourney, type SiteLook } from '../support/site-look.ts';
import type { Locator, Page } from '@playwright/test';
import { test, expect, standInMail, type Mailbox } from './fixture.ts';
import { codeIn, MAIL_CEILING_MS } from '../phones/test-mailbox.ts';
import { base32, totpAt } from '../support/totp.ts';
import AxeBuilder from '@axe-core/playwright';
import { FIELD_COLOURS, FIELD_SELECTOR, fieldFindings, type FieldSample } from '../support/control-contrast.ts';
import { LOCALES, langTag, localePath, t, type Locale } from '../../apps/web/src/i18n/t.ts';
import { FULL_NAME_WIDTH, MENU_LIVE, nextLocale, wantedLive, type MenuLive } from '../support/language-menu.ts';
import { APPEAL_PATH, SUPPORT_PATH, TICKET_PATH } from '../../apps/web/src/support.ts';
import { E2E_APPEAL_TOKEN, E2E_TICKET_TOKEN, builtShydeskOrigin } from '../support/support-page.ts';
import { HELLOS } from '../../apps/web/src/brand.ts';
import { HOLDING_FACTS, BRAND_FONTS, NARROW_WIDTH, PHONE_WIDTH, wantedFacts, type HoldingFacts } from '../support/holding-facts.ts';
import { LEGAL_DOCS, legalLines, legalLocale, legalPath } from '../../apps/web/src/legal/legal.ts';
import { ACCOUNT_PRIVACY_KEYS } from '../support/account-privacy.ts';
import { pagePath, pageUrl, sitePages } from '../../apps/web/src/preview.ts';
import { PAGE_FILES, PREVIEW_FACTS, PREVIEW_TAGS, builtSiteOrigin, wantedPreview, type PreviewFacts } from '../support/link-preview.ts';
import { MILESTONES, ROADMAP_DRAWING, boardDelivery, linePattern, stateEndings, type RoadmapDrawing } from '../support/roadmap-page.ts';
import { e2eAccount, e2eAuthenticatorKey, e2eShydeskSecret, e2eWebhookSecret, type E2eRole } from './targets.ts';
import { SPEC_PATHS } from '../support/api-spec-paths.ts';
import { suspensionDelivery } from '../support/shydesk-delivery.ts';
import { appHeaders } from '../support/app-headers.ts';
import { updatedLine } from '../../apps/web/src/roadmap/view.ts';
import { pageWords } from '../../apps/web/src/roadmap/words.ts';
import { siteProviderIds } from '../../apps/web/src/provider-ids.ts';
import { VENDOR_CONTENT } from '../support/vendor-content.ts';

/** axe over the page as it stands, leaving out only what the vendors draw (`VENDOR_CONTENT`). */
function axeScan(page: Page): AxeBuilder {
  return VENDOR_CONTENT.reduce((builder, selector) => builder.exclude(selector), new AxeBuilder({ page }));
}

/**
 * The run's DEV pass (shyden-labs/ShyTalk#314), for the one check that fetches with no cookie: DEV's door lets in only a
 * pass, which that fetch then carries in the door's header. Empty where the run gives none (CI's local site, TEST, PROD).
 */
const devPass = process.env.E2E_DEV_PASS ?? '';
const DOOR_PASS = devPass === '' ? {} : { 'x-dev-pass': devPass };

const LANGUAGES = [
  { lang: 'en', locale: 'en', prefix: '' },
  { lang: 'id', locale: 'id', prefix: '/id' },
  { lang: 'th', locale: 'th', prefix: '/th' },
  { lang: 'vi', locale: 'vi', prefix: '/vi' },
  { lang: 'zh-Hans', locale: 'zh', prefix: '/zh' },
] as const;

/** The holding page's look, measured in the page by the check its iPhone copy runs too (shyden-labs/ShyTalk#273). */
async function holdingFacts(page: Page): Promise<HoldingFacts> {
  return page.evaluate<HoldingFacts>(`(${HOLDING_FACTS})(${JSON.stringify(BRAND_FONTS)})`);
}

/** The language menu as the page draws it (shyden-labs/ShyTalk#332). */
async function menuLive(page: Page): Promise<MenuLive> {
  return page.evaluate<MenuLive>(`(${MENU_LIVE})()`);
}

const MENU_BUTTON = 'details.lang-switch > summary';

/**
 * The language menu shut, opened by a click (passing axe while open) and shut again by the keyboard's Enter
 * (shyden-labs/ShyTalk#332): its iPhone copy taps where this presses Enter, as the phone has no keyboard.
 */
async function menuOpensAndShuts(page: Page, locale: Locale): Promise<void> {
  let now = await menuLive(page);
  expect.soft(now, 'the menu, shut').toEqual(wantedLive(locale, now.width, false));
  await page.locator(MENU_BUTTON).click();
  now = await menuLive(page);
  expect.soft(now, 'the menu, opened by a click').toEqual(wantedLive(locale, now.width, true));
  const { violations } = await axeScan(page).analyze();
  expect
    .soft(
      violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`),
      'axe, the menu open',
    )
    .toEqual([]);
  await page.locator(MENU_BUTTON).press('Enter');
  now = await menuLive(page);
  expect.soft(now, 'the menu, shut by Enter').toEqual(wantedLive(locale, now.width, false));
}

/** The next language picked from the menu by clicks opens `href`, in that language (shyden-labs/ShyTalk#332). */
async function menuPicks(page: Page, locale: Locale, href: string): Promise<void> {
  const next = langTag(nextLocale(locale));
  await page.locator(MENU_BUTTON).click();
  await page.locator(`details.lang-switch a.entry[hreflang="${next}"]`).click();
  await expect.soft(page, "the picked language's page").toHaveURL((url) => `${url.pathname}${url.search}` === href);
  await expect.soft(page.locator('html')).toHaveAttribute('lang', next);
}

/**
 * Clicks a language in the menu once its link carries the address's fragment (shyden-labs/ShyTalk#572): the page's
 * script copies it on after the page it was sent to has loaded, and a click before then follows the bare link.
 */
async function clickWhenCarried(page: Page, tag: string, hash: string): Promise<void> {
  const link = page.locator(`details.lang-switch a.entry[hreflang="${tag}"]`);
  const tail = hash.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
  await expect(link, `the ${tag} link carries the token`).toHaveAttribute('href', new RegExp(`${tail}$`));
  await link.click();
}

/**
 * On a page an emailed or notice link opens (shyden-labs/ShyTalk#352): another language picked from the menu opens
 * that language's page with the address's fragment, so the piece still opens the thread; English picked from the menu
 * stays English, keeping the fragment, whatever the browser's language.
 */
async function menuKeepsToken(page: Page, locale: Locale, path: string, hash: string, view: string): Promise<void> {
  // The language after this one, never English: en, then id, th, vi, zh, and id again.
  const other = LOCALES[(LOCALES.indexOf(locale) % (LOCALES.length - 1)) + 1] as Locale;
  await page.locator(MENU_BUTTON).click();
  await clickWhenCarried(page, langTag(other), hash);
  await expect
    .soft(page, 'another language keeps the token')
    .toHaveURL((url) => `${url.pathname}${url.hash}` === `${localePath(other, path)}${hash}`);
  await expect.soft(page.locator(`shydesk-support[view="${view}"]`)).toHaveAttribute('lang', other);
  await page.locator(MENU_BUTTON).click();
  await clickWhenCarried(page, 'en', hash);
  // The page marks that it chose to stay; one that moves to the browser's language never does.
  await expect.soft(page.locator('shydesk-support[data-language-kept]')).toHaveCount(1);
  await expect.soft(page, 'English stays English, keeping the token').toHaveURL((url) => `${url.pathname}${url.hash}` === `${path}${hash}`);
  await expect.soft(page.locator('html')).toHaveAttribute('lang', 'en');
}

/**
 * One look on every page (shyden-labs/ShyTalk#410; Shyden 2026-11-29): the page as it stands wears the holding home's
 * navy and brand font, and passes axe, contrast included, with each form field's edge at 3:1 (shyden-labs/ShyTalk#557), in the colour mode it shows.
 */
async function brandLook(page: Page, label: string): Promise<void> {
  expect.soft(await page.evaluate<SiteLook>(`(${SITE_LOOK})()`), `${label}: the brand look`).toEqual(BRAND_LOOK);
  const { violations } = await axeScan(page).analyze();
  // Each form field's edge at 3:1 beside axe's text contrast (WCAG 2.2 1.4.11; shyden-labs/ShyTalk#557).
  const fields = fieldFindings(await page.evaluate<FieldSample[]>(`(${FIELD_COLOURS})()`), await page.locator(FIELD_SELECTOR).count());
  expect
    .soft(
      [
        // Each rule names the elements it found, so a failure on CI says which element to fix.
        ...violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)} (${nodes.map(({ target }) => target.join(' ')).join(', ')})`),
        ...fields,
      ],
      `${label}: axe, and each field's edge at 3:1`,
    )
    .toEqual([]);
}

/**
 * The page at `path` opened in dark mode, its look and axe judged there, then light mode back (global rule 2026-11-25):
 * a journey that already opens the page checks its look here, instead of a look test opening it again
 * (shyden-labs/ShyTalk#586: one journey, all its assertions).
 */
async function brandLookInDark(page: Page, path: string): Promise<void> {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto(path, { waitUntil: 'load' });
  await brandLook(page, `${path} dark`);
  await page.emulateMedia({ colorScheme: 'light' });
}

/**
 * The space ShyDesk's support piece holds before its script draws it (shyden-labs/ShyTalk#726; shyden-labs/shydesk#463 and
 * #465, after web.dev's Optimize CLS guidance), so the page does not move as the piece loads. The contact form holds 48em,
 * just under the shortest ready form measured on DEV in every language and width (781 px, shyden-labs/ShyTalk#726 AC3);
 * the ticket and appeal views hold their 3em status line, as a link that is not valid shows nothing taller.
 */
const RESERVED_SPACE = {
  contact: { display: 'block', minHeightInEm: 48 },
  statusLine: { display: 'block', minHeightInEm: 3 },
} as const;

async function reservedSpace(piece: Locator): Promise<{ display: string; minHeightInEm: number }> {
  return piece.evaluate((element) => {
    const style = getComputedStyle(element);
    return { display: style.display, minHeightInEm: Number.parseFloat(style.minHeight) / Number.parseFloat(style.fontSize) };
  });
}

/** The name the page calls to hand each Content Security Policy violation back to the test. */
const VIOLATION_BINDING = '__shytalkCspViolation';

/**
 * Every Content Security Policy refusal on every page the test opens from here on: each `securitypolicyviolation`
 * event, as "<directive> <blocked>", recorded before the page's own scripts run (all three engines fire it; their
 * console wording differs, so the console alone missed Firefox's, shyden-labs/ShyTalk#329), and each console line
 * naming the policy.
 */
async function cspRefusals(page: Page): Promise<string[]> {
  const refusals: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) refusals.push(message.text());
  });
  await page.exposeFunction(VIOLATION_BINDING, (violation: string) => refusals.push(violation));
  await page.addInitScript(`document.addEventListener('securitypolicyviolation', (event) => {
  window.${VIOLATION_BINDING}(event.effectiveDirective + ' ' + (event.blockedURI || 'inline'));
});`);
  return refusals;
}

/**
 * Our container for Google's button, shown once Google's script has loaded. Google draws its button only on an origin its
 * client lists; CI's `https://127.0.0.1` was not listed at first ("The given origin is not allowed for the given client
 * ID", run 52434156503), so the drawn button and its window are checked on DEV, after each deploy (plan Task 5 Step 2a,
 * Task 7).
 */
const GOOGLE_CONTAINER = '#google-sign-in';
/** The hosts the two vendors' sign-in scripts come from. */
const VENDOR_SCRIPT_HOSTS = ['accounts.google.com', 'appleid.cdn-apple.com'] as const;

/** The provider section as the page draws it: its line, and each vendor's own button inside our container (shyden-labs/ShyTalk#712). */
async function providerButtonsDrawn(page: Page, locale: Locale, label: string): Promise<void> {
  const section = page.getByTestId('provider-sign-in');
  await expect.soft(section, `${label}: the provider section`).toBeVisible();
  await expect.soft(section.getByText(t(locale, 'account.orWithProvider')), `${label}: its line`).toBeVisible();
  await expect.soft(page.locator(GOOGLE_CONTAINER), `${label}: Google's script loaded, its container shown`).not.toHaveAttribute('hidden');
  await appleButtonLooks(page, locale, label);
}

/** Apple's button as its rules ask, named by Apple's title in the page's language (see tests/support/apple-button-look.ts). */
async function appleButtonLooks(page: Page, locale: Locale, label: string): Promise<void> {
  const title = t(locale, 'account.signInWithApple');
  await expect.soft(page.getByRole('button', { name: title, exact: true }), `${label}: Apple's button, named by its title`).toBeVisible();
  expect
    .soft(await page.evaluate<AppleButtonLook | null>(`(${APPLE_BUTTON_LOOK})()`), `${label}: Apple's button by Apple's rules`)
    .toEqual(appleButtonLook(title));
}

for (const { lang, locale, prefix } of LANGUAGES) {
  // One journey, all its assertions (Shyden 2026-11-09, shyden-labs/ShyTalk#151): the home page opens once.
  // The home page, then each footer legal link from it (shyden-labs/ShyTalk#56 AC4; #180: one journey, as both opened
  // the home page first). A legal page in a language without its own text is the English page with an English footer,
  // so the next link in this language is found back on the home page.
  test(`${lang}: the home page answers 200 in ${lang}, shows its heading, its roadmap link and no closed-testing link, passes axe, each footer legal link opens the right page, with its note if any, passing axe, and its language menu opens, shuts and changes the language, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${prefix}/`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    await expect.soft(page.locator('html')).toHaveAttribute('lang', lang);
    // The keyboard resizes the page, never pans over it (shyden-labs/ShyTalk#189).
    await expect
      .soft(page.locator('meta[name="viewport"]'))
      .toHaveAttribute('content', 'width=device-width, initial-scale=1, interactive-widget=resizes-content');
    await expect.soft(page.getByRole('navigation')).toBeVisible();
    const homeHeading = page.getByRole('heading', { level: 1 });
    await expect.soft(homeHeading).toBeVisible();
    await expect.soft(homeHeading).toHaveText(t(locale, 'home.heading'));
    // No way into closed testing until it collects requests (shyden-labs/ShyTalk#411): neither the home nor the menu.
    await expect.soft(page.getByRole('link', { name: t(locale, 'home.apply') })).toHaveCount(0);
    await expect.soft(page.getByRole('navigation').getByRole('link', { name: t(locale, 'menu.closedTesting') })).toHaveCount(0);
    // The full home invites visitors to the roadmap too (shyden-labs/ShyTalk#407).
    await expect
      .soft(page.getByRole('main').getByRole('link', { name: t(locale, 'home.roadmap') }))
      .toHaveAttribute('href', localePath(locale, '/roadmap'));
    // Its look in both modes at the browser's own width (shyden-labs/ShyTalk#586); each footer link then opens in light.
    await brandLook(page, `${prefix}/ light`);
    await brandLookInDark(page, `${prefix}/`);
    // The footer reaches support through its page, never an email address (shyden-labs/ShyTalk#37 AC3).
    const supportLink = page.getByRole('contentinfo').getByRole('link', { name: t(locale, 'footer.contact'), exact: true });
    await expect.soft(supportLink).toHaveCount(1);
    await expect.soft(supportLink).toHaveAttribute('href', localePath(locale, SUPPORT_PATH));

    const words = legalLines(legalLocale(locale));
    for (const doc of LEGAL_DOCS) {
      await page
        .getByRole('contentinfo')
        .getByRole('link', { name: t(locale, `footer.${doc}`), exact: true })
        .click();
      await page.waitForURL((url) => `${url.pathname}${url.search}` === legalPath(locale, doc));
      const heading = page.getByRole('heading', { level: 1 });
      await expect.soft(heading).toBeVisible();
      await expect.soft(heading).toHaveText(words[doc].title);
      await expect.soft(page.locator('html')).toHaveAttribute('lang', legalLocale(locale));
      await expect.soft(page.locator('[data-governs]')).toHaveText(words.common.governs);
      if (locale === 'en' || locale === 'id') {
        await expect.soft(page.locator('[data-english-only]:visible')).toHaveCount(0);
      } else {
        const note = page.locator(`[data-english-only="${locale}"]`);
        await expect.soft(note).toBeVisible();
        await expect.soft(note).toHaveText(t(locale, 'footer.englishOnly'));
      }
      // #171 AC4: the privacy page shows what an account keeps, in English and in Indonesian.
      if (doc === 'privacy') {
        const privacy = words.privacy as Record<string, string | undefined>;
        for (const key of ACCOUNT_PRIVACY_KEYS) {
          await expect.soft(page.locator('main').getByText(privacy[key] ?? `(no privacy.${key})`, { exact: true }), key).toBeVisible();
        }
      }
      const { violations } = await axeScan(page).analyze();
      expect.soft(violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`)).toEqual([]);
      if (doc !== LEGAL_DOCS.at(-1)) await page.goto(`${prefix}/`, { waitUntil: 'load' });
    }
    // The language menu (shyden-labs/ShyTalk#332): opened and shut, at a phone's width too (set here where the
    // browser can take a width, measured as it stands on a phone), then the next language picked from it.
    await page.goto(`${prefix}/`, { waitUntil: 'load' });
    await menuOpensAndShuts(page, locale);
    if ((await menuLive(page)).width >= FULL_NAME_WIDTH) {
      await page.setViewportSize({ width: NARROW_WIDTH, height: 740 });
      await page.reload({ waitUntil: 'load' });
    }
    const narrow = await menuLive(page);
    expect.soft(narrow.width).toBeLessThan(FULL_NAME_WIDTH);
    expect.soft(narrow, "the menu at a phone's width").toEqual(wantedLive(locale, narrow.width, false));
    await menuPicks(page, locale, localePath(nextLocale(locale), '/'));
    expect.soft(refusals).toEqual([]);
    // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
    expect(test.info().errors).toEqual([]);
  });

  test(`${lang}: an unknown page answers 404 in ${lang}, with no CSP refusal`, async ({ page }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${prefix}/no-such-page`, { waitUntil: 'load' });
    expect(response?.status()).toBe(404);
    await expect(page.locator('html')).toHaveAttribute('lang', lang);
    await expect(page.getByRole('navigation')).toBeVisible();
    // Its look in both modes (shyden-labs/ShyTalk#410, #586).
    await brandLook(page, `${prefix}/404 light`);
    await brandLookInDark(page, `${prefix}/no-such-page`);
    expect(refusals).toEqual([]);
  });

  // The holding page production answers with until the full release (shyden-labs/ShyTalk#261), in ShyTalk's brand
  // (#273): a language switch, the icon, the name, "Coming soon", the tagline, and the floating hellos (no contact address,
  // shyden-labs/ShyTalk#333). The
  // hellos keep still for reduced motion, and a phone's width shows five, inside the page; set here where the browser
  // can take a width, measured as it is on a phone.
  test(`${lang}: the holding page shows ShyTalk's brand, the language menu and the hellos, in ${lang}, passing axe, keeping still for reduced motion and fitting a phone, its menu opening, shutting and changing the language, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${prefix}/holding`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    await expect.soft(page.locator('html')).toHaveAttribute('lang', lang);
    await menuOpensAndShuts(page, locale);
    const heading = page.getByRole('heading', { level: 1 });
    await expect.soft(heading).toBeVisible();
    await expect.soft(heading).toHaveText('ShyTalk');
    await expect.soft(heading.locator('span')).toHaveText('Talk');
    const badge = page.locator('p.badge');
    await expect.soft(badge).toBeVisible();
    await expect.soft(badge).toHaveText(t(locale, 'holding.comingSoon'));
    const tagline = page.locator('p.tagline');
    await expect.soft(tagline).toBeVisible();
    await expect.soft(tagline).toHaveText(t(locale, 'site.tagline'));
    // The holding page invites visitors to follow the roadmap (shyden-labs/ShyTalk#407).
    const invite = page.locator('p.roadmap-invite');
    await expect.soft(invite).toBeVisible();
    await expect.soft(invite).toHaveText(t(locale, 'holding.roadmapInvite'));
    const roadmapLink = page.getByRole('link', { name: t(locale, 'holding.roadmapLink'), exact: true });
    await expect.soft(roadmapLink).toBeVisible();
    await expect.soft(roadmapLink).toHaveAttribute('href', localePath(locale, '/roadmap'));
    expect
      .soft(
        await page
          .locator('ul.hellos > li')
          .evaluateAll((hellos) => hellos.map((hello) => [hello.getAttribute('lang'), hello.textContent.trim()])),
      )
      .toEqual(HELLOS.map(({ lang: helloLang, word }) => [helloLang, word]));
    // Its look in both modes (shyden-labs/ShyTalk#410, #586); the journey then carries on here, opened again in light.
    await brandLook(page, `${prefix}/holding light`);
    await brandLookInDark(page, `${prefix}/holding`);
    await page.reload({ waitUntil: 'load' });
    const facts = await holdingFacts(page);
    expect.soft(facts).toEqual(wantedFacts(facts.width, facts.reducedMotion));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const still = await holdingFacts(page);
    expect.soft(still).toEqual(wantedFacts(still.width, true));
    if (still.width > PHONE_WIDTH) {
      await page.setViewportSize({ width: NARROW_WIDTH, height: 740 });
      await page.reload({ waitUntil: 'load' });
    }
    const phone = await holdingFacts(page);
    expect.soft(phone.width).toBeLessThanOrEqual(PHONE_WIDTH);
    expect.soft(phone).toEqual(wantedFacts(phone.width, phone.reducedMotion));
    const narrow = await menuLive(page);
    expect.soft(narrow, "the menu at a phone's width").toEqual(wantedLive(locale, narrow.width, false));
    await menuPicks(page, locale, `/${nextLocale(locale)}/`);
    // The invitation leads to the roadmap by a real press (shyden-labs/ShyTalk#407).
    await page.goto(`${prefix}/holding`, { waitUntil: 'load' });
    await page.getByRole('link', { name: t(locale, 'holding.roadmapLink'), exact: true }).click();
    await expect.soft(page).toHaveURL(new RegExp(`${localePath(locale, '/roadmap')}$`, 'u'));
    expect(refusals).toEqual([]);
  });

  // The closed-testing pages (shyden-labs/ShyTalk#55 AC6). Nothing here applies:
  // the phones test a deployed address, where an application sends real mail.
  test(`${lang}: the closed-testing page shows the form and every statement in ${lang}, passes axe, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${prefix}/closed-testing`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    await expect.soft(page.locator('html')).toHaveAttribute('lang', lang);
    for (const line of ['noAccess', 'moreDetails', 'safeList', 'removed', 'retention']) {
      const statement = page.locator(`[data-line="${line}"]`);
      await expect.soft(statement).toBeVisible();
      await expect.soft(statement).toHaveText(t(locale, `closedTesting.${line}`));
    }
    await expect.soft(page.getByLabel(t(locale, 'closedTesting.emailLabel'))).toBeVisible();
    await expect.soft(page.getByLabel(t(locale, 'closedTesting.adultLabel'))).toBeVisible();
    await expect.soft(page.getByRole('button', { name: t(locale, 'closedTesting.submit') })).toBeVisible();
    // Its look in both modes (shyden-labs/ShyTalk#410, #586).
    await brandLook(page, `${prefix}/closed-testing light`);
    await brandLookInDark(page, `${prefix}/closed-testing`);
    expect(refusals).toEqual([]);
  });

  test(`${lang}: the confirm page passes axe, and its button with a dead link shows link-expired in ${lang}, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    await page.goto(`${prefix}/closed-testing/confirm?t=no-such-link`, { waitUntil: 'load' });
    // Each page's look in both modes (shyden-labs/ShyTalk#410, #586).
    await brandLook(page, `${prefix}/closed-testing/confirm light`);
    await brandLookInDark(page, `${prefix}/closed-testing/confirm?t=no-such-link`);
    await page.getByRole('button', { name: t(locale, 'closedTesting.confirmButton') }).click();
    await page.waitForURL(`**${prefix}/closed-testing/link-expired`);
    const heading = page.getByRole('heading', { level: 1 });
    await expect.soft(heading).toBeVisible();
    await expect.soft(heading).toHaveText(t(locale, 'closedTesting.expiredHeading'));
    await brandLook(page, `${prefix}/closed-testing/link-expired light`);
    await brandLookInDark(page, `${prefix}/closed-testing/link-expired`);
    expect(refusals).toEqual([]);
  });

  // The sign-in page starts with the address and a mailed code; the second step shows only after it (shyden-labs/ShyTalk#677 AC5).
  test(`${lang}: the sign-in page asks for the address and a mailed code first in ${lang}, with no second step shown, passes axe, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    await page.goto(`${prefix}/sign-in/`, { waitUntil: 'load' });
    await expect.soft(page.getByLabel(t(locale, 'account.emailLabel'))).toBeVisible();
    await expect.soft(page.getByRole('button', { name: t(locale, 'account.sendCode') })).toBeVisible();
    await expect.soft(page.getByTestId('second-step')).toBeHidden();
    await expect.soft(page.getByLabel(t(locale, 'account.authenticatorCodeLabel'))).toBeHidden();
    await expect.soft(page.getByRole('button', { name: t(locale, 'account.signInWithPasskey') })).toBeHidden();
    // Google's and Apple's buttons beside the email code, drawn by the vendors' own scripts (shyden-labs/ShyTalk#712).
    await providerButtonsDrawn(page, locale, `${prefix}/sign-in light`);
    // The page's look in both modes (shyden-labs/ShyTalk#410, #586), the buttons drawn in dark too.
    await brandLook(page, `${prefix}/sign-in light`);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(`${prefix}/sign-in/`, { waitUntil: 'load' });
    await providerButtonsDrawn(page, locale, `${prefix}/sign-in dark`);
    await brandLook(page, `${prefix}/sign-in dark`);
    await page.emulateMedia({ colorScheme: 'light' });
    expect(refusals).toEqual([]);
  });

  // A real press on Apple's button opens Apple's own window naming this environment's id, and closing it leaves the page
  // quiet (Google's window is checked on DEV after each deploy: see GOOGLE_CONTAINER) and the email code usable (shyden-labs/ShyTalk#712 AC1, AC2; Review Focus 2).
  test(`${lang}: on the sign-in page in ${lang}, pressing Sign in with Apple opens Apple's window naming this site's id and return address, and closing it leaves no error and the email form usable, with no CSP refusal`, async ({
    page,
  }) => {
    const ids = siteProviderIds();
    const refusals = await cspRefusals(page);
    await page.goto(`${prefix}/sign-in/`, { waitUntil: 'load' });
    const appleWindow = page.waitForEvent('popup');
    await page.locator(APPLE_BUTTON).click();
    const apple = await appleWindow;
    await apple.waitForURL((url) => url.host === 'appleid.apple.com');
    const appleAsked = new URL(apple.url()).searchParams;
    expect.soft(appleAsked.get('client_id'), 'Apple: client_id').toBe(ids.apple);
    // The page names its own origin's sign-in page as Apple's return address (shyden-labs/ShyTalk#712, plan Task 5 Step 4).
    expect.soft(appleAsked.get('redirect_uri'), 'Apple: redirect_uri').toBe(`${new URL(page.url()).origin}/sign-in/`);
    await apple.close();
    await expect.soft(page.locator('#signin-answer')).toBeHidden();
    await page.getByLabel(t(locale, 'account.emailLabel')).pressSequentially(freshAddress(locale));
    await mailSlot();
    await page.getByRole('button', { name: t(locale, 'account.sendCode') }).click();
    await expect.soft(page.getByLabel(t(locale, 'account.codeLabel'))).toBeVisible();
    expect(refusals).toEqual([]);
  });

  // A browser that blocks the vendors' scripts still signs in by email, and no empty button space is left
  // (shyden-labs/ShyTalk#712; Review Focus 5).
  test(
    `${lang}: on the sign-in page in ${lang} with Google's and Apple's scripts blocked, the provider section is hidden and the email code still sends, with no CSP refusal`,
    {
      tag: '@desktop',
      annotation: {
        type: 'group-only',
        description: "a phone's browser offers no way to block chosen hosts, so it cannot be shown a blocked vendor script",
      },
    },
    async ({ page }) => {
      const refusals = await cspRefusals(page);
      for (const host of VENDOR_SCRIPT_HOSTS) await page.route(`https://${host}/**`, (route) => route.abort());
      await page.goto(`${prefix}/sign-in/`, { waitUntil: 'load' });
      await expect.soft(page.getByTestId('provider-sign-in')).toBeHidden();
      await page.getByLabel(t(locale, 'account.emailLabel')).pressSequentially(freshAddress(locale));
      await mailSlot();
      await page.getByRole('button', { name: t(locale, 'account.sendCode') }).click();
      await expect.soft(page.getByLabel(t(locale, 'account.codeLabel'))).toBeVisible();
      expect(refusals).toEqual([]);
    },
  );

  // Joining says what an account keeps and asks for the terms first (shyden-labs/ShyTalk#142 AC1, AC4, AC5): the notice
  // and the legal links in this language, one unticked box and no other (no consent is asked), and no code sent until
  // the box is ticked, the browser's own check stopping the form.
  test(`${lang}: the sign-up page says what an account keeps and asks for the terms in ${lang} by one unticked box, linking the legal pages in its language, sending nothing until ticked, passes axe, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const starts: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/app/email/start') starts.push(request.method());
    });
    await page.goto(`${prefix}/sign-up/`, { waitUntil: 'load' });
    const flow = page.locator('#email-flow');
    const email = page.getByLabel(t(locale, 'account.emailLabel'));
    await expect.soft(email).toBeVisible();
    await expect.soft(page.getByTestId('sign-up-notice')).toHaveText(t(locale, 'account.signUpNotice'));
    const box = flow.getByRole('checkbox');
    await expect.soft(box).toHaveCount(1);
    await expect.soft(box).not.toBeChecked();
    await expect
      .soft(flow.getByRole('link', { name: t(locale, 'account.termsLink'), exact: true }))
      .toHaveAttribute('href', legalPath(locale, 'terms'));
    await expect
      .soft(flow.getByRole('link', { name: t(locale, 'account.privacyLink'), exact: true }))
      .toHaveAttribute('href', legalPath(locale, 'privacy'));
    await email.pressSequentially(freshAddress(locale));
    await page.getByRole('button', { name: t(locale, 'account.sendCode') }).click();
    await expect.soft(box).toHaveJSProperty('validity.valueMissing', true);
    await expect.soft(page.getByRole('status')).toBeHidden();
    await box.click();
    await expect.soft(box).toBeChecked();
    // The page's look in both modes (global rule 2026-11-25).
    await brandLook(page, `${prefix}/sign-up light`);
    await brandLookInDark(page, `${prefix}/sign-up/`);
    expect.soft(starts, 'no code asked for while the box was unticked').toEqual([]);
    expect(refusals).toEqual([]);
  });

  // Link previews (shyden-labs/ShyTalk#198 AC1, AC3): every page the site builds in this language, read as a preview
  // fetcher reads it (its HTML as served, no scripts run, so a page that sends a signed-out visitor on still counts),
  // its tags in this language with addresses on the built environment's origin, and its picture 1200 by 630 and more
  // than one colour. The home page opens once; each page is fetched from it.
  // The support page embeds ShyDesk's support piece (shyden-labs/ShyTalk#37 AC1).
  test(`${lang}: the support page shows its heading and lines, and embeds ShyDesk's contact piece in ${lang}, passes axe, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(localePath(locale, SUPPORT_PATH), { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    await expect.soft(page.locator('html')).toHaveAttribute('lang', lang);
    await expect.soft(page.getByRole('heading', { level: 1 })).toHaveText(t(locale, 'support.title'));
    // The one line above the form: none says the form is in English (shyden-labs/ShyTalk#668).
    await expect.soft(page.locator('[data-line]')).toHaveCount(1);
    await expect.soft(page.locator('[data-line="intro"]')).toBeVisible();
    await expect.soft(page.locator('[data-line="intro"]')).toHaveText(t(locale, 'support.intro'));
    const piece = page.locator('shydesk-support');
    await expect.soft(piece).toHaveAttribute('product', 'shytalk');
    await expect.soft(piece).toHaveAttribute('view', 'contact');
    await expect.soft(piece).toHaveAttribute('lang', locale);
    await expect.soft(page.locator('script[src$="/embed.js"]')).toHaveAttribute('src', `${builtShydeskOrigin()}/embed.js`);
    // Its look in both modes (shyden-labs/ShyTalk#410, #586), and the piece's space held in each (shyden-labs/ShyTalk#726).
    await brandLook(page, `${localePath(locale, SUPPORT_PATH)} light`);
    expect.soft(await reservedSpace(piece), 'light').toEqual(RESERVED_SPACE.contact);
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto(localePath(locale, SUPPORT_PATH), { waitUntil: 'load' });
    await brandLook(page, `${localePath(locale, SUPPORT_PATH)} dark`);
    expect.soft(await reservedSpace(piece), 'dark').toEqual(RESERVED_SPACE.contact);
    await page.emulateMedia({ colorScheme: 'light' });
    expect(refusals).toEqual([]);
  });

  test(`${lang}: every page carries its link preview and its language menu in ${lang}, each preview picture is 1200 by 630 and not one flat colour, no page offers an email address, and none outside closed testing links to it while its switch is off`, async ({
    page,
  }) => {
    const origin = builtSiteOrigin();
    await page.goto(`${prefix}/`, { waitUntil: 'load' });
    for (const file of sitePages(PAGE_FILES, locale)) {
      const path = pagePath(file);
      const facts = await page.evaluate<PreviewFacts>(
        `(${PREVIEW_FACTS})(${JSON.stringify(pageUrl('', path))}, ${JSON.stringify(PREVIEW_TAGS)}, ${JSON.stringify(DOOR_PASS)})`,
      );
      expect.soft(facts.title, file).not.toBe('');
      expect.soft(facts, file).toEqual(wantedPreview(origin, locale, lang, path, facts.title, facts.closedTestingLinks));
    }
    // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
    expect(test.info().errors).toEqual([]);
  });

  // One look on every page (shyden-labs/ShyTalk#410; Shyden 2026-11-29): the holding home's navy and brand font in
  // light and dark mode alike, each page passing axe, contrast included, in each. One test per page, both modes inside:
  // every page in one test outgrew the 30 s test timeout (PR #467 run 46256710688). A page its own journey opens has
  // its look checked there instead (shyden-labs/ShyTalk#586: one journey, all its assertions).
  for (const file of sitePages(PAGE_FILES, locale).filter((built) => !lookedInItsJourney(pageUrl('', pagePath(built)), locale))) {
    const path = pageUrl('', pagePath(file));
    test(`${lang}: the navy brand look in light and dark mode on ${path}, passing axe in each`, async ({ page }) => {
      for (const scheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme: scheme });
        const response = await page.goto(path, { waitUntil: 'load' });
        // The page itself answers, not the site's 404 page, which wears the same look (shyden-labs/ShyTalk#685 AC3).
        // Judged on the first visit only: each test's browser starts with an empty cache, so that visit is fresh,
        // while Firefox and WebKit revalidate the second visit of the same address and get 304 (run 52387930248).
        if (scheme === 'light') expect.soft(response?.status(), path).toBe(200);
        // The account and staff floor pages send a signed-out visitor on to sign in once their session check answers:
        // judged where it lands, once that page has loaded its styles (its heading is in the document before they apply).
        if (path.endsWith('/account/') || path.endsWith('/staff/floor')) {
          await expect(page.getByRole('heading', { level: 1 })).toHaveText(t(locale, 'account.signInTitle'));
          await page.waitForLoadState('load');
        }
        await brandLook(page, `${path} ${scheme}`);
      }
      // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
      expect(test.info().errors).toEqual([]);
    });
  }

  // The roadmap (shyden-labs/ShyTalk#321 AC3): the board drawn at once, never a loading line, each milestone a button
  // named with its state that opens its own panel, the one bar, and when the board was read in the visitor's own zone.
  test(`${lang}: the roadmap page shows the board at once in ${lang}, its heading, a button named with its state for each milestone, the bar and when it was last read; a press opens that milestone's panel and Close shuts it; it passes axe and fits a phone's width, with no CSP refusal`, async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${prefix}/roadmap`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    await expect.soft(page.locator('html')).toHaveAttribute('lang', lang);
    const heading = page.getByRole('heading', { level: 1 });
    await expect.soft(heading).toBeVisible();
    await expect.soft(heading).toHaveText(t(locale, 'roadmap.heading'));
    // Its look in both modes as it first opens (shyden-labs/ShyTalk#410, #586); the journey then carries on here, opened
    // again in light.
    await brandLook(page, `${prefix}/roadmap light`);
    await brandLookInDark(page, `${prefix}/roadmap`);
    await page.reload({ waitUntil: 'load' });
    const buttons = page.locator('.map button.spot');
    await expect.soft(buttons).toHaveCount(MILESTONES);
    const labels = await buttons.evaluateAll((all) => all.map((button) => button.getAttribute('aria-label') ?? ''));
    const endings = stateEndings(locale);
    expect.soft(labels.filter((label) => !endings.some((ending) => label.endsWith(ending)))).toEqual([]);
    await expect.soft(page.locator('.bar-words')).toHaveText(linePattern(locale, 'roadmap.bar'));
    // The estimated launch, said to be an estimate (shyden-labs/ShyTalk#409).
    await expect.soft(page.locator('#roadmap-launch')).toHaveText(linePattern(locale, 'roadmap.launch'));
    // The bar reads as progress (shyden-labs/ShyTalk#408): a progress bar valued at its words' percent, written inside it.
    const percent = /\d+/.exec((await page.locator('.bar-words').textContent()) ?? '')?.[0] ?? 'none';
    const bar = page.getByRole('progressbar');
    await expect.soft(bar).toHaveAttribute('aria-valuenow', percent);
    await expect.soft(bar.locator('.bar-percent')).toHaveText(`${percent}%`);
    // Worded in the browser's own zone, named, as the page's own code words it.
    const updated = page.locator('#roadmap-updated');
    const readAt = (await updated.getAttribute('data-read-at')) ?? '';
    const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
    await expect.soft(updated).toHaveText(updatedLine(readAt, pageWords(locale), locale, zone));
    // A press opens the milestone's own panel; Close shuts it, as a phone user shuts it (no Escape key: #381).
    const first = buttons.first();
    const panel = page.locator('#roadmap-panel');
    await first.click();
    await expect.soft(first).toHaveAttribute('aria-expanded', 'true');
    await expect.soft(panel).toBeVisible();
    await expect.soft(panel.getByRole('heading', { level: 2 })).toHaveText(labels[0]?.split(', ')[0] ?? '(no label)');
    await expect.soft(panel.getByRole('heading', { level: 3 })).toHaveText(t(locale, 'roadmap.brings'));
    const open = await axeScan(page).analyze();
    expect.soft(open.violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`)).toEqual([]);
    await panel.getByRole('button', { name: t(locale, 'roadmap.close') }).click();
    await expect.soft(panel).toBeHidden();
    await expect.soft(first).toHaveAttribute('aria-expanded', 'false');
    // In each colour mode (global rule 2026-11-25; shyden-labs/ShyTalk#362, #364): nothing lies over a bubble or a
    // label, no bubble lets what is under it show through, and every hello and label reads at 4.5:1 or more.
    for (const scheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      const drawing = await page.evaluate<RoadmapDrawing>(`(${ROADMAP_DRAWING})()`);
      expect.soft(drawing.scheme).toBe(scheme);
      expect.soft(drawing.covered, `${scheme}: covered`).toEqual([]);
      expect.soft(drawing.seeThrough, `${scheme}: see-through bubbles`).toEqual([]);
      expect.soft(drawing.lowContrast, `${scheme}: under 4.5:1`).toEqual([]);
      // The bar's percent too, in sight and the words' own (shyden-labs/ShyTalk#408 AC3).
      await expect.soft(bar.locator('.bar-percent'), `${scheme}: the bar's percent is out of sight`).toBeVisible();
      await expect.soft(bar.locator('.bar-percent'), `${scheme}: the bar's percent`).toHaveText(`${percent}%`);
    }
    // A phone's width: set here where the browser can take one, measured as it stands on a phone.
    if ((await page.evaluate(() => window.innerWidth)) > PHONE_WIDTH) {
      await page.setViewportSize({ width: NARROW_WIDTH, height: 740 });
      await page.reload({ waitUntil: 'load' });
    }
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
    expect.soft(fits, "the page fits a phone's width").toBe(true);
    expect.soft(refusals).toEqual([]);
    expect(test.info().errors).toEqual([]);
  });
}

/**
 * Escape shuts the roadmap's open panel (shyden-labs/ShyTalk#381 AC2), checked where a keyboard has an Escape key:
 * the desktop browsers. The shared roadmap test above shuts the panel by its Close button, as a phone user does.
 */
test(
  'Escape shuts the roadmap page’s open milestone panel',
  { tag: '@desktop', annotation: { type: 'group-only', description: 'phones have no physical keyboard, so no Escape key' } },
  async ({ page }) => {
    await page.goto('/roadmap', { waitUntil: 'load' });
    const first = page.locator('.map button.spot').first();
    const panel = page.locator('#roadmap-panel');
    await first.click();
    await expect.soft(panel).toBeVisible();
    await expect.soft(first).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect.soft(panel).toBeHidden();
    await expect.soft(first).toHaveAttribute('aria-expanded', 'false');
    expect(test.info().errors).toEqual([]);
  },
);

/**
 * The roadmap's live board (shyden-labs/ShyTalk#321 AC3), once per browser: an open page takes each fresh board read
 * as it comes, with no reload. A signed delivery for ShyTalk's board asks for the read, as GitHub's webhook does; on
 * CI the board is the stand-in's (tests/end-to-end/github-stand-in.ts), on the phones DEV's own. A real board edit reaching
 * an open page within 10 s is measured by hand (AC5).
 */
test('the roadmap page takes a fresh board read on its own, with no reload', async ({ page, request }) => {
  // What the browser says of its socket and in its console, so a socket that will not open fails naming why.
  const trouble: string[] = [];
  page.on('websocket', (socket) => {
    socket.on('socketerror', (error) => trouble.push(`socket error: ${error}`));
    socket.on('close', () => trouble.push('socket closed'));
  });
  page.on('console', (message) => {
    if (message.type() === 'error') trouble.push(`console: ${message.text()}`);
  });
  await page.goto('/roadmap', { waitUntil: 'load' });
  const live = page.locator('#roadmap-live');
  // A wait, then one assertion: an expect.poll counts a step per try, so its count would differ by browser speed.
  const opened = await page
    .locator('#roadmap-live[data-socket="open"]')
    .waitFor({ timeout: 5_000 })
    .then(
      () => true,
      () => false,
    );
  expect(opened ? 'open' : trouble.join('; ') || 'not open yet').toBe('open');
  const before = Number(await live.getAttribute('data-version'));
  await page.evaluate(() => {
    (window as { notReloaded?: boolean }).notReloaded = true;
  });
  const { body, headers } = boardDelivery(e2eWebhookSecret());
  const answer = await request.post('/hooks/github', { data: body, headers });
  expect(answer.status()).toBe(202);
  expect(await answer.json()).toEqual({ state: 'reading' });
  await expect(live).not.toHaveAttribute('data-version', String(before), { timeout: 10_000 });
  expect(Number(await live.getAttribute('data-version'))).toBeGreaterThan(before);
  expect(await page.evaluate(() => (window as { notReloaded?: boolean }).notReloaded)).toBe(true);
  await expect(page.locator('.map button.spot')).toHaveCount(MILESTONES);
});

/**
 * The closed-testing journey, in English, once per browser (shyden-labs/ShyTalk#55
 * AC7, shyden-labs/ShyTalk#150): apply through the real form with real typing
 * and clicks, follow the mailed link, press the button, see "confirmed". CI's
 * mail goes to the stand-in; the phones' goes out for real, to the test mailbox
 * (the `mailbox` fixture). Each browser applies once, inside APPLY_LIMIT's 5 a minute.
 */
/**
 * The two pages ShyDesk's emails and notices link to, in a Thai browser, so that English picked from the menu is a
 * real choice against the browser's language (shyden-labs/ShyTalk#352). Titled, as one-suite reads an untitled group's tests
 * under a name its counter does not give them.
 */
test.describe('in a Thai browser', () => {
  test.use({ locale: 'th-TH' });

  /**
   * The one ticket page ShyDesk's emailed link opens (shyden-labs/ShyTalk#37 AC1): it lands on the ticket page of the
   * language it shows, with the emailed token still in the fragment, and opens the piece's ticket view in that language.
   * Which browser language picks which page is the unit test's (tests/unit/support-page.test.ts).
   */
  test('the ticket page opens the ticket view in the browser’s language, keeping the emailed token, which its language menu keeps, English staying English, passes axe, with no CSP refusal', async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${TICKET_PATH}#t=${E2E_TICKET_TOKEN}`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    const piece = page.locator('shydesk-support[view="ticket"]');
    await expect.soft(piece).toHaveCount(1);
    const shown = await page.locator('html').getAttribute('lang');
    const locale = LOCALES.find((each) => langTag(each) === shown) ?? 'en';
    const address = new URL(page.url());
    expect.soft(`${address.pathname}${address.hash}`).toBe(`${localePath(locale, TICKET_PATH)}#t=${E2E_TICKET_TOKEN}`);
    await expect.soft(page.getByRole('heading', { level: 1 })).toHaveText(t(locale, 'support.ticketTitle'));
    // No line above the thread: none says the form is in English (shyden-labs/ShyTalk#668).
    await expect.soft(page.locator('[data-line]')).toHaveCount(0);
    await expect.soft(piece).toHaveAttribute('product', 'shytalk');
    await expect.soft(piece).toHaveAttribute('lang', locale);
    expect.soft(await reservedSpace(piece), 'ticket').toEqual(RESERVED_SPACE.statusLine);
    await menuKeepsToken(page, locale, TICKET_PATH, `#t=${E2E_TICKET_TOKEN}`, 'ticket');
    const { violations } = await axeScan(page).analyze();
    expect.soft(violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`)).toEqual([]);
    expect(refusals).toEqual([]);
  });

  /**
   * The one appeal page a punishment notice links to (shyden-labs/ShyTalk#310 AC4): it lands on the appeal page of the
   * language it shows, with the notice's token still in the fragment, and opens the piece's appeal view in that language.
   */
  test('the appeal page opens the appeal view in the browser’s language, keeping the notice’s token, which its language menu keeps, English staying English, passes axe, with no CSP refusal', async ({
    page,
  }) => {
    const refusals = await cspRefusals(page);
    const response = await page.goto(`${APPEAL_PATH}#appeal=${E2E_APPEAL_TOKEN}`, { waitUntil: 'load' });
    expect.soft(response?.status()).toBe(200);
    const piece = page.locator('shydesk-support[view="appeal"]');
    await expect.soft(piece).toHaveCount(1);
    const shown = await page.locator('html').getAttribute('lang');
    const locale = LOCALES.find((each) => langTag(each) === shown) ?? 'en';
    const address = new URL(page.url());
    expect.soft(`${address.pathname}${address.hash}`).toBe(`${localePath(locale, APPEAL_PATH)}#appeal=${E2E_APPEAL_TOKEN}`);
    await expect.soft(page.getByRole('heading', { level: 1 })).toHaveText(t(locale, 'support.appealTitle'));
    // The one line above the form: none says the form is in English (shyden-labs/ShyTalk#668).
    await expect.soft(page.locator('[data-line]')).toHaveCount(1);
    await expect.soft(page.locator('[data-line="appealIntro"]')).toBeVisible();
    await expect.soft(page.locator('[data-line="appealIntro"]')).toHaveText(t(locale, 'support.appealIntro'));
    await expect.soft(piece).toHaveAttribute('product', 'shytalk');
    await expect.soft(piece).toHaveAttribute('lang', locale);
    await expect.soft(page.locator('script[src$="/embed.js"]')).toHaveAttribute('src', `${builtShydeskOrigin()}/embed.js`);
    expect.soft(await reservedSpace(piece), 'appeal').toEqual(RESERVED_SPACE.statusLine);
    await menuKeepsToken(page, locale, APPEAL_PATH, `#appeal=${E2E_APPEAL_TOKEN}`, 'appeal');
    const { violations } = await axeScan(page).analyze();
    expect.soft(violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`)).toEqual([]);
    expect(refusals).toEqual([]);
  });
});

test('applying and following the mailed link confirms the address', async ({ page, mailbox }) => {
  await page.goto('/closed-testing', { waitUntil: 'load' });
  await page.getByLabel(t('en', 'closedTesting.emailLabel')).pressSequentially(mailbox.address);
  await page.getByLabel(t('en', 'closedTesting.adultLabel')).check();
  await page.getByRole('button', { name: t('en', 'closedTesting.submit') }).click();
  const answer = page.getByRole('status');
  await expect(answer).toBeVisible();
  await expect(answer).toHaveText(t('en', 'closedTesting.sent'));

  const { subject, confirmLink } = await mailbox.mail();
  expect(subject).toBe(t('en', 'closedTesting.mailSubject'));

  // The Worker builds the link from its own SITE_ORIGIN; the CI end-to-end suite serves the same path locally.
  const { pathname, search } = new URL(confirmLink);
  await page.goto(`${pathname}${search}`, { waitUntil: 'load' });
  await page.getByRole('button', { name: t('en', 'closedTesting.confirmButton') }).click();
  await page.waitForURL('**/closed-testing/confirmed');
  const heading = page.getByRole('heading', { level: 1 });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveText(t('en', 'closedTesting.confirmedHeading'));
});

/**
 * The site mails at most 10 codes a minute to one connection (`SIGN_IN_LIMIT` in workers/web/wrangler.json), and this
 * file's journeys run one after another from CI's one connection, as a class on one school's connection would. Since a
 * sign-in mails a code too (shyden-labs/ShyTalk#677) they start about 11 in a minute, so each start first waits for a
 * free place in that minute instead of meeting "Too many tries": a busy resource is waited for, the wait said and
 * bounded by the minute, and the test's time grows by it. The phones need none: each mail takes them up to 48 s
 * (2026-11-13).
 */
const MAIL_STARTS_PER_MINUTE = 10;
/**
 * A new address for each send: the site mails one address at most 3 codes in 15 minutes (`LIMIT_15_MIN` in
 * workers/web/src/app/email-code.ts), so five languages sending to one address met "Too many tries" from the fourth on
 * (vi and zh-Hans, run 52434156503).
 */
function freshAddress(locale: Locale): string {
  return `nobody-${locale.toLowerCase()}-${String(Date.now())}@example.test`;
}
const MINUTE_MS = 60_000;
const mailStarts: number[] = [];
async function mailSlot(): Promise<void> {
  const now = Date.now();
  const recent = mailStarts.filter((at) => now - at < MINUTE_MS);
  const oldest = recent.at(-MAIL_STARTS_PER_MINUTE);
  if (recent.length >= MAIL_STARTS_PER_MINUTE && oldest !== undefined) {
    // A second past the minute, for the limiter's own clock.
    const wait = MINUTE_MS - (now - oldest) + 1_000;
    console.log(
      `waiting ${String(Math.ceil(wait / 1_000))} s for the connection's mail limit (${String(MAIL_STARTS_PER_MINUTE)} a minute)`,
    );
    test.info().setTimeout(test.info().timeout + wait);
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  mailStarts.push(Date.now());
}

/**
 * The first step on the sign-in page (shyden-labs/ShyTalk#677): the address typed, a new sign-in code mailed and typed.
 * Each mail source answers only the newest mail, which may be a notice with no code (a recovery's), so it waits for a
 * code mail other than the newest one before the send.
 */
async function firstStepByCode(page: Page, mailbox: Mailbox): Promise<void> {
  const before = (await mailbox.anyMail()).text;
  await page.getByLabel(t('en', 'account.emailLabel')).pressSequentially(mailbox.address);
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  await expect(page.getByRole('status')).toHaveText(t('en', 'account.sent'));
  await expect
    .poll(
      async () => {
        const newest = await mailbox.anyMail();
        return newest.subject === t('en', 'email.codeSubject') && newest.text !== before;
      },
      { timeout: MAIL_CEILING_MS },
    )
    .toBe(true);
  await page.getByLabel(t('en', 'account.codeLabel')).pressSequentially(codeIn(await mailbox.anyMail()));
  await page.getByRole('button', { name: t('en', 'account.signInWithCode'), exact: true }).click();
}

/**
 * Joining, in English (shyden-labs/ShyTalk#133, #134): the real form with real typing; the code read from the mail the
 * site sent; an authenticator app set up from the key the page shows (its code computed as the member's app would); the
 * ten recovery codes shown once; then the account page. Answers the authenticator's secret and the recovery codes.
 */
async function joinWithAuthenticator(page: Page, mailbox: Mailbox): Promise<{ secret: Uint8Array; codes: string[] }> {
  await page.goto('/sign-up', { waitUntil: 'load' });
  // The form shows once the page has asked whether it is signed in (#213): typing waits for it, as a person does.
  await expect(page.getByLabel(t('en', 'account.emailLabel'))).toBeVisible();
  await page.getByLabel(t('en', 'account.emailLabel')).pressSequentially(mailbox.address);
  // The terms first, by a real click on the unticked box (shyden-labs/ShyTalk#142 AC1).
  await page.locator('#email-flow').getByRole('checkbox').click();
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  const answer = page.getByRole('status');
  await expect(answer).toBeVisible();
  await expect(answer).toHaveText(t('en', 'account.sent'));

  const mail = await mailbox.anyMail();
  expect(mail.subject).toBe(t('en', 'email.codeSubject'));
  await page.getByLabel(t('en', 'account.codeLabel')).pressSequentially(codeIn(mail));
  await page.getByRole('button', { name: t('en', 'account.confirmCode') }).click();
  await expect(answer).toHaveText(t('en', 'account.signUpConfirmed'));
  await expect(page.getByLabel(t('en', 'account.emailLabel'))).toBeHidden();

  await page.getByRole('button', { name: t('en', 'account.useAuthenticator') }).click();
  const key = page.getByTestId('totp-secret');
  await expect(key).toBeVisible();
  const secret = base32((await key.textContent()) ?? '');
  await page.getByLabel(t('en', 'account.authenticatorCodeLabel')).pressSequentially(await totpAt(secret, 0));
  await page.getByRole('button', { name: t('en', 'account.confirmAuthenticator'), exact: true }).click();

  const codes = page.getByTestId('recovery-codes').getByRole('listitem');
  await expect(codes).toHaveCount(10);
  await expect(codes.first()).toHaveText(/^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  const saved = await codes.allTextContents();
  await page.getByRole('button', { name: t('en', 'account.codesSaved') }).click();

  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
  await expect(page.getByTestId('method-authenticator')).toHaveText(t('en', 'account.authenticatorOn'));
  await expect(page.getByTestId('devices').getByRole('listitem')).toHaveCount(1);
  return { secret, codes: saved };
}

/**
 * Each journey below joins with its own address: a sign-in mails a code too (#677), and one address may be mailed 3
 * times in 15 minutes (LIMIT_15_MIN), so no journey mails one address more than that. The authenticator path runs
 * unchanged in every browser; passkeys are proven on the phones by real touches (spec 2026-11-09, Proof).
 */
test('joining with the mailed code and an authenticator app, then signing back in with it', async ({ page, mailbox }) => {
  const { secret } = await joinWithAuthenticator(page, mailbox);
  await page.getByRole('button', { name: t('en', 'account.signOut'), exact: true }).click();
  await page.waitForURL('**/sign-in/');
  await firstStepByCode(page, mailbox);
  // The member holds an authenticator and recovery codes, no passkey: only those are asked for, before any account page (#677 AC2).
  await expect(page.getByTestId('second-step')).toBeVisible();
  await expect(page.getByRole('button', { name: t('en', 'account.signInWithPasskey') })).toBeHidden();
  await expect(page.getByRole('button', { name: t('en', 'account.useRecoveryCode'), exact: true })).toBeVisible();
  await page.getByLabel(t('en', 'account.authenticatorCodeLabel')).pressSequentially(await totpAt(secret, 1));
  await page.getByRole('button', { name: t('en', 'account.signInWithAuthenticator'), exact: true }).click();
  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
  await expect(page.getByTestId('recovery-pending')).toBeHidden();
});

test('a recovery started for an address shows once the member signs in with a saved recovery code, and is cancelled there', async ({
  page,
  mailbox,
}) => {
  const { codes } = await joinWithAuthenticator(page, mailbox);
  const answer = page.getByRole('status');
  const pending = page.getByTestId('recovery-pending');
  // Signed in, the sign-up and recovery pages say so and offer Sign out before anything else (#213).
  const signedIn = page.getByTestId('signed-in');
  const emailField = page.getByLabel(t('en', 'account.emailLabel'));
  await page.goto('/sign-up', { waitUntil: 'load' });
  await expect(signedIn).toBeVisible();
  await expect(signedIn).toHaveText(t('en', 'account.signedInFirst'));
  await expect(emailField).toBeHidden();
  await page.goto('/recover', { waitUntil: 'load' });
  await expect(signedIn).toBeVisible();
  await expect(signedIn).toHaveText(t('en', 'account.signedInFirst'));
  await expect(emailField).toBeHidden();
  await page.getByRole('button', { name: t('en', 'account.signOut'), exact: true }).click();
  await expect(emailField).toBeVisible();
  await expect(signedIn).toBeHidden();

  // A recovery started for this address shows on a signed-in device, which cancels it there (#133 AC3).
  const signUpCode = codeIn(await mailbox.anyMail());
  await emailField.pressSequentially(mailbox.address);
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  await expect(answer).toHaveText(t('en', 'account.sent'));
  // Each mail source answers only the newest mail: wait until the recovery code has replaced the sign-up one.
  // Real mail took 48 s on the phones (2026-11-13): poll as long as the mail reader waits (shyden-labs/ShyTalk#185).
  await expect.poll(async () => codeIn(await mailbox.anyMail()), { timeout: MAIL_CEILING_MS }).not.toBe(signUpCode);
  await page.getByLabel(t('en', 'account.codeLabel')).pressSequentially(codeIn(await mailbox.anyMail()));
  await page.getByRole('button', { name: t('en', 'account.confirmCode') }).click();
  await expect(answer).toHaveText(filled(t('en', 'account.recoveryStarted'), '{completesAt}'));

  // Signing back in with a recovery code: the authenticator's next steps may not have come round yet.
  await page.goto('/sign-in', { waitUntil: 'load' });
  await firstStepByCode(page, mailbox);
  await page.getByRole('button', { name: t('en', 'account.useRecoveryCode'), exact: true }).click();
  await page.getByLabel(t('en', 'account.recoveryCodeLabel')).pressSequentially(codes[0] ?? '');
  await page.getByRole('button', { name: t('en', 'account.signInWithRecoveryCode'), exact: true }).click();
  // A recovery code's sign-in says how many are left before going on: ten were made, one is now used.
  await expect(answer).toHaveText(t('en', 'account.codesLeftAfterSignIn').replace('{count}', '9'));
  await page
    .locator('#signin-continue')
    .getByRole('link', { name: t('en', 'account.accountTitle'), exact: true })
    .click();
  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
  await expect(pending).toBeVisible();
  await expect(page.getByTestId('recovery-pending-text')).toHaveText(filled(t('en', 'account.recoveryPending'), '{startedAt}'));
  await page.getByRole('button', { name: t('en', 'account.cancelButton'), exact: true }).click();
  await expect(pending).toBeHidden();
});

test('a ShyDesk suspension blocks the member, whose sign-in then says so and links the appeal page', async ({ page, mailbox }) => {
  const { codes } = await joinWithAuthenticator(page, mailbox);
  const answer = page.getByRole('status');
  // A ShyDesk suspension blocks the member (#343 AC2): the app's sign-in names the member, ShyDesk's signed delivery
  // suspends them and ends their sessions, and the sign-in page then says the account is blocked and links the appeal page.
  // The app signs in from the same connection as this browser, as a phone on the same home network does: since #400 it
  // spends this member's own tries, not the connection's, so other journeys keep their own. No
  // client may name its own address (Cloudflare refuses a cf-connecting-ip header on a deployed host, error 1000).
  // The app's first step is an email code too, then the second step with its challenge (#677). Each call names its
  // platform and version as every app call must, or the version floor refuses it with 426 (#77 AC1).
  const lastCode = codeIn(await mailbox.anyMail());
  await mailSlot();
  expect(
    (
      await page.request.post('/api/app/email/start', {
        data: { email: mailbox.address, purpose: 'sign-in' },
        headers: appHeaders('android', '1.0.0'),
      })
    ).status(),
  ).toBe(202);
  await expect.poll(async () => codeIn(await mailbox.anyMail()), { timeout: MAIL_CEILING_MS }).not.toBe(lastCode);
  const firstStep = await page.request.post('/api/app/email/verify', {
    data: { email: mailbox.address, purpose: 'sign-in', code: codeIn(await mailbox.anyMail()) },
    headers: appHeaders('android', '1.0.0'),
  });
  expect(firstStep.status()).toBe(200);
  const { secondStep } = (await firstStep.json()) as { secondStep: { challenge: string } };
  const viaApp = await page.request.post('/api/app/sign-in/recovery-code', {
    data: { challenge: secondStep.challenge, code: codes[1] ?? '' },
    headers: appHeaders('android', '1.0.0'),
  });
  expect(viaApp.status()).toBe(200);
  const { userId } = (await viaApp.json()) as { userId: string };
  const suspension = suspensionDelivery(e2eShydeskSecret(), userId, Math.floor(Date.now() / 1000));
  const delivered = await page.request.post('/api/shydesk/callback', { data: suspension.body, headers: suspension.headers });
  expect(delivered.status()).toBe(200);
  await page.goto('/sign-in', { waitUntil: 'load' });
  await firstStepByCode(page, mailbox);
  await page.getByRole('button', { name: t('en', 'account.useRecoveryCode'), exact: true }).click();
  await page.getByLabel(t('en', 'account.recoveryCodeLabel')).pressSequentially(codes[2] ?? '');
  await page.getByRole('button', { name: t('en', 'account.signInWithRecoveryCode'), exact: true }).click();
  await expect(answer).toHaveText(t('en', 'account.memberBlocked'));
  // In each colour mode (global rule 2026-11-25): the blocked line and its appeal link pass axe, contrast included.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations } = await axeScan(page).analyze();
    expect
      .soft(
        violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`),
        `axe, blocked, ${scheme}`,
      )
      .toEqual([]);
  }
  await page
    .locator('#signin-appeal')
    .getByRole('link', { name: t('en', 'support.appealTitle'), exact: true })
    .click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'support.appealTitle'));
});

/** Matches `line` with its one `placeholder` filled by any text. */
function filled(line: string, placeholder: string): RegExp {
  const escaped = line.split(placeholder).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.+')}$`);
}

/**
 * The recovery pages, in English (shyden-labs/ShyTalk#133): asking to recover
 * shows the code step whether or not the address has an account, and the
 * notice's cancel page answers by its button only.
 */
/**
 * Joining without a second step (shyden-labs/ShyTalk#677 AC7, Shyden 2026-12-26: offered at sign-up, never required):
 * the mailed code, then "Skip for now"; the account page; sign-out; and signing back in with a mailed code alone,
 * straight to the account page with no second step asked.
 */
test('joining with the mailed code and skipping the second step, then signing back in with a code alone', async ({ page, mailbox }) => {
  await page.goto('/sign-up', { waitUntil: 'load' });
  await expect(page.getByLabel(t('en', 'account.emailLabel'))).toBeVisible();
  await page.getByLabel(t('en', 'account.emailLabel')).pressSequentially(mailbox.address);
  // The terms first, by a real click on the unticked box (shyden-labs/ShyTalk#142 AC1).
  await page.locator('#email-flow').getByRole('checkbox').click();
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  await expect(page.getByRole('status')).toHaveText(t('en', 'account.sent'));
  await page.getByLabel(t('en', 'account.codeLabel')).pressSequentially(codeIn(await mailbox.anyMail()));
  await page.getByRole('button', { name: t('en', 'account.confirmCode') }).click();
  await expect(page.getByRole('status')).toHaveText(t('en', 'account.signUpConfirmed'));
  // In each colour mode (global rule 2026-11-25): the second step's offer and its Skip button pass axe, contrast included.
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const { violations } = await axeScan(page).analyze();
    expect
      .soft(
        violations.map(({ id, nodes }) => `${id}: ${String(nodes.length)}`),
        `axe, second step offered, ${scheme}`,
      )
      .toEqual([]);
  }
  await page.getByRole('button', { name: t('en', 'account.skipSecondStep'), exact: true }).click();

  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
  await expect(page.getByTestId('method-authenticator')).toHaveText(t('en', 'account.authenticatorOff'));
  await page.getByRole('button', { name: t('en', 'account.signOut'), exact: true }).click();

  await page.waitForURL('**/sign-in/');
  await firstStepByCode(page, mailbox);
  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
});

test('asking to recover shows the code step, and a cancel link answers on its press', async ({ page, mailbox }) => {
  await page.goto('/recover', { waitUntil: 'load' });
  // The form shows once the page has asked whether it is signed in (#213).
  await expect(page.getByLabel(t('en', 'account.emailLabel'))).toBeVisible();
  // A recovery accepts nothing new: no terms box (shyden-labs/ShyTalk#142).
  await expect(page.getByRole('checkbox')).toHaveCount(0);
  await page.getByLabel(t('en', 'account.emailLabel')).pressSequentially(mailbox.address);
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  const answer = page.getByRole('status');
  await expect(answer).toHaveText(t('en', 'account.sent'));
  await expect(page.getByLabel(t('en', 'account.codeLabel'))).toBeVisible();

  await page.goto('/recover/cancel/#not-a-real-token', { waitUntil: 'load' });
  const cancelAnswer = page.getByRole('status');
  await expect(cancelAnswer).toBeHidden();
  await page.getByRole('button', { name: t('en', 'account.cancelButton') }).click();
  await expect(cancelAnswer).toHaveText(t('en', 'account.cancelled'));
});

/**
 * The private API docs (shyden-labs/ShyTalk#100 AC3) answer only staff: a visitor who is not signed in gets the
 * site's own 404 page for the page and for the spec it reads, with nothing of either in the answer.
 */
test('the private API docs answer a signed-out visitor with the 404 page, the spec included', async ({ page, request }) => {
  const refusals = await cspRefusals(page);
  for (const path of ['/staff/api-docs/', '/staff/api-docs']) {
    const response = await page.goto(path, { waitUntil: 'load' });
    expect.soft(response?.status(), path).toBe(404);
    await expect.soft(page.getByRole('navigation'), path).toBeVisible();
    await expect.soft(page.locator('#swagger-ui'), path).toHaveCount(0);
  }
  const spec = await request.get('/staff/api-docs/openapi.json');
  expect.soft(spec.status()).toBe(404);
  expect.soft(spec.headers()['cache-control']).toBe('no-store');
  expect.soft(await spec.text()).not.toContain('"openapi"');
  expect.soft(refusals).toEqual([]);
  // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
  expect(test.info().errors).toEqual([]);
});

/**
 * Signs in as the run's seeded account of `role` for this browser (shyden-labs/ShyTalk#692 AC1) by real input: its
 * address and the code its authenticator shows now, typed key by key, as a member signs in.
 */
async function signInAs(page: Page, role: E2eRole): Promise<void> {
  const account = e2eAccount(role, test.info().project.name);
  const key = e2eAuthenticatorKey(process.env.E2E_DOOR_SECRET ?? '', account.id);
  // The sign-in page asks for a mailed code first, then the authenticator as the second step (shyden-labs/ShyTalk#677).
  // The seeded address is no test's own: its code is read from the stand-in, waiting for a code mail newer than any it held.
  const newest = (): Promise<{ subject: string; text: string } | null> => standInMail(page.request, account.email).catch(() => null);
  const before = (await newest())?.text;
  await page.goto('/sign-in/', { waitUntil: 'load' });
  await page.getByLabel(t('en', 'account.emailLabel')).pressSequentially(account.email);
  await mailSlot();
  await page.getByRole('button', { name: t('en', 'account.sendCode') }).click();
  await expect(page.getByRole('status')).toHaveText(t('en', 'account.sent'));
  await expect
    .poll(
      async () => {
        const mail = await newest();
        return mail?.subject === t('en', 'email.codeSubject') && mail.text !== before;
      },
      { timeout: MAIL_CEILING_MS },
    )
    .toBe(true);
  const mail = await newest();
  if (mail === null) throw new Error(`the stand-in holds no mail for ${account.email}`);
  await page.getByLabel(t('en', 'account.codeLabel')).pressSequentially(codeIn(mail));
  await page.getByRole('button', { name: t('en', 'account.signInWithCode'), exact: true }).click();
  await expect(page.getByTestId('second-step')).toBeVisible();
  await page.getByLabel(t('en', 'account.authenticatorCodeLabel')).pressSequentially(await totpAt(key, 0));
  await page.getByRole('button', { name: t('en', 'account.signInWithAuthenticator'), exact: true }).click();
  await page.waitForURL('**/account/');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(t('en', 'account.accountTitle'));
}

/** axe, contrast included, and each form field's edge at 3:1 (shyden-labs/ShyTalk#557), on the page as it stands. */
async function axeAndFields(page: Page, label: string): Promise<void> {
  const { violations } = await axeScan(page).analyze();
  const fields = fieldFindings(await page.evaluate<FieldSample[]>(`(${FIELD_COLOURS})()`), await page.locator(FIELD_SELECTOR).count());
  expect
    .soft(
      // Each rule with the first nodes it names, so a failure says where to look (shyden-labs/ShyTalk#696).
      [
        ...violations.map(
          ({ id, nodes }) =>
            `${id}: ${String(nodes.length)} (${nodes
              .slice(0, 3)
              .map(({ target }) => target.join(' '))
              .join('; ')})`,
        ),
        ...fields,
      ],
      `${label}: axe, and each field's edge at 3:1`,
    )
    .toEqual([]);
}

/**
 * Signed in as staff (shyden-labs/ShyTalk#692 AC1-3), in light and then dark mode (global rule 2026-11-25): the API docs
 * show Swagger UI with every documented path, only the page's own address under Servers and no CSP refusal, and pass
 * axe with each field's edge at 3:1 once every operation is opened; the floor page shows its form, passing the same.
 */
test('signed in as staff, the API docs and the floor page pass axe in light and dark mode, every operation opened', async ({ page }) => {
  // One journey, both modes (shyden-labs/ShyTalk#586), outgrows the 30 s test timeout: each of the 33 operations takes
  // a real click of 0.6 to 2.1 s to open and axe reads the opened page in up to 11 s, about 96 s for Firefox's two modes
  // (PR #693 run 51911609277's blob reports). Swagger re-renders the growing page on each click, so later clicks take
  // longer: on PR #697 run 51918875896 Firefox took 132 s and WebKit ran past 150 s (66 clicks 80 s, their checks 46 s,
  // axe 23 s, in its blob report) with every other step done. Playwright's per-test timeout, about 1.7 times that.
  test.setTimeout(300_000);
  const refusals = await cspRefusals(page);
  await signInAs(page, 'staff');
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const response = await page.goto('/staff/api-docs/', { waitUntil: 'load' });
    expect.soft(response?.status(), `${scheme}: the docs page`).toBe(200);
    const operations = page.locator('.opblock-summary-control');
    await expect(operations.first()).toBeVisible();
    const paths = await page.locator('.opblock-summary-path').evaluateAll((spans) => spans.map((span) => span.dataset.path ?? ''));
    expect
      .soft(
        [...new Set(paths)].sort((a, b) => a.localeCompare(b)),
        `${scheme}: every documented path`,
      )
      .toEqual(SPEC_PATHS);
    const servers = page.locator('.servers select option');
    await expect.soft(servers, `${scheme}: one server`).toHaveCount(1);
    await expect.soft(servers.first(), `${scheme}: the page's own address`).toHaveAttribute('value', new URL(page.url()).origin);
    for (const operation of await operations.all()) {
      await operation.click();
      await expect.soft(operation).toHaveAttribute('aria-expanded', 'true');
    }
    await axeAndFields(page, `/staff/api-docs/ ${scheme}`);

    await page.goto('/staff/floor', { waitUntil: 'load' });
    await expect.soft(page.getByTestId('floor-android'), `${scheme}: the floor form`).toBeVisible();
    await expect.soft(page.getByTestId('floor-ios'), `${scheme}: the floor form`).toBeVisible();
    await expect.soft(page.getByTestId('staff-floor-answer')).toBeHidden();
    await brandLook(page, `/staff/floor ${scheme}`);
  }
  expect.soft(refusals).toEqual([]);
  // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
  expect(test.info().errors).toEqual([]);
});

/**
 * A signed-in member who is not staff (shyden-labs/ShyTalk#692 AC4) gets the 404 page from the API docs, the spec
 * included, and the not-allowed message on the floor page, its form kept hidden.
 */
test('a signed-in member who is not staff gets the 404 page from the API docs and the not-allowed message on the floor page', async ({
  page,
}) => {
  await signInAs(page, 'member');
  const response = await page.goto('/staff/api-docs/', { waitUntil: 'load' });
  expect.soft(response?.status()).toBe(404);
  await expect.soft(page.getByRole('navigation')).toBeVisible();
  await expect.soft(page.locator('#swagger-ui')).toHaveCount(0);
  const spec = await page.request.get('/staff/api-docs/openapi.json');
  expect.soft(spec.status()).toBe(404);
  expect.soft(await spec.text()).not.toContain('"openapi"');
  await page.goto('/staff/floor', { waitUntil: 'load' });
  await expect.soft(page.getByTestId('staff-floor-answer')).toHaveText(t('en', 'staff.floor.notAllowed'));
  await expect.soft(page.getByTestId('floor-android')).toBeHidden();
  // Every soft check above held (shyden-labs/ShyTalk#353: one hard assertion SonarCloud counts, S2699).
  expect(test.info().errors).toEqual([]);
});
