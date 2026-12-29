/**
 * The Appium copy of the end-to-end suite (tests/end-to-end/site.spec.ts) for Safari on
 * the iPhone Air: Playwright cannot drive real Safari on a USB iPhone, so this
 * copy is the one approved exception to "one suite, run unchanged" (Shyden's
 * ruling 2026-11-05, shyden-labs/ShyTalk#112). Its titles must equal the
 * Playwright suite's exactly (tests/unit/phone-e2e-names.test.ts), and each
 * case checks what its Playwright twin checks.
 */
import { APPLE_BUTTON, appleButtonLook, type AppleButtonLook } from '../support/apple-button-look.ts';
import { BRAND_LOOK, lookedInItsJourney, type SiteLook } from '../support/site-look.ts';
import { FIELD_SELECTOR, fieldFindings, type FieldSample } from '../support/control-contrast.ts';
import assert from 'node:assert/strict';
import { LOCALES, langTag, localePath, t, type Locale } from '../../apps/web/src/i18n/t.ts';
import { APPEAL_PATH, SUPPORT_PATH, TICKET_PATH } from '../../apps/web/src/support.ts';
import { E2E_APPEAL_TOKEN, E2E_TICKET_TOKEN, builtShydeskOrigin } from '../support/support-page.ts';
import { HELLOS } from '../../apps/web/src/brand.ts';
import { LEGAL_DOCS, legalLines, legalLocale, legalPath } from '../../apps/web/src/legal/legal.ts';
import { ACCOUNT_PRIVACY_KEYS } from '../support/account-privacy.ts';
import { codeIn, envMailboxPassword, MAIL_CEILING_MS, plusAddress, waitForAnyMail, waitForMail } from './test-mailbox.ts';
import { base32, totpAt } from '../support/totp.ts';
import { SPEC_PATHS } from '../support/api-spec-paths.ts';
import { countingCheck, type Check } from './check.ts';
import { pagePath, pageUrl, sitePages } from '../../apps/web/src/preview.ts';
import { siteProviderIds } from '../../apps/web/src/provider-ids.ts';
import { PAGE_FILES, builtSiteOrigin, wantedPreview, type PreviewFacts } from '../support/link-preview.ts';
import { PHONE_WIDTH, wantedFacts, type HoldingFacts } from '../support/holding-facts.ts';
import { FULL_NAME_WIDTH, nextLocale, wantedLive, type MenuLive } from '../support/language-menu.ts';
import { MILESTONES, boardDelivery, linePattern, stateEndings, type RoadmapDrawing, type RoadmapFacts } from '../support/roadmap-page.ts';
import { e2eShydeskSecret, e2eWebhookSecret } from '../end-to-end/targets.ts';
import { suspensionDelivery } from '../support/shydesk-delivery.ts';
import { appHeaders } from '../support/app-headers.ts';
import { updatedLine } from '../../apps/web/src/roadmap/view.ts';
import { pageWords } from '../../apps/web/src/roadmap/words.ts';

/** What a case can ask of Safari; tests/phones/safari.ts drives it through Appium. */
export interface SafariPage {
  /** Opens a path on the target and answers the document's HTTP status. */
  goto(path: string): Promise<number>;
  /** Leaves no cookie or stored value from an earlier case, as each Playwright test starts with a fresh context. */
  freshStart(): Promise<void>;
  /** Every Content Security Policy refusal the console logged since the last `goto`. */
  cspRefusals(): Promise<string[]>;
  attribute(selector: string, name: string): Promise<string | null>;
  isVisible(selector: string): Promise<boolean>;
  text(selector: string): Promise<string>;
  /** The address Safari shows, after any redirect the page made itself. */
  url(): Promise<string>;
  /** Visible links whose accessible name is exactly `name`. */
  visibleLinks(name: string): Promise<number>;
  /** Links whose accessible name is exactly `name`, visible or not. */
  links(name: string): Promise<number>;
  /** Each element `selector` matches, as its `attributes` in order and then its trimmed text. */
  rows(selector: string, attributes: string[]): Promise<(string | null)[][]>;
  /** The holding page's look, by the end-to-end suite's own in-page check (shyden-labs/ShyTalk#273). */
  holdingFacts(): Promise<HoldingFacts>;
  /** The language menu as the page draws it, by the end-to-end suite's own in-page check (shyden-labs/ShyTalk#332). */
  menuLive(): Promise<MenuLive>;
  /** The elements `selector` matches: Playwright's `toHaveCount`. */
  count(selector: string): Promise<number>;
  /** axe's violations on the current page, as `id: node count`. */
  axeViolations(): Promise<string[]>;
  /** A real tap on the element, through WebDriverAgent. */
  tap(selector: string): Promise<void>;
  /** Taps `selector` and answers the address of the window it opened once on `host`, then closes that window (shyden-labs/ShyTalk#712). */
  openedWindow(selector: string, host: string): Promise<string>;
  /** Real typing into the element, key by key on the iPhone's keyboard, through WebDriverAgent. */
  type(selector: string, text: string): Promise<void>;
  /** Waits for `selector` to hold exactly `text`, failing at a ceiling and naming what it found. */
  waitForText(selector: string, text: string): Promise<void>;
  /** Waits for the current document to finish loading (`readyState` complete), failing at a ceiling and naming its state. */
  waitForLoad(): Promise<void>;
  /** The page at `path` as a link preview reads it, by the end-to-end suite's own in-page check (shyden-labs/ShyTalk#198). */
  previewFacts(path: string): Promise<PreviewFacts>;
  /** The roadmap page as the end-to-end suite reads it, by an in-page check (shyden-labs/ShyTalk#321). */
  roadmapFacts(): Promise<RoadmapFacts>;
  /** Marks the page, so a reload since shows as the mark gone (shyden-labs/ShyTalk#321). */
  markPage(): Promise<void>;
  /** Turns the iPhone to its light or dark appearance, as its own setting does (shyden-labs/ShyTalk#364). */
  appearance(style: 'light' | 'dark'): Promise<void>;
  /** The roadmap's drawing as the end-to-end suite reads it, by an in-page check (shyden-labs/ShyTalk#364). */
  roadmapDrawing(): Promise<RoadmapDrawing>;
  /** Each form field's colours, read by the shared in-page probe (shyden-labs/ShyTalk#557). */
  fieldColours(): Promise<FieldSample[]>;
  /** The page's background and brand font, read by the shared in-page reader (shyden-labs/ShyTalk#410). */
  siteLook(): Promise<SiteLook>;
  /** The sign-in page's Apple button, by the end-to-end suite's own in-page check (shyden-labs/ShyTalk#712). */
  appleButtonLook(): Promise<AppleButtonLook | null>;
}

export interface IphoneCase {
  title: string;
  /** Runs the case; each check goes through `check`, which counts it (shyden-labs/ShyTalk#180 AC7). */
  run: (page: SafariPage, check?: Check) => Promise<void>;
}

const LANGUAGES = [
  { lang: 'en', locale: 'en', prefix: '' },
  { lang: 'id', locale: 'id', prefix: '/id' },
  { lang: 'th', locale: 'th', prefix: '/th' },
  { lang: 'vi', locale: 'vi', prefix: '/vi' },
  { lang: 'zh-Hans', locale: 'zh', prefix: '/zh' },
] as const;

/** The holding page's lines under its name, by selector (shyden-labs/ShyTalk#273). */
const HOLDING_LINES = [
  ['p.badge', 'holding.comingSoon'],
  ['p.tagline', 'site.tagline'],
  // The invitation to the roadmap (shyden-labs/ShyTalk#407).
  ['p.roadmap-invite', 'holding.roadmapInvite'],
] as const;

/** Playwright's `getByRole('navigation')` and `getByRole('heading', { level: 1 })`, as CSS. */
const NAV = 'nav, [role="navigation"]';
const H1 = 'h1, [role="heading"][aria-level="1"]';

const STATEMENTS = ['noAccess', 'moreDetails', 'safeList', 'removed', 'retention'] as const;
const CONFIRM_BUTTON = '#confirm-button';

/** The checks both "answers" cases share: the page's language and navigation, and no CSP refusal. */
async function inLanguageWithoutRefusal(page: SafariPage, check: Check, lang: string): Promise<void> {
  check.equal(await page.attribute('html', 'lang'), lang);
  check.ok(await page.isVisible(NAV), 'no visible navigation');
  check.deepEqual(await page.cspRefusals(), []);
}

/** A case whose checks go through `check`, a fresh counter when the caller gives none. */
function counted(title: string, run: (page: SafariPage, check: Check) => Promise<void>): IphoneCase {
  return { title, run: (page, check = countingCheck()) => run(page, check) };
}

/**
 * A tap on the control named `name`, as Playwright's `getByRole(…, { name }).click()`: the name is a condition of the
 * press, not a check of its own, so it is not counted (shyden-labs/ShyTalk#180 AC7).
 */
async function tapNamed(page: SafariPage, selector: string, name: string): Promise<void> {
  const shown = await page.text(selector);
  if (shown !== name) throw new assert.AssertionError({ message: `${selector} is named "${shown}", not "${name}"` });
  await page.tap(selector);
}

/**
 * Runs every check in order, even after one fails, and answers each failure's reason: the case then makes one counted
 * check that there were none, as its Playwright twin ends with `expect(test.info().errors).toEqual([])`.
 */
async function failuresOf(checks: (() => Promise<void>)[]): Promise<string[]> {
  const failures: string[] = [];
  for (const each of checks) {
    try {
      await each();
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  return failures;
}

/**
 * Runs every check in order, even after one fails, then fails once naming
 * each failure: Playwright's `expect.soft`, for node's assert (one journey,
 * all its assertions; Shyden 2026-11-09, shyden-labs/ShyTalk#151).
 */
async function softly(checks: (() => Promise<void>)[]): Promise<void> {
  const failures = await failuresOf(checks);
  if (failures.length > 0) throw new assert.AssertionError({ message: failures.join('\n') });
}

/**
 * One look on every page (shyden-labs/ShyTalk#410), as the end-to-end suite's brandLook: the page as it stands wears the holding
 * home's navy and brand font, and passes axe, contrast included, with each form field's edge at 3:1, in the appearance it shows.
 */
async function brandLook(page: SafariPage, check: Check, label: string): Promise<void> {
  await softly([
    async () => {
      check.deepEqual(await page.siteLook(), BRAND_LOOK, `${label}: the brand look`);
    },
    async () => {
      // Each form field's edge at 3:1 beside axe's text contrast (WCAG 2.2 1.4.11; shyden-labs/ShyTalk#557).
      const fields = fieldFindings(await page.fieldColours(), await page.count(FIELD_SELECTOR));
      check.deepEqual([...(await page.axeViolations()), ...fields], [], `${label}: axe, and each field's edge at 3:1`);
    },
  ]);
}

/**
 * The page at `path` opened in the iPhone's dark appearance, its look and axe judged there, as the end-to-end suite's
 * brandLookInDark (shyden-labs/ShyTalk#586: one journey, all its assertions); the iPhone is left in light, as a visitor
 * first finds it, even when a check fails.
 */
async function brandLookInDark(page: SafariPage, check: Check, path: string): Promise<void> {
  await page.appearance('dark');
  try {
    await page.goto(path);
    await brandLook(page, check, `${path} dark`);
  } finally {
    await page.appearance('light');
  }
}

const MENU_BUTTON = 'details.lang-switch > summary';

/**
 * The language menu shut, opened by a tap (passing axe while open) and shut again (shyden-labs/ShyTalk#332), as the
 * end-to-end suite's menuOpensAndShuts: where it presses Enter, the phone, having no keyboard, taps, its real equivalent.
 */
async function menuOpensAndShuts(page: SafariPage, check: Check, locale: Locale): Promise<void> {
  let now = await page.menuLive();
  check.deepEqual(now, wantedLive(locale, now.width, false), 'the menu, shut');
  await page.tap(MENU_BUTTON);
  now = await page.menuLive();
  check.deepEqual(now, wantedLive(locale, now.width, true), 'the menu, opened by a tap');
  check.deepEqual(await page.axeViolations(), [], 'axe, the menu open');
  await page.tap(MENU_BUTTON);
  now = await page.menuLive();
  check.deepEqual(now, wantedLive(locale, now.width, false), 'the menu, shut by a tap');
}

/** The next language picked from the menu by taps opens `href`, in that language, as the end-to-end suite's menuPicks. */
async function menuPicks(page: SafariPage, check: Check, locale: Locale, href: string): Promise<void> {
  const next = langTag(nextLocale(locale));
  await page.tap(MENU_BUTTON);
  await page.tap(`details.lang-switch a.entry[hreflang="${next}"]`);
  check.equal(await pathWithin(page, href), href, "the picked language's page");
  check.equal(await page.attribute('html', 'lang'), next);
}

/**
 * On a page an emailed or notice link opens, as the end-to-end suite's menuKeepsToken (shyden-labs/ShyTalk#352): another language
 * picked by taps keeps the address's fragment; English picked stays English, keeping it, whatever Safari's language.
 */
async function menuKeepsToken(page: SafariPage, check: Check, locale: Locale, path: string, hash: string, view: string): Promise<void> {
  // The language after this one, never English: en, then id, th, vi, zh, and id again.
  const other = LOCALES[(LOCALES.indexOf(locale) % (LOCALES.length - 1)) + 1] as Locale;
  await page.tap(MENU_BUTTON);
  await page.tap(`details.lang-switch a.entry[hreflang="${langTag(other)}"]`);
  const elsewhere = `${localePath(other, path)}${hash}`;
  check.equal(await addressWithin(page, elsewhere), elsewhere, 'another language keeps the token');
  check.equal(await page.attribute(`shydesk-support[view="${view}"]`, 'lang'), other);
  await page.tap(MENU_BUTTON);
  await page.tap('details.lang-switch a.entry[hreflang="en"]');
  check.equal(await countWithin(page, 'shydesk-support[data-language-kept]'), 1, 'the page stays on English');
  check.equal(await addressWithin(page, `${path}${hash}`), `${path}${hash}`, 'English stays English, keeping the token');
  check.equal(await page.attribute('html', 'lang'), 'en');
}

/** Every page's viewport tag: the keyboard resizes the page, never pans over it (shyden-labs/ShyTalk#189). */
const VIEWPORT = 'width=device-width, initial-scale=1, interactive-widget=resizes-content';

function casesFor(lang: string, locale: Locale, prefix: string): IphoneCase[] {
  return [
    counted(
      `${lang}: the home page answers 200 in ${lang}, shows its heading, its roadmap link and no closed-testing link, passes axe, each footer legal link opens the right page, with its note if any, passing axe, and its language menu opens, shuts and changes the language, with no CSP refusal`,
      async (page, check) => {
        // Each goto starts the console afresh, so the refusals are gathered before each, and checked once at the end,
        // as Playwright checks the whole test's once.
        const refusals: string[] = [];
        await softly([
          async () => {
            check.equal(await page.goto(`${prefix}/`), 200);
          },
          async () => {
            check.equal(await page.attribute('html', 'lang'), lang);
          },
          async () => {
            // The keyboard resizes the page, never pans over it (shyden-labs/ShyTalk#189).
            check.equal(await page.attribute('meta[name="viewport"]', 'content'), VIEWPORT);
          },
          async () => {
            check.ok(await page.isVisible(NAV), 'no visible navigation');
          },
          async () => {
            check.ok(await page.isVisible(H1), 'no visible top heading');
          },
          async () => {
            check.equal(await page.text(H1), t(locale, 'home.heading'));
          },
          async () => {
            check.equal(await page.links(t(locale, 'home.apply')), 0);
          },
          async () => {
            check.equal(await page.links(t(locale, 'menu.closedTesting')), 0);
          },
          async () => {
            check.equal(await page.attribute('main a[data-roadmap]', 'href'), localePath(locale, '/roadmap'));
          },
          // Its look in both modes (shyden-labs/ShyTalk#586), the refusals so far gathered before the dark goto.
          async () => {
            await brandLook(page, check, `${prefix}/ light`);
          },
          async () => {
            refusals.push(...(await page.cspRefusals()));
            await brandLookInDark(page, check, `${prefix}/`);
          },
          async () => {
            // The footer reaches support through its page, never an email address (shyden-labs/ShyTalk#37 AC3):
            // Playwright's getByRole('contentinfo').getByRole('link', { name }), as the footer's support link.
            check.equal(await page.text('footer a[data-support]'), t(locale, 'footer.contact'));
            check.equal(await page.attribute('footer a[data-support]', 'href'), localePath(locale, SUPPORT_PATH));
          },
        ]);
        // Then each footer legal link (shyden-labs/ShyTalk#56 AC4; #180: one journey, as both opened the home page
        // first). A legal page in a language without its own text is the English page with an English footer, so the
        // next link in this language is found back on the home page; not after the last.
        const words = legalLines(legalLocale(locale));
        for (const doc of LEGAL_DOCS) {
          await page.tap(`footer a[data-legal="${doc}"]`);
          await check.waitForText(page, H1, words[doc].title);
          check.ok(await page.isVisible(H1), 'no visible top heading');
          check.equal(await page.attribute('html', 'lang'), legalLocale(locale));
          check.equal(await page.text('[data-governs]'), words.common.governs);
          if (locale === 'en' || locale === 'id') {
            check.equal(await page.isVisible('[data-english-only]:not([hidden])'), false);
          } else {
            const note = `[data-english-only="${locale}"]`;
            // The page's own script reveals the note once it loads: waited for, as Playwright's toBeVisible() waits.
            check.ok(await visibleWithin(page, note), 'no visible note');
            check.equal(await page.text(note), t(locale, 'footer.englishOnly'));
          }
          // #171 AC4: the privacy page shows what an account keeps, in English and in Indonesian.
          if (doc === 'privacy') {
            const privacy = words.privacy as Record<string, string | undefined>;
            const shown = await page.text('main');
            for (const key of ACCOUNT_PRIVACY_KEYS)
              check.ok(privacy[key] !== undefined && shown.includes(privacy[key]), `no privacy.${key}`);
          }
          check.deepEqual(await page.axeViolations(), []);
          if (doc !== LEGAL_DOCS.at(-1)) {
            refusals.push(...(await page.cspRefusals()));
            await page.goto(`${prefix}/`);
          }
        }
        // The language menu (shyden-labs/ShyTalk#332), as the end-to-end suite does: the phone's own width is its phone width.
        refusals.push(...(await page.cspRefusals()));
        await page.goto(`${prefix}/`);
        await softly([() => menuOpensAndShuts(page, check, locale)]);
        const narrow = await page.menuLive();
        check.ok(narrow.width < FULL_NAME_WIDTH, `the page is ${String(narrow.width)} wide, not under ${String(FULL_NAME_WIDTH)}`);
        check.deepEqual(narrow, wantedLive(locale, narrow.width, false), "the menu at a phone's width");
        await menuPicks(page, check, locale, localePath(nextLocale(locale), '/'));
        refusals.push(...(await page.cspRefusals()));
        check.deepEqual(refusals, []);
      },
    ),
    counted(`${lang}: an unknown page answers 404 in ${lang}, with no CSP refusal`, async (page, check) => {
      check.equal(await page.goto(`${prefix}/no-such-page`), 404);
      await inLanguageWithoutRefusal(page, check, lang);
      // Its look in both modes (shyden-labs/ShyTalk#410, #586).
      await brandLook(page, check, `${prefix}/404 light`);
      await brandLookInDark(page, check, `${prefix}/no-such-page`);
    }),
    counted(
      `${lang}: the holding page shows ShyTalk's brand, the language menu and the hellos, in ${lang}, passing axe, keeping still for reduced motion and fitting a phone, its menu opening, shutting and changing the language, with no CSP refusal`,
      async (page, check) => {
        check.equal(await page.goto(`${prefix}/holding`), 200);
        check.equal(await page.attribute('html', 'lang'), lang);
        await menuOpensAndShuts(page, check, locale);
        check.ok(await page.isVisible(H1), 'no visible top heading');
        check.equal(await page.text(H1), 'ShyTalk');
        check.equal(await page.text('h1 span'), 'Talk');
        // Playwright's toBeVisible and toHaveText on each line.
        for (const [selector, key] of HOLDING_LINES) {
          check.ok(await page.isVisible(selector), `no visible ${selector}`);
          check.equal(await page.text(selector), t(locale, key), selector);
        }
        check.ok((await page.visibleLinks(t(locale, 'holding.roadmapLink'))) > 0, 'no visible roadmap link');
        check.equal(await page.attribute('a.roadmap-link', 'href'), localePath(locale, '/roadmap'));
        check.deepEqual(
          await page.rows('ul.hellos > li', ['lang']),
          HELLOS.map(({ lang: helloLang, word }) => [helloLang, word]),
        );
        // Its look in both modes (shyden-labs/ShyTalk#410, #586); the journey then carries on here, opened again in light.
        await brandLook(page, check, `${prefix}/holding light`);
        await brandLookInDark(page, check, `${prefix}/holding`);
        await page.goto(`${prefix}/holding`);
        const facts = await page.holdingFacts();
        check.deepEqual(facts, wantedFacts(facts.width, facts.reducedMotion));
        // The end-to-end suite turns reduced motion on and narrows the page to a phone's width. WebDriver can do neither in
        // Safari: reduced motion is the iPhone's own setting (Settings > Accessibility > Motion), and its width is the
        // phone's own. Each step is measured as the phone stands, so the hellos move or keep still as its setting asks.
        const still = await page.holdingFacts();
        check.deepEqual(still, wantedFacts(still.width, still.reducedMotion));
        const phone = await page.holdingFacts();
        check.ok(phone.width <= PHONE_WIDTH, `the page is ${String(phone.width)} wide, not a phone's`);
        check.deepEqual(phone, wantedFacts(phone.width, phone.reducedMotion));
        const narrow = await page.menuLive();
        check.deepEqual(narrow, wantedLive(locale, narrow.width, false), "the menu at a phone's width");
        // A tap's navigation keeps the console's refusals since the last goto, so this reads the picked page's too.
        await menuPicks(page, check, locale, `/${nextLocale(locale)}/`);
        // The invitation leads to the roadmap by a real tap (shyden-labs/ShyTalk#407).
        await page.goto(`${prefix}/holding`);
        await page.tap('a.roadmap-link');
        check.ok((await page.url()).endsWith(localePath(locale, '/roadmap')), 'the roadmap link did not open the roadmap');
        check.deepEqual(await page.cspRefusals(), []);
      },
    ),
    counted(
      `${lang}: the closed-testing page shows the form and every statement in ${lang}, passes axe, with no CSP refusal`,
      async (page, check) => {
        check.equal(await page.goto(`${prefix}/closed-testing`), 200);
        check.equal(await page.attribute('html', 'lang'), lang);
        for (const line of STATEMENTS) {
          const selector = `[data-line="${line}"]`;
          check.ok(await page.isVisible(selector), `${line} is not visible`);
          check.equal(await page.text(selector), t(locale, `closedTesting.${line}`));
        }
        // Playwright's getByLabel(…) and getByRole('button', { name }) seen: the control shown, under its words.
        for (const [selector, words, what] of [
          ['#apply-email', await page.text('label[for="apply-email"]'), 'emailLabel'],
          ['#apply-adult', await page.text('label[for="apply-adult"]'), 'adultLabel'],
          ['#apply-submit', await page.text('#apply-submit'), 'submit'],
        ] as const) {
          const wanted = t(locale, `closedTesting.${what}`);
          check.ok((await page.isVisible(selector)) && words === wanted, `no visible ${selector} under "${wanted}": "${words}"`);
        }
        await brandLook(page, check, `${prefix}/closed-testing light`);
        check.deepEqual(await page.cspRefusals(), []);
        // Then in dark mode (shyden-labs/ShyTalk#410, #586), once the light page's refusals are read.
        await brandLookInDark(page, check, `${prefix}/closed-testing`);
      },
    ),
    counted(
      `${lang}: the confirm page passes axe, and its button with a dead link shows link-expired in ${lang}, with no CSP refusal`,
      async (page, check) => {
        await page.goto(`${prefix}/closed-testing/confirm?t=no-such-link`);
        await brandLook(page, check, `${prefix}/closed-testing/confirm light`);
        await tapNamed(page, CONFIRM_BUTTON, t(locale, 'closedTesting.confirmButton'));
        await check.waitForText(page, H1, t(locale, 'closedTesting.expiredHeading'));
        check.ok(await page.isVisible(H1), 'no visible top heading');
        await brandLook(page, check, `${prefix}/closed-testing/link-expired light`);
        check.deepEqual(await page.cspRefusals(), []);
        // Each page in dark mode too (shyden-labs/ShyTalk#410, #586), once the light pages' refusals are read.
        await brandLookInDark(page, check, `${prefix}/closed-testing/confirm?t=no-such-link`);
        await brandLookInDark(page, check, `${prefix}/closed-testing/link-expired`);
      },
    ),
    // The sign-in page starts with the address and a mailed code; the second step shows only after it (shyden-labs/ShyTalk#677 AC5).
    counted(
      `${lang}: the sign-in page asks for the address and a mailed code first in ${lang}, with no second step shown, passes axe, with no CSP refusal`,
      async (page, check) => {
        await page.goto(`${prefix}/sign-in/`);
        check.ok(await visibleWithin(page, '#signin-email'), 'no visible address field');
        check.equal(await page.text('#signin-send'), t(locale, 'account.sendCode'));
        check.equal(await page.isVisible(SECOND_STEP), false, 'the second step shows before the first');
        check.equal(await page.isVisible('#signin-code'), false, 'the authenticator field shows before the first step');
        check.equal(await page.isVisible('#passkey-sign-in'), false, 'the passkey button shows before the first step');
        // Google's and Apple's buttons beside the email code, drawn by the vendors' own scripts (shyden-labs/ShyTalk#712).
        await providerButtonsDrawn(page, check, locale, `${prefix}/sign-in light`);
        await brandLook(page, check, `${prefix}/sign-in light`);
        check.deepEqual(await page.cspRefusals(), []);
        // The page's look in dark, the buttons drawn there too (as brandLookInDark, with the provider check between).
        await page.appearance('dark');
        try {
          await page.goto(`${prefix}/sign-in/`);
          await providerButtonsDrawn(page, check, locale, `${prefix}/sign-in dark`);
          await brandLook(page, check, `${prefix}/sign-in/ dark`);
        } finally {
          await page.appearance('light');
        }
      },
    ),
    // A real tap on Apple's button opens Apple's own window naming this environment's id, and closing it leaves the page
    // quiet and the email code usable (shyden-labs/ShyTalk#712 AC1, AC2); Google's window is checked on DEV after each
    // deploy, as the end-to-end suite's GOOGLE_CONTAINER says.
    counted(
      `${lang}: on the sign-in page in ${lang}, pressing Sign in with Apple opens Apple's window naming this site's id and return address, and closing it leaves no error and the email form usable, with no CSP refusal`,
      async (page, check) => {
        const ids = siteProviderIds();
        await page.goto(`${prefix}/sign-in/`);
        const apple = new URL(await page.openedWindow(APPLE_BUTTON, 'appleid.apple.com'));
        check.equal(apple.searchParams.get('client_id'), ids.apple, 'Apple: client_id');
        check.equal(apple.searchParams.get('redirect_uri'), `${new URL(await page.url()).origin}/sign-in/`, 'Apple: redirect_uri');
        check.equal(await page.isVisible('#signin-answer'), false, 'an answer shows after a vendor window closed');
        await page.type('#signin-email', freshAddress(locale));
        await page.tap('#signin-send');
        check.ok(await visibleWithin(page, '#signin-email-code'), 'no visible code field after sending');
        check.deepEqual(await page.cspRefusals(), []);
      },
    ),
    // Joining says what an account keeps and asks for the terms first (shyden-labs/ShyTalk#142 AC1, AC4, AC5). A phone
    // cannot watch the page's requests, so where its Playwright twin checks that no code was asked for, this checks
    // that the code step never showed.
    counted(
      `${lang}: the sign-up page says what an account keeps and asks for the terms in ${lang} by one unticked box, linking the legal pages in its language, sending nothing until ticked, passes axe, with no CSP refusal`,
      async (page, check) => {
        await page.goto(`${prefix}/sign-up/`);
        check.ok(await visibleWithin(page, '#email-address'), 'no visible address field');
        check.equal(await page.text('[data-testid="sign-up-notice"]'), t(locale, 'account.signUpNotice'));
        check.equal(await page.count('#email-flow input[type="checkbox"]'), 1);
        check.equal(await page.count('#terms-accept:checked'), 0);
        check.equal(await page.attribute('#terms-link', 'href'), legalPath(locale, 'terms'));
        check.equal(await page.attribute('#privacy-link', 'href'), legalPath(locale, 'privacy'));
        await page.type('#email-address', freshAddress(locale));
        await page.tap('#email-submit');
        check.equal(await page.count('#terms-accept:invalid'), 1);
        check.equal(await page.isVisible('#email-answer'), false, 'an answer shows while the box is unticked');
        await page.tap('#terms-accept');
        check.equal(await page.count('#terms-accept:checked'), 1);
        await brandLook(page, check, `${prefix}/sign-up light`);
        await brandLookInDark(page, check, `${prefix}/sign-up/`);
        check.equal(await page.isVisible('#code-form'), false, 'the code step showed while the box was unticked');
        check.deepEqual(await page.cspRefusals(), []);
      },
    ),
    counted(
      `${lang}: the support page shows its heading and lines, and embeds ShyDesk's contact piece in ${lang}, passes axe, with no CSP refusal`,
      async (page, check) => {
        check.equal(await page.goto(localePath(locale, SUPPORT_PATH)), 200);
        check.equal(await page.attribute('html', 'lang'), lang);
        check.equal(await page.text(H1), t(locale, 'support.title'));
        // The one line above the form: none says the form is in English (shyden-labs/ShyTalk#668).
        check.equal(await page.count('[data-line]'), 1);
        check.ok(await page.isVisible('[data-line="intro"]'), 'intro is not visible');
        check.equal(await page.text('[data-line="intro"]'), t(locale, 'support.intro'));
        for (const [name, wanted] of [
          ['product', 'shytalk'],
          ['view', 'contact'],
          ['lang', locale],
        ] as const) {
          check.equal(await page.attribute('shydesk-support', name), wanted);
        }
        check.equal(await page.attribute('script[src$="/embed.js"]', 'src'), `${builtShydeskOrigin()}/embed.js`);
        await brandLook(page, check, `${localePath(locale, SUPPORT_PATH)} light`);
        check.deepEqual(await page.cspRefusals(), []);
        // Then in dark mode (shyden-labs/ShyTalk#410, #586), once the light page's refusals are read.
        await brandLookInDark(page, check, localePath(locale, SUPPORT_PATH));
      },
    ),
    counted(
      `${lang}: every page carries its link preview and its language menu in ${lang}, each preview picture is 1200 by 630 and not one flat colour, no page offers an email address, and none outside closed testing links to it while its switch is off`,
      async (page, check) => {
        const origin = builtSiteOrigin();
        await page.goto(`${prefix}/`);
        const checks: (() => Promise<void>)[] = [];
        for (const file of sitePages(PAGE_FILES, locale)) {
          const path = pageUrl('', pagePath(file));
          const facts = await page.previewFacts(path);
          checks.push(
            () => {
              check.ok(facts.title !== '', `${path}: no title`);
              return Promise.resolve();
            },
            () => {
              check.deepEqual(
                facts,
                wantedPreview(origin, locale, lang, path, facts.title, facts.closedTestingLinks),
                `${path}: the link preview`,
              );
              return Promise.resolve();
            },
          );
        }
        await softly(checks);
      },
    ),
    // One look on every page (shyden-labs/ShyTalk#410): the iPhone's own appearance setting, as a visitor sets it. One
    // test per page, as on CI (every page in one test outgrew CI's 30 s test timeout).
    // A page its own journey opens has its look checked there instead (shyden-labs/ShyTalk#586).
    ...sitePages(PAGE_FILES, locale)
      .filter((built) => !lookedInItsJourney(pageUrl('', pagePath(built)), locale))
      .map((file) => {
        const path = pageUrl('', pagePath(file));
        return counted(`${lang}: the navy brand look in light and dark mode on ${path}, passing axe in each`, async (page, check) => {
          const checks: (() => Promise<void>)[] = [];
          for (const style of ['light', 'dark'] as const) {
            await page.appearance(style);
            await page.goto(path);
            // The account page sends a signed-out visitor on to sign in once its session check answers: judged where it lands.
            if (path.endsWith('/account/')) {
              await page.waitForText(H1, t(locale, 'account.signInTitle'));
              // The sign-in heading is in the document before its stylesheet applies (shyden-labs/ShyTalk#574).
              await page.waitForLoad();
            }
            const look = await page.siteLook();
            // Each form field's edge at 3:1 beside axe's text contrast (WCAG 2.2 1.4.11; shyden-labs/ShyTalk#557).
            const violations = [
              ...(await page.axeViolations()),
              ...fieldFindings(await page.fieldColours(), await page.count(FIELD_SELECTOR)),
            ];
            checks.push(
              () => {
                check.deepEqual(look, BRAND_LOOK, `${path} ${style}: the brand look`);
                return Promise.resolve();
              },
              () => {
                check.deepEqual(violations, [], `${path} ${style}: axe, and each field's edge at 3:1`);
                return Promise.resolve();
              },
            );
          }
          // The iPhone is left as a visitor first finds it.
          await page.appearance('light');
          await softly(checks);
        });
      }),
    counted(
      `${lang}: the roadmap page shows the board at once in ${lang}, its heading, a button named with its state for each milestone, the bar and when it was last read; a press opens that milestone's panel and Close shuts it; it passes axe and fits a phone's width, with no CSP refusal`,
      async (page, check) => {
        // The phone's own width is its phone width.
        let facts: RoadmapFacts | undefined;
        const failures = await failuresOf([
          async () => {
            check.equal(await page.goto(`${prefix}/roadmap`), 200);
          },
          async () => {
            check.equal(await page.attribute('html', 'lang'), lang);
          },
          async () => {
            check.ok(await page.isVisible(H1), 'no visible top heading');
          },
          async () => {
            check.equal(await page.text(H1), t(locale, 'roadmap.heading'));
          },
          // Its look as it first opens (shyden-labs/ShyTalk#410, #586); in dark at the end.
          async () => {
            await brandLook(page, check, `${prefix}/roadmap light`);
          },
          async () => {
            check.equal(await page.count(SPOT), MILESTONES);
          },
          async () => {
            facts = await page.roadmapFacts();
            const endings = stateEndings(locale);
            check.deepEqual(
              facts.labels.filter((label) => !endings.some((ending) => label.endsWith(ending))),
              [],
            );
          },
          async () => {
            check.match(await page.text('.bar-words'), linePattern(locale, 'roadmap.bar'));
          },
          // The estimated launch, said to be an estimate (shyden-labs/ShyTalk#409).
          async () => {
            check.match(await page.text('#roadmap-launch'), linePattern(locale, 'roadmap.launch'));
          },
          // The bar reads as progress (shyden-labs/ShyTalk#408): valued at its words' percent, written inside it.
          async () => {
            const percent = /\d+/.exec(await page.text('.bar-words'))?.[0] ?? 'none';
            check.equal(await page.attribute('[role="progressbar"]', 'aria-valuenow'), percent);
          },
          async () => {
            const percent = /\d+/.exec(await page.text('.bar-words'))?.[0] ?? 'none';
            check.equal(await page.text('[role="progressbar"] .bar-percent'), `${percent}%`);
          },
          async () => {
            check.equal(await page.text('#roadmap-updated'), updatedLine(facts?.readAt ?? '', pageWords(locale), locale, facts?.zone));
          },
          async () => {
            await page.tap(SPOT);
            check.equal(await page.attribute(SPOT, 'aria-expanded'), 'true');
          },
          async () => {
            check.ok(await page.isVisible(PANEL), 'the panel did not open');
          },
          async () => {
            check.equal(await page.text(`${PANEL} h2`), facts?.labels[0]?.split(', ')[0] ?? '(no label)');
          },
          async () => {
            check.equal(await page.text(`${PANEL} h3`), t(locale, 'roadmap.brings'));
          },
          async () => {
            check.deepEqual(await page.axeViolations(), []);
          },
          async () => {
            await page.tap(`${PANEL} button.close`);
            check.ok(!(await page.isVisible(PANEL)), 'the panel did not shut');
          },
          async () => {
            check.equal(await page.attribute(SPOT, 'aria-expanded'), 'false');
          },
          // In each colour mode (global rule 2026-11-25; shyden-labs/ShyTalk#362, #364): nothing lies over a bubble
          // or a label, no bubble lets what is under it show through, and every hello and label reads at 4.5:1.
          ...(['light', 'dark'] as const).flatMap((scheme) => {
            let drawing: RoadmapDrawing | undefined;
            return [
              async () => {
                await page.appearance(scheme);
                drawing = await page.roadmapDrawing();
                check.equal(drawing.scheme, scheme);
              },
              () => {
                check.deepEqual(drawing?.covered, [], `${scheme}: covered`);
                return Promise.resolve();
              },
              () => {
                check.deepEqual(drawing?.seeThrough, [], `${scheme}: see-through bubbles`);
                return Promise.resolve();
              },
              () => {
                check.deepEqual(drawing?.lowContrast, [], `${scheme}: under 4.5:1`);
                return Promise.resolve();
              },
              // The bar's percent too, in sight and the words' own (shyden-labs/ShyTalk#408 AC3).
              async () => {
                check.ok(await page.isVisible('[role="progressbar"] .bar-percent'), `${scheme}: the bar's percent is out of sight`);
              },
              async () => {
                const percent = /\d+/.exec(await page.text('.bar-words'))?.[0] ?? 'none';
                check.equal(await page.text('[role="progressbar"] .bar-percent'), `${percent}%`, `${scheme}: the bar's percent`);
              },
            ];
          }),
          async () => {
            check.ok((await page.roadmapFacts()).fits, "the page does not fit the phone's width");
          },
          async () => {
            check.deepEqual(await page.cspRefusals(), []);
          },
          async () => {
            await brandLookInDark(page, check, `${prefix}/roadmap`);
          },
        ]);
        check.deepEqual(failures, []);
      },
    ),
  ];
}

/** The roadmap page's first milestone button, and the one panel each opens (shyden-labs/ShyTalk#321). */
const SPOT = '.map button.spot';
const PANEL = '#roadmap-panel';

/** Asks `look` every quarter second for up to 10 s, as Playwright's assertions wait; answers what it last saw. */
async function within<T>(look: () => Promise<T>, done: (seen: T) => boolean, ends = Date.now() + 10_000): Promise<T> {
  const seen = await look();
  if (done(seen) || Date.now() >= ends) return seen;
  await new Promise((resolve) => setTimeout(resolve, 250));
  return within(look, done, ends);
}

/**
 * The roadmap's live board, once (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#321 AC3): a signed delivery for the
 * board asks DEV's roadmap for a fresh read, as GitHub's webhook does, and the open page takes it with no reload. The
 * phone run gives DEV's webhook secret as E2E_ROADMAP_WEBHOOK_SECRET.
 */
const LIVE_ROADMAP: IphoneCase = counted('the roadmap page takes a fresh board read on its own, with no reload', async (page, check) => {
  await page.goto('/roadmap');
  check.equal(
    await within(
      async () => (await page.roadmapFacts()).socket,
      (socket) => socket === 'open',
    ),
    'open',
  );
  const before = (await page.roadmapFacts()).version;
  await page.markPage();
  const { body, headers } = boardDelivery(e2eWebhookSecret());
  const answer = await fetch(new URL('/hooks/github', process.env.PHONE_BASE_URL), { method: 'POST', body, headers });
  check.equal(answer.status, 202);
  check.deepEqual(await answer.json(), { state: 'reading' });
  const version = await within(
    async () => (await page.roadmapFacts()).version,
    (seen) => seen > before,
  );
  check.ok(version > before, 'no fresh read reached the page within 10 s');
  check.ok((await page.roadmapFacts()).marked, 'the page was reloaded');
  check.equal(await page.count(SPOT), MILESTONES);
});

/**
 * The one ticket page ShyDesk's emailed link opens (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#37 AC1): it lands on
 * the ticket page of the language it shows, the emailed token still in the fragment, with the piece's ticket view.
 */
const TICKET_PAGE: IphoneCase = counted(
  'the ticket page opens the ticket view in the browser’s language, keeping the emailed token, which its language menu keeps, English staying English, passes axe, with no CSP refusal',
  async (page, check) => {
    check.equal(await page.goto(`${TICKET_PATH}#t=${E2E_TICKET_TOKEN}`), 200);
    check.equal(await page.count('shydesk-support[view="ticket"]'), 1);
    const shown = await page.attribute('html', 'lang');
    const locale = LOCALES.find((each) => langTag(each) === shown) ?? 'en';
    const address = new URL(await page.url());
    check.equal(`${address.pathname}${address.hash}`, `${localePath(locale, TICKET_PATH)}#t=${E2E_TICKET_TOKEN}`);
    check.equal(await page.text(H1), t(locale, 'support.ticketTitle'));
    // No line above the thread: none says the form is in English (shyden-labs/ShyTalk#668).
    check.equal(await page.count('[data-line]'), 0);
    check.equal(await page.attribute('shydesk-support', 'product'), 'shytalk');
    check.equal(await page.attribute('shydesk-support', 'lang'), locale);
    await menuKeepsToken(page, check, locale, TICKET_PATH, `#t=${E2E_TICKET_TOKEN}`, 'ticket');
    check.deepEqual(await page.axeViolations(), []);
    check.deepEqual(await page.cspRefusals(), []);
  },
);

/**
 * The one appeal page a punishment notice links to (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#310 AC4): it lands on
 * the appeal page of the language it shows, the notice's token still in the fragment, with the piece's appeal view.
 */
const APPEAL_PAGE: IphoneCase = counted(
  'the appeal page opens the appeal view in the browser’s language, keeping the notice’s token, which its language menu keeps, English staying English, passes axe, with no CSP refusal',
  async (page, check) => {
    check.equal(await page.goto(`${APPEAL_PATH}#appeal=${E2E_APPEAL_TOKEN}`), 200);
    check.equal(await page.count('shydesk-support[view="appeal"]'), 1);
    const shown = await page.attribute('html', 'lang');
    const locale = LOCALES.find((each) => langTag(each) === shown) ?? 'en';
    const address = new URL(await page.url());
    check.equal(`${address.pathname}${address.hash}`, `${localePath(locale, APPEAL_PATH)}#appeal=${E2E_APPEAL_TOKEN}`);
    check.equal(await page.text(H1), t(locale, 'support.appealTitle'));
    // The one line above the form: none says the form is in English (shyden-labs/ShyTalk#668).
    check.equal(await page.count('[data-line]'), 1);
    check.ok(await page.isVisible('[data-line="appealIntro"]'), 'appealIntro is not visible');
    check.equal(await page.text('[data-line="appealIntro"]'), t(locale, 'support.appealIntro'));
    check.equal(await page.attribute('shydesk-support', 'product'), 'shytalk');
    check.equal(await page.attribute('shydesk-support', 'lang'), locale);
    check.equal(await page.attribute('script[src$="/embed.js"]', 'src'), `${builtShydeskOrigin()}/embed.js`);
    await menuKeepsToken(page, check, locale, APPEAL_PATH, `#appeal=${E2E_APPEAL_TOKEN}`, 'appeal');
    check.deepEqual(await page.axeViolations(), []);
    check.deepEqual(await page.cspRefusals(), []);
  },
);

/**
 * The closed-testing journey, in English, once (tests/end-to-end/site.spec.ts's last
 * test, shyden-labs/ShyTalk#150): its mail goes out for real, to the test
 * mailbox's plus-address for this run. The confirmed page's own heading stands
 * for Playwright's wait on its address: no other page shows it.
 */
const JOURNEY: IphoneCase = counted('applying and following the mailed link confirms the address', async (page, check) => {
  const tag = `iphone-air-${String(Date.now())}`;
  await page.goto('/closed-testing');
  await page.type('#apply-email', plusAddress(tag));
  await page.tap('#apply-adult');
  await page.tap('#apply-submit');
  await check.waitForText(page, '#apply-answer', t('en', 'closedTesting.sent'));
  check.ok(await page.isVisible('#apply-answer'), 'no visible answer');

  const { subject, confirmLink } = await waitForMail(tag, { password: envMailboxPassword() });
  check.equal(subject, t('en', 'closedTesting.mailSubject'));

  const { pathname, search } = new URL(confirmLink);
  await page.goto(`${pathname}${search}`);
  await page.tap(CONFIRM_BUTTON);
  await check.waitForText(page, H1, t('en', 'closedTesting.confirmedHeading'));
  check.ok(await page.isVisible(H1), 'no visible top heading');
});

/**
 * Joining, in English, once (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#133,
 * #134): the code goes out for real to this run's plus-address and is read
 * over IMAP; the authenticator's code is computed from the key the page shows,
 * as the member's app would; then the account page, sign-out, and signing back
 * in with the app's next code; the sign-up and recovery pages saying signed in
 * (#213); and a recovery, seen after signing in with a saved recovery code.
 */
/**
 * The first step on the sign-in page (as tests/end-to-end/site.spec.ts's `firstStepByCode`, shyden-labs/ShyTalk#677):
 * the address typed, a new sign-in code mailed and typed. The mailbox answers only its newest mail, which may be a
 * notice with no code (a recovery's), so it waits for a code mail whose code differs from `lastCode`; answers the code.
 */
async function firstStepByCode(page: SafariPage, check: Check, tag: string, address: string, lastCode: string): Promise<string> {
  await page.type('#signin-email', address);
  await page.tap('#signin-send');
  await check.waitForText(page, '#signin-answer', t('en', 'account.sent'));
  const code = await check.poll(() =>
    waitFor(
      'the sign-in code mail',
      async () => {
        const newest = await waitForAnyMail(tag, { password: envMailboxPassword() });
        if (newest.subject !== t('en', 'email.codeSubject')) return null;
        const mailed = codeIn(newest);
        return mailed === lastCode ? null : mailed;
      },
      MAIL_CEILING_MS,
    ),
  );
  await page.type('#signin-email-code', code);
  await page.tap('#signin-code-submit');
  return code;
}

interface Joined {
  /** The authenticator's secret, as the member's app holds it. */
  secret: Uint8Array;
  /** The sign-up's mailed code: the newest mail until the next send. */
  code: string;
  savedCode: string;
  appCode: string;
  blockedCode: string;
}

/**
 * Joining, in English (as tests/end-to-end/site.spec.ts's `joinWithAuthenticator`, shyden-labs/ShyTalk#133, #134):
 * the code read from the mail the site sent, an authenticator set up from the key the page shows, the ten recovery
 * codes shown once, then the account page.
 */
async function joinOnIphone(page: SafariPage, check: Check, tag: string, address: string): Promise<Joined> {
  await page.goto('/sign-up');
  // The form shows once the page has asked whether it is signed in (#213): 0 typed on both phones before this wait.
  check.ok(await visibleWithin(page, '#email-address'), 'no visible sign-up form');
  await page.type('#email-address', address);
  // The terms first, by a tap on the unticked box (shyden-labs/ShyTalk#142 AC1).
  await page.tap('#terms-accept');
  await page.tap('#email-submit');
  await check.waitForText(page, '#email-answer', t('en', 'account.sent'));
  check.ok(await page.isVisible('#email-answer'), 'no visible answer');
  const codeMail = await waitForAnyMail(tag, { password: envMailboxPassword() });
  check.equal(codeMail.subject, t('en', 'email.codeSubject'));
  await page.type('#email-code', codeIn(codeMail));
  await page.tap('#code-submit');
  await check.waitForText(page, '#email-answer', t('en', 'account.signUpConfirmed'));
  check.equal(await page.isVisible('#email-address'), false, 'the address form stays after the code was accepted');

  await page.tap('#setup-authenticator');
  // As Playwright's toBeVisible() waits: the key shows once the page's setup fetch answers (1.1 s on the iPhone Air,
  // 2026-11-14, shyden-labs/ShyTalk#190).
  check.ok(await visibleWithin(page, '[data-testid="totp-secret"]'), 'no visible authenticator key');
  const secret = base32(await page.text('[data-testid="totp-secret"]'));
  await page.type('#totp-code', await totpAt(secret, 0));
  await page.tap('#totp-confirm');
  // The codes show once the confirm answers; their hidden heading already holds its text, so the wait is on the
  // codes themselves, as Playwright's count on a locator waits (shyden-labs/ShyTalk#190). Not a check, so not counted.
  const codes = await countWithin(page, CODES);
  check.equal(codes, 10, `ten recovery codes, not ${String(codes)}`);
  const savedCode = await page.text(CODES);
  const shownCodes = (await page.rows(CODES, [])).map((row) => String(row.at(-1)));
  check.match(savedCode, /^[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
  await page.tap('#codes-saved');

  await check.waitForText(page, H1, t('en', 'account.accountTitle'));
  // The account page fills in its methods after its heading shows: read '' on the iPhone Air (#190 run 8).
  await check.waitForText(page, '[data-testid="method-authenticator"]', t('en', 'account.authenticatorOn'));
  // The device list fills in after the methods: read 0 straight after On (#190 run 11); toHaveCount waits too.
  const devices = await countWithin(page, DEVICES);
  check.equal(devices, 1, `one signed-in device, not ${String(devices)}`);
  return { secret, code: codeIn(codeMail), savedCode, appCode: String(shownCodes[1]), blockedCode: String(shownCodes[2]) };
}

// Each journey below joins with its own address, as on CI: a sign-in mails a code too (#677), and one address may be
// mailed 3 times in 15 minutes, so no journey mails one address more than that.
const SIGN_UP_JOURNEY: IphoneCase = counted(
  'joining with the mailed code and an authenticator app, then signing back in with it',
  async (page, check) => {
    const tag = `iphone-air-${String(Date.now())}`;
    const address = plusAddress(tag);
    const joined = await joinOnIphone(page, check, tag, address);
    await page.tap('#sign-out');
    await page.waitForText(H1, t('en', 'account.signInTitle'));
    await firstStepByCode(page, check, tag, address, joined.code);
    // The member holds an authenticator and recovery codes, no passkey: only those are asked for (#677 AC2).
    check.ok(await visibleWithin(page, SECOND_STEP), 'no visible second step');
    check.equal(await page.isVisible('#passkey-sign-in'), false, 'a passkey is offered to a member holding none');
    check.ok(await page.isVisible('#use-recovery-code'), 'no recovery-code choice');
    await page.type('#signin-code', await totpAt(joined.secret, 1));
    await page.tap('#signin-submit');
    await check.waitForText(page, H1, t('en', 'account.accountTitle'));
    check.equal(await page.isVisible(NOTICE), false, 'a recovery notice before any recovery started');
  },
);

const RECOVERY_JOURNEY: IphoneCase = counted(
  'a recovery started for an address shows once the member signs in with a saved recovery code, and is cancelled there',
  async (page, check) => {
    const tag = `iphone-air-${String(Date.now())}`;
    const address = plusAddress(tag);
    const joined = await joinOnIphone(page, check, tag, address);
    // Signed in, the sign-up and recovery pages say so and offer Sign out before anything else
    // (as tests/end-to-end/site.spec.ts does; shyden-labs/ShyTalk#213).
    // The line is in the page from the start, hidden: it shows once the page has asked whether it is signed in
    // (run 4, 2026-11-16: its text was there while it was still hidden on the recovery page).
    await page.goto('/sign-up');
    await check.waitForText(page, SIGNED_IN, t('en', 'account.signedInFirst'));
    check.ok(await visibleWithin(page, SIGNED_IN), 'no visible signed-in line on the sign-up page');
    check.equal(await page.isVisible('#email-address'), false, 'the sign-up form shows while signed in');
    await page.goto('/recover');
    await check.waitForText(page, SIGNED_IN, t('en', 'account.signedInFirst'));
    check.ok(await visibleWithin(page, SIGNED_IN), 'no visible signed-in line on the recovery page');
    check.equal(await page.isVisible('#email-address'), false, 'the recovery form shows while signed in');
    await page.tap('#signed-in-sign-out');
    check.ok(await visibleWithin(page, '#email-address'), 'no visible recovery form after signing out');
    check.equal(await page.isVisible(SIGNED_IN), false, 'the signed-in line stays after signing out');

    // A recovery started for this address shows on a signed-in device, which cancels it there
    // (as tests/end-to-end/site.spec.ts does; shyden-labs/ShyTalk#133 AC3, #180).
    await page.type('#email-address', address);
    await page.tap('#email-submit');
    await check.waitForText(page, '#email-answer', t('en', 'account.sent'));
    // The mailbox answers only its newest mail: wait for the recovery code to replace the sign-in one.
    // Real mail took 48 s (2026-11-13): wait as long as the mail reader does (shyden-labs/ShyTalk#185).
    const recoveryCode = await check.poll(() =>
      waitFor(
        'the recovery code mail',
        async () => {
          const code = codeIn(await waitForAnyMail(tag, { password: envMailboxPassword() }));
          return code === joined.code ? null : code;
        },
        MAIL_CEILING_MS,
      ),
    );
    await page.type('#email-code', recoveryCode);
    await page.tap('#code-submit');
    const started = matching(t('en', 'account.recoveryStarted'), '{completesAt}');
    await check.poll(() =>
      waitFor('the recovery-started answer', async () => (started.test(await page.text('#email-answer')) ? true : null)),
    );

    // Signing back in with a recovery code: the authenticator's next steps may not have come round yet.
    await page.goto('/sign-in');
    await firstStepByCode(page, check, tag, address, recoveryCode);
    await page.tap('#use-recovery-code');
    await page.type('#signin-recovery-code', joined.savedCode);
    await page.tap('#signin-recovery-submit');
    // A recovery code's sign-in says how many are left before going on: ten were made, one is now used.
    await check.waitForText(page, '#signin-answer', t('en', 'account.codesLeftAfterSignIn').replace('{count}', '9'));
    await page.tap('#signin-continue a');
    await check.waitForText(page, H1, t('en', 'account.accountTitle'));
    await check.poll(() => waitFor('the recovery notice', async () => ((await page.isVisible(NOTICE)) ? true : null)));
    check.match(await page.text('#recovery-pending-text'), matching(t('en', 'account.recoveryPending'), '{startedAt}'));
    await page.tap('#recovery-cancel');
    await check.poll(() => waitFor('the recovery notice to hide', async () => ((await page.isVisible(NOTICE)) ? null : true)));
  },
);

const SUSPENSION_JOURNEY: IphoneCase = counted(
  'a ShyDesk suspension blocks the member, whose sign-in then says so and links the appeal page',
  async (page, check) => {
    const tag = `iphone-air-${String(Date.now())}`;
    const address = plusAddress(tag);
    const joined = await joinOnIphone(page, check, tag, address);
    // A ShyDesk suspension blocks the member (tests/end-to-end/site.spec.ts, #343 AC2): the app's sign-in names the member,
    // ShyDesk's signed delivery suspends them, and the sign-in page then says so and links the appeal page.
    const base = process.env.PHONE_BASE_URL;
    const door = doorPass();
    // The app's first step is an email code too, then the second step with its challenge (#677).
    const asApp = (path: string, body: unknown) =>
      fetch(new URL(path, base), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...door, ...appHeaders('android', '1.0.0') },
        body: JSON.stringify(body),
      });
    check.equal((await asApp('/api/app/email/start', { email: address, purpose: 'sign-in' })).status, 202);
    const appSignInCode = await check.poll(() =>
      waitFor(
        "the app's sign-in code mail",
        async () => {
          const mailed = codeIn(await waitForAnyMail(tag, { password: envMailboxPassword() }));
          return mailed === joined.code ? null : mailed;
        },
        MAIL_CEILING_MS,
      ),
    );
    const firstStep = await asApp('/api/app/email/verify', { email: address, purpose: 'sign-in', code: appSignInCode });
    check.equal(firstStep.status, 200);
    const { secondStep } = (await firstStep.json()) as { secondStep: { challenge: string } };
    const viaApp = await asApp('/api/app/sign-in/recovery-code', { challenge: secondStep.challenge, code: joined.appCode });
    check.equal(viaApp.status, 200);
    const { userId } = (await viaApp.json()) as { userId: string };
    const suspension = suspensionDelivery(e2eShydeskSecret(), userId, Math.floor(Date.now() / 1000));
    const delivered = await fetch(new URL('/api/shydesk/callback', base), {
      method: 'POST',
      ...suspension,
      headers: { ...suspension.headers, ...door },
    });
    check.equal(delivered.status, 200);
    await page.goto('/sign-in');
    await firstStepByCode(page, check, tag, address, appSignInCode);
    await page.tap('#use-recovery-code');
    await page.type('#signin-recovery-code', joined.blockedCode);
    await page.tap('#signin-recovery-submit');
    await check.waitForText(page, '#signin-answer', t('en', 'account.memberBlocked'));
    // In each colour mode (global rule 2026-11-25): the blocked line and its appeal link pass axe, contrast included.
    for (const scheme of ['light', 'dark'] as const) {
      await page.appearance(scheme);
      check.deepEqual(await page.axeViolations(), [], `axe, blocked, ${scheme}`);
    }
    await page.tap('#signin-appeal a');
    await check.waitForText(page, H1, t('en', 'support.appealTitle'));
  },
);

/**
 * The header DEV's door lets a machine in with: the run's machine pass, given as E2E_DEV_PASS (shyden-labs/ShyTalk#314);
 * failing by name when DEV has none. TEST and production have no DEV door, so they get no header.
 */
function doorPass(): Record<string, string> {
  if (process.env.SITE_ENVIRONMENT !== 'dev') return {};
  const given = process.env.E2E_DEV_PASS ?? '';
  if (given === '') throw new Error("E2E_DEV_PASS is unset: the app sign-in cannot pass DEV's door");
  return { 'x-dev-pass': given };
}

const NOTICE = '#recovery-pending';
const SIGNED_IN = '[data-testid="signed-in"]';
const SECOND_STEP = '[data-testid="second-step"]';

/**
 * A new address for each send: the site mails one address at most 3 codes in 15 minutes (`LIMIT_15_MIN` in
 * workers/web/src/app/email-code.ts), as the end-to-end suite's freshAddress.
 */
function freshAddress(locale: Locale): string {
  return `nobody-${locale.toLowerCase()}-${String(Date.now())}@example.test`;
}

/** The sign-in page's provider section (shyden-labs/ShyTalk#712), as tests/end-to-end/site.spec.ts names it. */
const PROVIDER_SECTION = '[data-testid="provider-sign-in"]';
/** Our container for Google's button, shown once Google's script has loaded (Google's drawn button is checked on DEV after each deploy, shyden-labs/ShyTalk#712). */
const GOOGLE_CONTAINER = '#google-sign-in';

/** The provider section as the page draws it, as the end-to-end suite's providerButtonsDrawn: five checks. */
async function providerButtonsDrawn(page: SafariPage, check: Check, locale: Locale, label: string): Promise<void> {
  check.ok(await page.isVisible(PROVIDER_SECTION), `${label}: the provider section`);
  check.ok((await page.text(PROVIDER_SECTION)).includes(t(locale, 'account.orWithProvider')), `${label}: its line`);
  check.equal(await page.attribute(GOOGLE_CONTAINER, 'hidden'), null, `${label}: Google's script loaded, its container shown`);
  check.ok(await page.isVisible(APPLE_BUTTON), `${label}: Apple's button`);
  check.deepEqual(
    await page.appleButtonLook(),
    appleButtonLook(t(locale, 'account.signInWithApple')),
    `${label}: Apple's button by Apple's rules`,
  );
}
/** Playwright's `getByTestId(…).getByRole('listitem')`, as CSS. */
const CODES = '[data-testid="recovery-codes"] li, [data-testid="recovery-codes"] [role="listitem"]';
const DEVICES = '[data-testid="devices"] li, [data-testid="devices"] [role="listitem"]';

/** `line` as a pattern, its one `placeholder` standing for any text. */
function matching(line: string, placeholder: string): RegExp {
  const parts = line.split(placeholder).map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${parts.join('.+')}$`);
}

const WAIT_CEILING_MS = 60_000;
const WAIT_EVERY_MS = 1_000;

/** Looks every second until `look` answers something other than null, failing at a ceiling that names `what`. */
async function waitFor<T>(what: string, look: () => Promise<T | null>, ceilingMs = WAIT_CEILING_MS): Promise<T> {
  const started = Date.now();
  for (;;) {
    const found = await look();
    if (found !== null) return found;
    if (Date.now() - started >= ceilingMs) throw new Error(`waited ${String(ceilingMs / 1000)} s for ${what}`);
    await new Promise<void>((done) => setTimeout(done, WAIT_EVERY_MS));
  }
}

const SHOWN_CEILING_MS = 15_000;
const SHOWN_EVERY_MS = 250;

/** Whether `selector` is shown within the ceiling, looked at every quarter second. */
async function visibleWithin(page: SafariPage, selector: string): Promise<boolean> {
  const started = Date.now();
  for (;;) {
    if (await page.isVisible(selector)) return true;
    if (Date.now() - started >= SHOWN_CEILING_MS) return false;
    await new Promise<void>((done) => setTimeout(done, SHOWN_EVERY_MS));
  }
}

/** The page's path and query once they read `href`, looked at every quarter second up to the ceiling; else the last read. */
async function pathWithin(page: SafariPage, href: string): Promise<string> {
  const started = Date.now();
  for (;;) {
    const url = new URL(await page.url());
    const path = `${url.pathname}${url.search}`;
    if (path === href || Date.now() - started >= SHOWN_CEILING_MS) return path;
    await new Promise<void>((done) => setTimeout(done, SHOWN_EVERY_MS));
  }
}

/** The address's path and fragment once it is `want`, looked at every quarter second up to the ceiling; the last seen otherwise. */
async function addressWithin(page: SafariPage, want: string): Promise<string> {
  const started = Date.now();
  for (;;) {
    const url = new URL(await page.url());
    const address = `${url.pathname}${url.hash}`;
    if (address === want || Date.now() - started >= SHOWN_CEILING_MS) return address;
    await new Promise<void>((done) => setTimeout(done, SHOWN_EVERY_MS));
  }
}

/** How many elements match `selector` once any do, looked at every quarter second up to the ceiling; 0 if none. */
async function countWithin(page: SafariPage, selector: string): Promise<number> {
  const started = Date.now();
  for (;;) {
    const found = await page.count(selector);
    if (found > 0 || Date.now() - started >= SHOWN_CEILING_MS) return found;
    await new Promise<void>((done) => setTimeout(done, SHOWN_EVERY_MS));
  }
}

/**
 * The recovery pages, in English, once (tests/end-to-end/site.spec.ts,
 * shyden-labs/ShyTalk#133): the code step appears after a start, and the
 * cancel page answers only once its button is tapped.
 */
/**
 * Joining without a second step (as tests/end-to-end/site.spec.ts does; shyden-labs/ShyTalk#677 AC7, Shyden 2026-12-26:
 * offered at sign-up, never required): the mailed code, then "Skip for now"; the account page; sign-out; and signing
 * back in with a mailed code alone, straight to the account page.
 */
const SKIP_JOURNEY: IphoneCase = counted(
  'joining with the mailed code and skipping the second step, then signing back in with a code alone',
  async (page, check) => {
    const tag = `iphone-air-skip-${String(Date.now())}`;
    const address = plusAddress(tag);
    await page.goto('/sign-up');
    check.ok(await visibleWithin(page, '#email-address'), 'no visible sign-up form');
    await page.type('#email-address', address);
    // The terms first, by a tap on the unticked box (shyden-labs/ShyTalk#142 AC1).
    await page.tap('#terms-accept');
    await page.tap('#email-submit');
    await check.waitForText(page, '#email-answer', t('en', 'account.sent'));
    const codeMail = await waitForAnyMail(tag, { password: envMailboxPassword() });
    await page.type('#email-code', codeIn(codeMail));
    await page.tap('#code-submit');
    await check.waitForText(page, '#email-answer', t('en', 'account.signUpConfirmed'));
    // In each colour mode (global rule 2026-11-25): the second step's offer and its Skip button pass axe, contrast included.
    for (const scheme of ['light', 'dark'] as const) {
      await page.appearance(scheme);
      check.deepEqual(await page.axeViolations(), [], `axe, second step offered, ${scheme}`);
    }
    await page.tap('#skip-second-step');

    await check.waitForText(page, H1, t('en', 'account.accountTitle'));
    await check.waitForText(page, '[data-testid="method-authenticator"]', t('en', 'account.authenticatorOff'));
    await page.tap('#sign-out');
    await page.waitForText(H1, t('en', 'account.signInTitle'));
    await firstStepByCode(page, check, tag, address, codeIn(codeMail));
    await check.waitForText(page, H1, t('en', 'account.accountTitle'));
  },
);

const RECOVERY_PAGES: IphoneCase = counted(
  'asking to recover shows the code step, and a cancel link answers on its press',
  async (page, check) => {
    await page.goto('/recover');
    // The form shows once the page has asked whether it is signed in (#213).
    check.ok(await visibleWithin(page, '#email-address'), 'no visible recovery form');
    // A recovery accepts nothing new: no terms box (shyden-labs/ShyTalk#142).
    check.equal(await page.count('#email-flow input[type="checkbox"]'), 0);
    await page.type('#email-address', plusAddress(`iphone-air-recover-${String(Date.now())}`));
    await page.tap('#email-submit');
    await check.waitForText(page, '#email-answer', t('en', 'account.sent'));
    check.equal(await page.isVisible('#email-code'), true, 'no code field after the start');
    await page.goto('/recover/cancel/#not-a-real-token');
    check.equal(await page.isVisible('#cancel-answer'), false, 'the cancel page answered before its button was tapped');
    await page.tap('#cancel-button');
    await check.waitForText(page, '#cancel-answer', t('en', 'account.cancelled'));
  },
);

/**
 * The private API docs, once (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#100 AC3): a signed-out visitor gets
 * the 404 page for the page and for the spec it reads, with nothing of either in the answer.
 */
const PRIVATE_API_DOCS: IphoneCase = counted(
  'the private API docs answer a signed-out visitor with the 404 page, the spec included',
  async (page, check) => {
    const refusals: string[] = [];
    for (const path of ['/staff/api-docs/', '/staff/api-docs']) {
      check.equal(await page.goto(path), 404, path);
      check.ok(await page.isVisible('nav'), `${path}: no visible navigation`);
      check.equal(await page.count('#swagger-ui'), 0, path);
      refusals.push(...(await page.cspRefusals()));
    }
    const spec = await fetch(new URL('/staff/api-docs/openapi.json', process.env.PHONE_BASE_URL), { headers: doorPass() });
    check.equal(spec.status, 404);
    check.equal(spec.headers.get('cache-control'), 'no-store');
    check.ok(!(await spec.text()).includes('"openapi"'), 'the spec is in the answer');
    check.deepEqual(refusals, []);
  },
);

/** The DEV account of `role` the phone run names (shyden-labs/ShyTalk#692 AC5): its address and its authenticator's key. */
function phoneAccount(role: 'STAFF' | 'MEMBER'): { email: string; key: Uint8Array } {
  const email = process.env[`E2E_${role}_EMAIL`] ?? '';
  if (email === '') throw new Error(`E2E_${role}_EMAIL is unset: the phone run names no ${role.toLowerCase()} account to sign in as`);
  const key = process.env[`E2E_${role}_AUTHENTICATOR_KEY`] ?? '';
  if (key === '')
    throw new Error(`E2E_${role}_AUTHENTICATOR_KEY is unset: the phone run cannot make the ${role.toLowerCase()} account's code`);
  return { email, key: base32(key) };
}

/**
 * Signs in as the phone run's account of `role` by real typing (as tests/end-to-end/site.spec.ts's `signInAs`): the
 * mailed code first, read from the test mailbox by the address's plus tag, then the code its authenticator shows now as
 * the second step (shyden-labs/ShyTalk#677).
 */
async function signInAs(page: SafariPage, check: Check, role: 'STAFF' | 'MEMBER'): Promise<void> {
  const { email, key } = phoneAccount(role);
  const tag = /\+([^@]+)@/.exec(email)?.[1];
  if (tag === undefined)
    throw new Error(`E2E_${role}_EMAIL has no plus tag: the phone run cannot read its sign-in code from the test mailbox`);
  await page.freshStart();
  await page.goto('/sign-in/');
  check.ok(await visibleWithin(page, '#signin-email'), 'no visible sign-in form');
  await firstStepByCode(page, check, tag, email, '');
  check.ok(await visibleWithin(page, SECOND_STEP), 'no visible second step');
  await page.type('#signin-code', await totpAt(key, 0));
  await page.tap('#signin-submit');
  await check.waitForText(page, H1, t('en', 'account.accountTitle'));
}

const FLOOR_ANSWER = '[data-testid="staff-floor-answer"]';

/**
 * The staff pages signed in as staff (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#692 AC2-3, AC5), in light and
 * then dark: the API docs show every documented path and only the page's own address under Servers, each operation
 * opens on its tap, and the page passes axe with each field's edge at 3:1; the floor page shows its form and its look.
 * The iPhone is left in light, as a visitor first finds it, even when a check fails.
 */
const STAFF_PAGES: IphoneCase = counted(
  'signed in as staff, the API docs and the floor page pass axe in light and dark mode, every operation opened',
  async (page, check) => {
    await signInAs(page, check, 'STAFF');
    const refusals: string[] = [];
    try {
      for (const scheme of ['light', 'dark'] as const) {
        await page.appearance(scheme);
        check.equal(await page.goto('/staff/api-docs/'), 200, `${scheme}: the docs page`);
        check.ok((await countWithin(page, '.opblock')) > 0, `${scheme}: no operation shown`);
        const paths = (await page.rows('.opblock-summary-path', ['data-path'])).map(([path]) => path ?? '');
        check.deepEqual(
          [...new Set(paths)].sort((a, b) => a.localeCompare(b)),
          SPEC_PATHS,
          `${scheme}: every documented path`,
        );
        const servers = (await page.rows('.servers select option', ['value'])).map(([value]) => value);
        check.deepEqual(servers, [new URL(await page.url()).origin], `${scheme}: only the page's own address`);
        for (const [id] of await page.rows('.opblock', ['id'])) {
          if (typeof id !== 'string' || id === '') {
            check.ok(false, `${scheme}: an operation without an id, so it cannot be tapped`);
            continue;
          }
          const control = `#${id} .opblock-summary-control`;
          await page.tap(control);
          check.equal(await page.attribute(control, 'aria-expanded'), 'true', `${scheme}: ${control} opened`);
        }
        const fields = fieldFindings(await page.fieldColours(), await page.count(FIELD_SELECTOR));
        check.deepEqual([...(await page.axeViolations()), ...fields], [], `/staff/api-docs/ ${scheme}: axe, and each field's edge at 3:1`);
        refusals.push(...(await page.cspRefusals()));

        await page.goto('/staff/floor');
        check.ok(await visibleWithin(page, '[data-testid="floor-android"]'), `${scheme}: no visible floor form`);
        check.ok(await page.isVisible('[data-testid="floor-ios"]'), `${scheme}: no visible iOS floor form`);
        check.equal(await page.isVisible(FLOOR_ANSWER), false, `${scheme}: the floor page answered before any change`);
        await brandLook(page, check, `/staff/floor ${scheme}`);
        refusals.push(...(await page.cspRefusals()));
      }
    } finally {
      await page.appearance('light');
    }
    check.deepEqual(refusals, []);
  },
);

/**
 * A signed-in member who is not staff (tests/end-to-end/site.spec.ts, shyden-labs/ShyTalk#692 AC4-5) gets the 404 page
 * from the API docs, the spec included, and the not-allowed line on the floor page, its form kept hidden.
 */
const MEMBER_STAFF_PAGES: IphoneCase = counted(
  'a signed-in member who is not staff gets the 404 page from the API docs and the not-allowed message on the floor page',
  async (page, check) => {
    await signInAs(page, check, 'MEMBER');
    check.equal(await page.goto('/staff/api-docs/'), 404, 'the docs page');
    check.ok(await page.isVisible('nav'), 'the docs page: no visible navigation');
    check.equal(await page.count('#swagger-ui'), 0, 'the docs page: Swagger UI');
    check.equal(await page.goto('/staff/api-docs/openapi.json'), 404, 'the spec');
    await page.goto('/staff/floor');
    await check.waitForText(page, FLOOR_ANSWER, t('en', 'staff.floor.notAllowed'));
    check.equal(await page.isVisible('[data-testid="floor-android"]'), false, 'the floor form shown to a member');
  },
);

export const IPHONE_CASES: IphoneCase[] = [
  ...LANGUAGES.flatMap(({ lang, locale, prefix }) => casesFor(lang, locale, prefix)),
  LIVE_ROADMAP,
  TICKET_PAGE,
  APPEAL_PAGE,
  JOURNEY,
  SIGN_UP_JOURNEY,
  RECOVERY_JOURNEY,
  SUSPENSION_JOURNEY,
  SKIP_JOURNEY,
  RECOVERY_PAGES,
  PRIVATE_API_DOCS,
  STAFF_PAGES,
  MEMBER_STAFF_PAGES,
];
