import { appleButtonLook } from '../support/apple-button-look.ts';
import { BRAND_LOOK, lookedInItsJourney } from '../support/site-look.ts';
import { FIELD_SELECTOR, type FieldSample } from '../support/control-contrast.ts';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { IPHONE_CASES, type SafariPage } from '../phones/iphone-cases.ts';
import { countingCheck, type Check } from '../phones/check.ts';
import { SPEC_PATHS } from '../support/api-spec-paths.ts';
import { base32, totpAt } from '../support/totp.ts';
import { LOCALES, langTag, localePath, t, type Locale } from '../../apps/web/src/i18n/t.ts';
import { nextLocale, wantedLive } from '../support/language-menu.ts';
import { APPEAL_PATH, SUPPORT_PATH, TICKET_PATH } from '../../apps/web/src/support.ts';
import { E2E_APPEAL_TOKEN, E2E_TICKET_TOKEN } from '../support/support-page.ts';
import { HELLOS } from '../../apps/web/src/brand.ts';
import { wantedFacts } from '../support/holding-facts.ts';
import { legalLines, legalLocale, legalPath } from '../../apps/web/src/legal/legal.ts';
import { pagePath, pageUrl, sitePages } from '../../apps/web/src/preview.ts';
import { siteProviderIds } from '../../apps/web/src/provider-ids.ts';
import { PAGE_FILES, wantedPreview } from '../support/link-preview.ts';
import { MILESTONES, boardDelivery, type RoadmapFacts } from '../support/roadmap-page.ts';
import { updatedLine } from '../../apps/web/src/roadmap/view.ts';
import { pageWords } from '../../apps/web/src/roadmap/words.ts';

/**
 * Each case of the iPhone copy checks what its Playwright twin checks
 * (shyden-labs/ShyTalk#112): here Safari is a stand-in page that behaves as
 * the site should, and each test breaks one thing a case must catch.
 */

// The real test mailbox is stood in: a unit test reaches no IMAP server.
const mailbox = vi.hoisted(() => ({
  // The real reader's ceiling (tests/phones/test-mailbox.ts), which the recovery mail wait uses (shyden-labs/ShyTalk#185).
  MAIL_CEILING_MS: 120_000,
  plusAddress: vi.fn((tag: string) => `box+${tag}@mail.test`),
  waitForMail: vi.fn<(tag: string, deps: { password: string }) => Promise<{ subject: string; text: string; confirmLink: string }>>(() =>
    Promise.resolve({ subject: 'subject', text: 'body', confirmLink: 'https://dev.example/closed-testing/confirm?t=abc' }),
  ),
  waitForAnyMail: vi.fn<(tag: string, deps: { password: string }) => Promise<{ subject: string; text: string }>>(() =>
    Promise.resolve({ subject: 'subject', text: 'code 000000' }),
  ),
  codeIn: vi.fn((mail: { text: string }) => /\b\d{6}\b/.exec(mail.text)?.[0] ?? ''),
}));
// The password helper stays real, so each test sets the variable it reads.
vi.mock('../phones/test-mailbox.ts', async (original) => ({
  envMailboxPassword: (await original<typeof import('../phones/test-mailbox.ts')>()).envMailboxPassword,
  ...mailbox,
}));

// The authenticator's code is stood in: the real one awaits WebCrypto outside fake time, so a journey's waits on fake
// time could start after the test had moved its clock on (a race seen on CI, shyden-labs/ShyTalk#180).
vi.mock('../support/totp.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../support/totp.ts')>()),
  totpAt: vi.fn(() => Promise.resolve('123456')),
}));

const LOCALE: Record<string, Locale> = { en: 'en', id: 'id', th: 'th', vi: 'vi', 'zh-Hans': 'zh' };
const PREFIX: Record<string, string> = { en: '', id: '/id', th: '/th', vi: '/vi', 'zh-Hans': '/zh' };

/** The holding page's lines, by selector (shyden-labs/ShyTalk#273). */
const HOLDING_TEXT: Record<string, (locale: Locale) => string> = {
  'h1, [role="heading"][aria-level="1"]': () => 'ShyTalk',
  'h1 span': () => 'Talk',
  'p.badge': (locale) => t(locale, 'holding.comingSoon'),
  'p.tagline': (locale) => t(locale, 'site.tagline'),
  'p.roadmap-invite': (locale) => t(locale, 'holding.roadmapInvite'),
};

/** What each selector holds on the site as it should be; `holding` while the holding page is open. */
function selectorText(locale: Locale, selector: string, holding = false): string {
  const line = holding ? HOLDING_TEXT[selector] : undefined;
  if (line !== undefined) return line(locale);
  const statement = /data-line="(\w+)"/.exec(selector)?.[1];
  if (statement !== undefined) return t(locale, `closedTesting.${statement}`);
  if (selector === 'label[for="apply-email"]') return t(locale, 'closedTesting.emailLabel');
  if (selector === 'label[for="apply-adult"]') return t(locale, 'closedTesting.adultLabel');
  if (selector === '#apply-submit') return t(locale, 'closedTesting.submit');
  if (selector === '#confirm-button') return t(locale, 'closedTesting.confirmButton');
  if (selector === '#signin-send') return t(locale, 'account.sendCode');
  // The sign-in page's answer once a code is sent (shyden-labs/ShyTalk#677).
  if (selector === '#signin-answer') return t(locale, 'account.sent');
  if (selector === '[data-governs]') return legalLines(legalLocale(locale)).common.governs;
  if (selector.startsWith('[data-english-only')) return t(locale, 'footer.englishOnly');
  if (selector === 'main') return Object.values(legalLines(legalLocale(locale)).privacy).join(' ');
  return t(locale, 'home.heading');
}

/** What the sign-in page shows only once the first step is done (shyden-labs/ShyTalk#677). */
const SECOND_STEP_ONLY = ['[data-testid="second-step"]', '#signin-code', '#passkey-sign-in'];

/** The viewport tag every page carries: the keyboard resizes the page, never pans over it (shyden-labs/ShyTalk#189). */
const VIEWPORT_TAG = 'meta[name="viewport"]';
const VIEWPORT = 'width=device-width, initial-scale=1, interactive-widget=resizes-content';

/** The origin the site is built for in these tests, from the Worker's settings: SITE_ENVIRONMENT is dev (set below). */
const DEV = (JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as { env: { dev: { vars: { SITE_ORIGIN: string } } } }).env.dev
  .vars.SITE_ORIGIN;

/** The footer's support link (shyden-labs/ShyTalk#37 AC3). */
const SUPPORT_LINK = 'footer a[data-support]';

/** The ShyDesk the dev build embeds, from the Worker's settings (shyden-labs/ShyTalk#37). */
const SHYDESK = (JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as { env: { dev: { vars: { SHYDESK_ORIGIN: string } } } })
  .env.dev.vars.SHYDESK_ORIGIN;

/** The roadmap page's milestone buttons and its one panel (shyden-labs/ShyTalk#321). */
const ROADMAP_BUTTON = '.map button.spot';
const ROADMAP_PANEL = '#roadmap-panel';
const ROADMAP_H1 = 'h1, [role="heading"][aria-level="1"]';
const READ_AT = '2026-11-24T23:49:00.000Z';

/** The roadmap page as an iPhone in Jakarta reads it: eleven milestones, the first done, the board read once. */
function roadmapFacts(locale: Locale, over: Partial<RoadmapFacts> = {}): RoadmapFacts {
  const labels = Array.from({ length: MILESTONES }, (_, index) =>
    index === 0
      ? `Groundwork, ${t(locale, 'roadmap.labelDone')}`
      : `Milestone ${String(index + 1)}, ${t(locale, 'roadmap.labelNotStarted')}`,
  );
  return { labels, readAt: READ_AT, zone: 'Asia/Jakarta', fits: true, version: 1, socket: 'open', marked: false, ...over };
}

/** The roadmap page's lines, by selector, as the page words them (shyden-labs/ShyTalk#321). */
const ROADMAP_TEXT: Record<string, (locale: Locale) => string> = {
  'h1, [role="heading"][aria-level="1"]': (locale) => t(locale, 'roadmap.heading'),
  '.bar-words': (locale) => t(locale, 'roadmap.bar').replace('{percent}', '57'),
  '#roadmap-launch': (locale) => t(locale, 'roadmap.launch').replace('{month}', 'April 2027'),
  '[role="progressbar"] .bar-percent': () => '57%',
  '#roadmap-updated': (locale) => updatedLine(READ_AT, pageWords(locale), locale, 'Asia/Jakarta'),
  '#roadmap-panel h2': () => 'Groundwork',
  '#roadmap-panel h3': (locale) => t(locale, 'roadmap.brings'),
};

/** Safari showing the site as it should be, in `lang`; `broken` replaces one answer. */
function safari(lang: string, broken: Partial<SafariPage> = {}): SafariPage & { visited: string[]; appearances: string[] } {
  const locale = LOCALE[lang] ?? 'en';
  const visited: string[] = [];
  const appearances: string[] = [];
  let onLegalPage = false;
  // The sign-in page's answer line shows only once a code is asked for (shyden-labs/ShyTalk#712: a vendor window closed leaves none).
  let signInSent = false;
  // The language menu (shyden-labs/ShyTalk#332): a tap on its button opens or shuts it, a tap on a language opens the
  // same page in that language, which the address and `<html lang>` then show.
  let menuOpen = false;
  let picked: { path: string; lang: string; locale?: Locale } | null = null;
  // The roadmap page (shyden-labs/ShyTalk#321): a tap on a milestone opens its panel, again or on Close shuts it.
  let panelOpen = false;
  let marked = false;
  // The phone's appearance (shyden-labs/ShyTalk#364): what the drawing check then reads it in.
  let scheme = 'light';
  // The sign-up page (shyden-labs/ShyTalk#142): one terms box, unticked until tapped, and the browser's own check
  // stopping the form while it is; this Safari sends no code, so no answer or code step shows.
  let termsTicked = false;
  const onRoadmap = (): boolean => visited.at(-1)?.endsWith('/roadmap') === true;
  const onSignUp = (): boolean => /\/sign-up\/?$/.test(visited.at(-1) ?? '');
  return {
    visited,
    appearances,
    goto: (path) => {
      visited.push(path);
      menuOpen = false;
      panelOpen = false;
      marked = false;
      picked = null;
      termsTicked = false;
      return Promise.resolve(path.endsWith('/no-such-page') ? 404 : 200);
    },
    freshStart: () => Promise.resolve(),
    url: () => Promise.resolve(`${DEV}${picked?.path ?? visited.at(-1) ?? '/'}`),
    // Each vendor's window as it opens for DEV's ids (shyden-labs/ShyTalk#712), Apple's returning to the page's origin.
    openedWindow: (_selector, host) => {
      const ids = siteProviderIds();
      return Promise.resolve(
        host === 'accounts.google.com'
          ? `https://accounts.google.com/o/oauth2/v2/auth?client_id=${ids.google ?? ''}`
          : `https://appleid.apple.com/auth/authorize?client_id=${ids.apple ?? ''}&redirect_uri=${encodeURIComponent(`${new URL(DEV).origin}/sign-in/`)}`,
      );
    },
    cspRefusals: () => Promise.resolve([]),
    attribute: (selector, name) =>
      Promise.resolve(
        selector === 'html' && name === 'lang'
          ? picked !== null
            ? picked.lang
            : onLegalPage
              ? legalLocale(locale)
              : lang
          : selector === VIEWPORT_TAG && name === 'content'
            ? VIEWPORT
            : (selector === 'a.roadmap-link' || selector === 'main a[data-roadmap]') && name === 'href'
              ? localePath(locale, '/roadmap')
              : selector === '[role="progressbar"]' && name === 'aria-valuenow'
                ? '57'
                : selector === 'footer a[data-support]' && name === 'href'
                  ? localePath(locale, SUPPORT_PATH)
                  : selector.startsWith('shydesk-support[view=') && name === 'lang'
                    ? (picked?.locale ?? locale)
                    : selector === 'shydesk-support'
                      ? ((
                          {
                            product: 'shytalk',
                            view:
                              visited.at(-1)?.includes('/ticket') === true
                                ? 'ticket'
                                : visited.at(-1)?.includes('/appeal') === true
                                  ? 'appeal'
                                  : 'contact',
                            lang: locale,
                          } as Record<string, string>
                        )[name] ?? null)
                      : selector === 'script[src$="/embed.js"]' && name === 'src'
                        ? `${SHYDESK}/embed.js`
                        : selector === ROADMAP_BUTTON && name === 'aria-expanded'
                          ? String(panelOpen)
                          : selector === '#terms-link' && name === 'href'
                            ? legalPath(locale, 'terms')
                            : selector === '#privacy-link' && name === 'href'
                              ? legalPath(locale, 'privacy')
                              : null,
      ),
    isVisible: (selector) => {
      // The sign-in page as it should be (shyden-labs/ShyTalk#677): the second step stays hidden until the first is done.
      if ((visited.at(-1) ?? '').includes('/sign-in') && SECOND_STEP_ONLY.includes(selector)) return Promise.resolve(false);
      if (onSignUp() && (selector === '#email-answer' || selector === '#code-form')) return Promise.resolve(false);
      if ((visited.at(-1) ?? '').includes('/sign-in') && selector === '#signin-answer') return Promise.resolve(signInSent);
      return Promise.resolve(selector === ROADMAP_PANEL ? panelOpen : selector !== '[data-english-only]:not([hidden])');
    },
    text: (selector) => {
      const at = visited.at(-1) ?? '';
      if (selector === 'footer a[data-support]') return Promise.resolve(t(locale, 'footer.contact'));
      if (selector === '[data-testid="sign-up-notice"]') return Promise.resolve(t(locale, 'account.signUpNotice'));
      if (selector === '[data-testid="provider-sign-in"]') return Promise.resolve(t(locale, 'account.orWithProvider'));
      if (onRoadmap()) {
        const roadmapText = ROADMAP_TEXT[selector];
        if (roadmapText !== undefined) return Promise.resolve(roadmapText(locale));
      }
      if (at.includes('/support') || at.includes('/appeal')) {
        const line = /data-line="(\w+)"/.exec(selector)?.[1];
        const title = at.includes('/ticket') ? 'support.ticketTitle' : at.includes('/appeal') ? 'support.appealTitle' : 'support.title';
        return Promise.resolve(t(locale, line === undefined ? title : `support.${line}`));
      }
      return Promise.resolve(selectorText(locale, selector, at.endsWith('/holding')));
    },
    rows: (selector) => Promise.resolve(selector === 'ul.hellos > li' ? HELLOS.map(({ lang: helloLang, word }) => [helloLang, word]) : []),
    holdingFacts: () => Promise.resolve(wantedFacts(420, false)),
    roadmapFacts: () => Promise.resolve(roadmapFacts(locale, { marked })),
    markPage: () => {
      marked = true;
      return Promise.resolve();
    },
    appearance: (style) => {
      scheme = style;
      appearances.push(style);
      return Promise.resolve();
    },
    roadmapDrawing: () => Promise.resolve({ scheme, covered: [], seeThrough: [], lowContrast: [] }),
    menuLive: () => Promise.resolve(wantedLive(locale, 420, menuOpen)),
    tap: (selector) => {
      if (selector === '#terms-accept' && onSignUp()) termsTicked = !termsTicked;
      if (selector === '#signin-send') signInSent = true;
      if (selector === 'a.roadmap-link') {
        picked = { path: localePath(locale, '/roadmap'), lang: langTag(locale) };
      } else if (selector === ROADMAP_BUTTON) {
        panelOpen = !panelOpen;
      } else if (selector === `${ROADMAP_PANEL} button.close`) {
        panelOpen = false;
      } else if (selector === 'details.lang-switch > summary') {
        menuOpen = !menuOpen;
      } else if (selector.startsWith('details.lang-switch a.entry') && (visited.at(-1) ?? '').includes('#')) {
        // On a page an emailed or notice link opened (shyden-labs/ShyTalk#352): the picked language, keeping the fragment.
        const tag = /hreflang="([^"]+)"/.exec(selector)?.[1] ?? '';
        const target = LOCALES.find((each) => langTag(each) === tag) ?? 'en';
        const [path = '', hash = ''] = (visited.at(-1) ?? '').split('#');
        if (menuOpen) picked = { path: `${localePath(target, path)}#${hash}`, lang: tag, locale: target };
        menuOpen = false;
      } else if (selector.startsWith('details.lang-switch a.entry')) {
        const next = nextLocale(locale);
        const holding = visited.at(-1)?.endsWith('/holding') === true;
        if (menuOpen) picked = { path: holding ? `/${next}/` : localePath(next, '/'), lang: langTag(next) };
        menuOpen = false;
      } else {
        onLegalPage = true;
      }
      return Promise.resolve();
    },
    type: () => Promise.resolve(),
    waitForText: () => Promise.resolve(),
    waitForLoad: () => Promise.resolve(),
    // The site shows no closed-testing link (shyden-labs/ShyTalk#411).
    // The holding page's invitation to the roadmap (shyden-labs/ShyTalk#407); no closed-testing link (#411).
    visibleLinks: (name) => Promise.resolve(name === t(locale, 'holding.roadmapLink') ? 1 : 0),
    links: () => Promise.resolve(0),
    count: (selector) =>
      Promise.resolve(
        selector === ROADMAP_BUTTON && onRoadmap()
          ? MILESTONES
          : onSignUp() && selector.startsWith('#email-flow input[type="checkbox"]')
            ? 1
            : onSignUp() && selector === '#terms-accept:checked'
              ? Number(termsTicked)
              : onSignUp() && selector === '#terms-accept:invalid'
                ? Number(!termsTicked)
                : (selector === 'shydesk-support[data-language-kept]' && picked?.locale === 'en') ||
                    // The support and appeal pages hold one line above the form, the ticket page none (shyden-labs/ShyTalk#668).
                    (selector === '[data-line]' && /\/(support|appeal)$/.test(visited.at(-1)?.split('#')[0] ?? '')) ||
                    (selector === 'shydesk-support[view="ticket"]' && visited.at(-1)?.includes('/ticket') === true) ||
                    (selector === 'shydesk-support[view="appeal"]' && visited.at(-1)?.includes('/appeal') === true)
                  ? 1
                  : 0,
      ),
    axeViolations: () => Promise.resolve([]),
    siteLook: () => Promise.resolve(BRAND_LOOK),
    appleButtonLook: () => Promise.resolve(appleButtonLook(t(locale, 'account.signInWithApple'))),
    fieldColours: () => Promise.resolve([]),
    previewFacts: (path) => Promise.resolve(wantedPreview(DEV, locale, lang, path, `${path} · ShyTalk`)),
    ...broken,
  };
}

const kind = (title: string): string => title.replace(/^[^:]+: /, '').split(' in ')[0] ?? '';
const langOf = (title: string): string => title.split(':')[0] ?? '';
const cases = (start: string) => IPHONE_CASES.filter(({ title }) => kind(title).startsWith(start));

/**
 * The checks each test's Playwright twin ran on CI, per test (shyden-labs/ShyTalk#180 AC7):
 * read from e2e-totals on PR #181's web-e2e job, the same on chromium, firefox and webkit.
 * The home page runs three more where its legal pages carry the "English only" note, and
 * 22 more on the privacy page for what an account keeps (#171), read from this PR's e2e-totals.
 */
const CI_ASSERTIONS: Record<string, Record<string, number>> = {
  // Two more for the footer's support link (shyden-labs/ShyTalk#37 AC3): counted, to be confirmed on CI's e2e-totals.
  // Eight more for the language menu (shyden-labs/ShyTalk#332): shut, opened, axe, shut, the width and the menu at a
  // phone's width, the picked page and its language; counted from its Playwright twin, to be confirmed on CI.
  // One more (shyden-labs/ShyTalk#411): no closed-testing link in the menu; counted, to be confirmed on CI's e2e-totals.
  // Three more (shyden-labs/ShyTalk#586): its look in light beside its axe, then its look and axe in dark.
  'the home page answers 200': { en: 65, id: 65, th: 68, vi: 68, 'zh-Hans': 68 },
  // The support page (#37 AC1): counted from its Playwright twin, to be confirmed on CI's e2e-totals.
  // Three more (shyden-labs/ShyTalk#586): its look in light beside its axe, then its look and axe in dark.
  // One fewer (shyden-labs/ShyTalk#668): one line above the form, not two; counted, to be confirmed on CI's e2e-totals.
  "the support page shows its heading and lines, and embeds ShyDesk's contact piece": { en: 15, id: 15, th: 15, vi: 15, 'zh-Hans': 15 },
  // Four more (shyden-labs/ShyTalk#586): its look and axe in light and in dark.
  'an unknown page answers 404': { en: 8, id: 8, th: 8, vi: 8, 'zh-Hans': 8 },
  // Three more (shyden-labs/ShyTalk#586): its look in light beside its axe, then its look and axe in dark.
  'the closed-testing page shows the form and every statement': { en: 20, id: 20, th: 20, vi: 20, 'zh-Hans': 20 },
  // Seven more (shyden-labs/ShyTalk#586): the confirm page's look in light beside its axe and both in dark, and the
  // link-expired page's look and axe in light and in dark.
  'the confirm page passes axe, and its button with a dead link shows link-expired': { en: 11, id: 11, th: 11, vi: 11, 'zh-Hans': 11 },
  // Counted from its Playwright twin's 18 checks (shyden-labs/ShyTalk#273, less the contact's two, #333); confirmed against CI's e2e-totals.
  // The language menu (shyden-labs/ShyTalk#332) replaces the switch's two with seven: shut, opened, axe, shut, at a
  // phone's width, the picked page and its language; to be confirmed on CI.
  // Five more (shyden-labs/ShyTalk#407): the invitation shown and worded, its link shown and aimed, and a press landing on
  // the roadmap; counted, to be confirmed on CI.
  // Three more (shyden-labs/ShyTalk#586): its look in light beside its axe, then its look and axe in dark.
  "the holding page shows ShyTalk's brand, the language menu and the hellos,": {
    en: 31,
    id: 31,
    th: 31,
    vi: 31,
    'zh-Hans': 31,
  },
  // Two per page: its title is not empty, and its preview is as wanted (shyden-labs/ShyTalk#198).
  // Four more each for the support and ticket pages (#37), to be confirmed on CI's e2e-totals.
  // Two more each for the appeal page (#310 AC4), to be confirmed on CI's e2e-totals.
  // Two more each for the roadmap page (#321 AC3), to be confirmed on CI's e2e-totals.
  'every page carries its link preview and its language menu': { en: 40, id: 40, th: 34, vi: 34, 'zh-Hans': 34 },
  // One test per page (#410: every page in one test outgrew the 30 s timeout): its look and axe in light and dark.
  'the navy brand look': { en: 4, id: 4, th: 4, vi: 4, 'zh-Hans': 4 },
  // The roadmap page (shyden-labs/ShyTalk#321 AC3): its Playwright twin's 18 checks (two fewer once Escape left it, #381), plus 4 per colour mode (#364),
  // counted from it; to be confirmed on CI's e2e-totals.
  // Two more (shyden-labs/ShyTalk#408): the progress bar's value and its percent inside; one more (#409): the
  // estimated launch line; counted, to be confirmed on CI.
  // Four more (shyden-labs/ShyTalk#586): its look and axe as it first opens, in light and in dark.
  'the roadmap page shows the board at once': { en: 37, id: 37, th: 37, vi: 37, 'zh-Hans': 37 },
  // The sign-in page's first step (shyden-labs/ShyTalk#677 AC5): its Playwright twin's 5 checks, its look and axe in
  // light and dark (4), Google's and Apple's buttons drawn in both modes (8, #712), Apple's button by Apple's rules in
  // both modes (2, #712) and no CSP refusal (1); counted, to be confirmed on CI's e2e-totals.
  'the sign-in page asks for the address and a mailed code first': { en: 20, id: 20, th: 20, vi: 20, 'zh-Hans': 20 },
  // Apple's window from the sign-in page (shyden-labs/ShyTalk#712): its id and return address (2), no answer left after
  // closing (1), the code field after sending (1) and no CSP refusal (1).
  'on the sign-in page': { en: 5, id: 5, th: 5, vi: 5, 'zh-Hans': 5 },
  // The sign-up page's notice and terms box (shyden-labs/ShyTalk#142): its Playwright twin's 15 checks, its look and axe in
  // both modes included; to be confirmed on CI's e2e-totals.
  'the sign-up page says what an account keeps and asks for the terms': { en: 15, id: 15, th: 15, vi: 15, 'zh-Hans': 15 },
};

describe('the iPhone cases', () => {
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(IPHONE_CASES.filter(({ title }) => langOf(title) in LOCALE).map((c) => [c.title, c] as const))(
    '%s: passes on the site as it should be, running as many checks as its twin on CI',
    async (_, c) => {
      const page = safari(langOf(c.title));
      const check = countingCheck();
      await expect(c.run(page, check)).resolves.toBeUndefined();
      expect(page.visited[0]?.startsWith(PREFIX[langOf(c.title)] ?? '?')).toBe(true);
      expect(check.count).toBe(CI_ASSERTIONS[kind(c.title)]?.[langOf(c.title)]);
    },
  );

  it.each(cases('the home page answers').map((c) => [c.title, c] as const))('%s: fails on anything but 200', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { goto: () => Promise.resolve(500) }))).rejects.toThrow();
  });

  it.each(cases('an unknown page').map((c) => [c.title, c] as const))(
    '%s: fails on anything but 404, and asks for the unknown page',
    async (_, c) => {
      const page = safari(langOf(c.title));
      await c.run(page);
      // Then once more in dark mode for its look (shyden-labs/ShyTalk#586).
      expect(page.visited).toEqual([`${PREFIX[langOf(c.title)] ?? '?'}/no-such-page`, `${PREFIX[langOf(c.title)] ?? '?'}/no-such-page`]);
      await expect(c.run(safari(langOf(c.title), { goto: () => Promise.resolve(200) }))).rejects.toThrow();
    },
  );

  it.each([...cases('the home page answers'), ...cases('an unknown page')].map((c) => [c.title, c] as const))(
    '%s: fails on the wrong language, a hidden navigation or a CSP refusal',
    async (_, c) => {
      const lang = langOf(c.title);
      await expect(c.run(safari(lang, { attribute: () => Promise.resolve('fr') }))).rejects.toThrow();
      await expect(c.run(safari(lang, { isVisible: () => Promise.resolve(false) }))).rejects.toThrow();
      await expect(c.run(safari(lang, { cspRefusals: () => Promise.resolve(['Refused to load x']) }))).rejects.toThrow();
    },
  );

  it.each(cases('the home page answers').map((c) => [c.title, c] as const))(
    '%s: fails on a hidden or wrong heading, a closed-testing link or a missing roadmap link',
    async (_, c) => {
      const lang = langOf(c.title);
      await expect(c.run(safari(lang, { isVisible: (selector) => Promise.resolve(selector.startsWith('nav')) }))).rejects.toThrow(
        'no visible top heading',
      );
      await expect(c.run(safari(lang, { text: () => Promise.resolve('Something else') }))).rejects.toThrow('Something else');
      // #411: an apply link on the home, or a closed-testing link in the menu, fails.
      const apply = t(LOCALE[lang] ?? 'en', 'home.apply');
      const menuLink = t(LOCALE[lang] ?? 'en', 'menu.closedTesting');
      await expect(c.run(safari(lang, { links: (name) => Promise.resolve(name === apply ? 1 : 0) }))).rejects.toThrow();
      await expect(c.run(safari(lang, { links: (name) => Promise.resolve(name === menuLink ? 1 : 0) }))).rejects.toThrow();
      // #171 AC4: a privacy page missing what an account keeps fails, naming the line.
      const page = safari(lang);
      const shown = page.text.bind(page);
      await expect(
        c.run(safari(lang, { text: (selector) => (selector === 'main' ? Promise.resolve('the form only') : shown(selector)) })),
      ).rejects.toThrow('no privacy.accountH');
      // #407: the home's roadmap link missing, or aimed elsewhere, fails.
      const aimed = page.attribute.bind(page);
      for (const href of [null, '/elsewhere']) {
        await expect(
          c.run(
            safari(lang, {
              attribute: (selector, name) => (selector === 'main a[data-roadmap]' ? Promise.resolve(href) : aimed(selector, name)),
            }),
          ),
        ).rejects.toThrow();
      }
    },
  );

  it.each(cases('the home page answers').map((c) => [c.title, c] as const))('%s: fails on any axe violation', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { axeViolations: () => Promise.resolve(['color-contrast: 1']) }))).rejects.toThrow(
      'color-contrast: 1',
    );
  });

  // One journey, all its assertions (Shyden 2026-11-09, shyden-labs/ShyTalk#151, #180): the home page is opened for its
  // checks, then again only to reach the next footer legal link in this language (a legal page in a language without
  // its own text has an English footer), never after the last; every check runs even after one fails.
  it.each(cases('the home page answers').map((c) => [c.title, c] as const))(
    '%s: opens the home page once for its checks and once before each later legal link, and names every failing check, not only the first',
    async (_, c) => {
      const lang = langOf(c.title);
      const page = safari(lang);
      await c.run(page);
      const home = `${PREFIX[lang] ?? '?'}/`;
      // Then once more for the language menu, which picks the next language with taps (shyden-labs/ShyTalk#332).
      // And once in dark mode for its look, straight after its checks (shyden-labs/ShyTalk#586).
      expect(page.visited).toEqual([home, home, home, home, home]);
      const broken = c.run(safari(lang, { goto: () => Promise.resolve(500), axeViolations: () => Promise.resolve(['color-contrast: 1']) }));
      await expect(broken).rejects.toThrow(/500[\s\S]*color-contrast: 1/);
    },
  );

  it('gives the reason of a soft check that fails with something other than an Error, and still runs the rest', async () => {
    const [c] = cases('the home page answers');
    // A WebDriver client may reject with a bare string; the soft checks still name it, and still run every check after it.
    const broken = c?.run(
      safari('en', {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors -- the point: a WebDriver client rejecting with a bare string
        attribute: () => Promise.reject('the session went away'),
        axeViolations: () => Promise.resolve(['color-contrast: 1']),
      }),
    );
    await expect(broken).rejects.toThrow(/the session went away[\s\S]*color-contrast: 1/);
  });

  it.each(cases('the home page answers').map((c) => [c.title, c] as const))(
    '%s: fails on a CSP refusal on any page it opened, though each goto starts the console afresh',
    async (_, c) => {
      // Safari's console as Appium reads it: a goto starts it afresh. The refusal comes on the first legal page only.
      let logged: string[] = [];
      let taps = 0;
      const site = safari(langOf(c.title));
      const page = safari(langOf(c.title), {
        goto: () => ((logged = []), Promise.resolve(200)),
        // The site's own tap, which opens the legal page, then the refusal on the first.
        tap: async (selector) => {
          await site.tap(selector);
          taps += 1;
          if (taps === 1) logged = ['Refused to load x'];
        },
        attribute: (selector, name) => site.attribute(selector, name),
        menuLive: () => site.menuLive(),
        url: () => site.url(),
        cspRefusals: () => Promise.resolve(logged),
      });
      await expect(c.run(page)).rejects.toThrow('Refused to load x');
    },
  );

  const named = (start: string) => cases(start).map((c) => [c.title, c] as const);

  it('holds both closed-testing cases in every language', () => {
    expect(named('the closed-testing page shows')).toHaveLength(5);
    expect(named('the confirm page')).toHaveLength(5);
  });

  it.each(named('the closed-testing page shows'))('%s: fails on anything but 200', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { goto: () => Promise.resolve(404) }))).rejects.toThrow();
  });

  it.each(named('the closed-testing page shows'))('%s: fails when a statement is hidden', async (_, c) => {
    const hidden = (selector: string): Promise<boolean> => Promise.resolve(!selector.includes('retention'));
    await expect(c.run(safari(langOf(c.title), { isVisible: hidden }))).rejects.toThrow('retention');
  });

  it.each(named('the closed-testing page shows'))('%s: fails naming the box when its label holds other words', async (_, c) => {
    const locale = LOCALE[langOf(c.title)] ?? 'en';
    const text = (selector: string) =>
      Promise.resolve(selector === 'label[for="apply-adult"]' ? 'other words' : selectorText(locale, selector));
    await expect(c.run(safari(langOf(c.title), { text }))).rejects.toThrow('no visible #apply-adult');
  });

  it.each(named('the confirm page'))('%s: fails naming the button when it holds another name, before tapping it', async (_, c) => {
    const locale = LOCALE[langOf(c.title)] ?? 'en';
    const taps: string[] = [];
    const page = safari(langOf(c.title), {
      text: (selector) => Promise.resolve(selector === '#confirm-button' ? 'Other' : selectorText(locale, selector)),
      tap: (selector) => (taps.push(selector), Promise.resolve()),
    });
    await expect(c.run(page)).rejects.toThrow('#confirm-button is named "Other"');
    expect(taps).toEqual([]);
  });

  it.each(named('the closed-testing page shows'))('%s: fails when a statement holds other words', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { text: () => Promise.resolve('other words') }))).rejects.toThrow();
  });

  it.each(named('the closed-testing page shows'))('%s: fails on a CSP refusal', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { cspRefusals: () => Promise.resolve(['refused']) }))).rejects.toThrow();
  });

  it.each(named('the closed-testing page shows'))('%s: fails on any axe violation', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { axeViolations: () => Promise.resolve(['label: 1']) }))).rejects.toThrow();
  });

  it.each(named('the confirm page'))('%s: fails on any axe violation', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { axeViolations: () => Promise.resolve(['label: 1']) }))).rejects.toThrow();
  });

  it.each(named('the confirm page'))('%s: taps the button, then waits for the expired heading', async (_, c) => {
    const lang = langOf(c.title);
    const tapped: string[] = [];
    const waited: [string, string][] = [];
    await c.run(
      safari(lang, {
        tap: (selector) => {
          tapped.push(selector);
          return Promise.resolve();
        },
        waitForText: (selector, text) => {
          waited.push([selector, text]);
          return Promise.resolve();
        },
      }),
    );
    expect(tapped).toEqual(['#confirm-button']);
    expect(waited[0]?.[1]).toBe(t(LOCALE[lang] ?? 'en', 'closedTesting.expiredHeading'));
  });

  it.each(named('the confirm page'))('%s: fails when the heading never comes', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { waitForText: () => Promise.reject(new Error('no heading')) }))).rejects.toThrow(
      'no heading',
    );
  });

  it.each(named('the confirm page'))('%s: fails on a CSP refusal', async (_, c) => {
    await expect(c.run(safari(langOf(c.title), { cspRefusals: () => Promise.resolve(['refused']) }))).rejects.toThrow();
  });

  it("holds the legal links in each language's home-page case, and no case of their own", () => {
    expect(named('the home page answers').filter(([title]) => title.includes('each footer legal link opens the right page'))).toHaveLength(
      5,
    );
    expect(named('each footer legal link')).toHaveLength(0);
  });

  it.each(named('the home page answers'))(
    '%s: taps each legal link, reads its heading in the right language, and checks axe on home and each',
    async (_, c) => {
      const lang = langOf(c.title);
      const locale = LOCALE[lang] ?? 'en';
      const words = legalLines(legalLocale(locale));
      const tapped: string[] = [];
      const waited: string[] = [];
      let axe = 0;
      // The site's own menu answers its taps (shyden-labs/ShyTalk#332).
      const site = safari(lang);
      const next = langTag(nextLocale(locale));
      await c.run(
        safari(lang, {
          // The home page is in this language; a legal page, once a link was tapped, in its legal language; the picked
          // page in the language picked.
          attribute: (selector) =>
            Promise.resolve(
              selector === VIEWPORT_TAG
                ? VIEWPORT
                : selector === SUPPORT_LINK
                  ? localePath(locale, SUPPORT_PATH)
                  : selector === 'main a[data-roadmap]'
                    ? localePath(locale, '/roadmap')
                    : tapped.at(-1)?.startsWith('details.lang-switch a') === true
                      ? next
                      : tapped.length === 0
                        ? lang
                        : legalLocale(locale),
            ),
          tap: (selector) => {
            tapped.push(selector);
            return site.tap(selector);
          },
          menuLive: () => site.menuLive(),
          url: () => site.url(),
          waitForText: (_selector, text) => {
            waited.push(text);
            return Promise.resolve();
          },
          axeViolations: () => {
            axe += 1;
            return Promise.resolve([]);
          },
        }),
      );
      const button = 'details.lang-switch > summary';
      expect(tapped).toEqual([
        ...['privacy', 'terms', 'guidelines'].map((doc) => `footer a[data-legal="${doc}"]`),
        button,
        button,
        button,
        `details.lang-switch a.entry[hreflang="${next}"]`,
      ]);
      expect(waited).toEqual([words.privacy.title, words.terms.title, words.guidelines.title]);
      // Home in light and in dark (shyden-labs/ShyTalk#586), each legal page, and home with the menu open.
      expect(axe).toBe(6);
    },
  );

  it.each(named('the home page answers'))('%s: fails when a legal page is in the wrong language', async (_, c) => {
    const lang = langOf(c.title);
    let tapped = false;
    const page = safari(lang, {
      tap: () => ((tapped = true), Promise.resolve()),
      attribute: (selector) =>
        Promise.resolve(
          selector === VIEWPORT_TAG
            ? VIEWPORT
            : selector === SUPPORT_LINK
              ? localePath(LOCALE[langOf(c.title)] ?? 'en', SUPPORT_PATH)
              : selector === 'main a[data-roadmap]'
                ? localePath(LOCALE[langOf(c.title)] ?? 'en', '/roadmap')
                : tapped
                  ? 'fr'
                  : lang,
        ),
    });
    await expect(c.run(page)).rejects.toThrow(/'fr'/);
  });

  it.each(named('the home page answers'))(
    '%s: fails when the keyboard may pan the page over it (shyden-labs/ShyTalk#189)',
    async (_, c) => {
      const lang = langOf(c.title);
      const page = safari(lang, {
        attribute: (selector) => Promise.resolve(selector === VIEWPORT_TAG ? 'width=device-width, initial-scale=1' : lang),
      });
      await expect(c.run(page)).rejects.toThrow(/interactive-widget=resizes-content/);
    },
  );

  it.each(named('the home page answers'))('%s: fails on an axe violation on a legal page', async (_, c) => {
    let calls = 0;
    const onLegal = () => ((calls += 1), Promise.resolve(calls > 1 ? ['label: 1'] : []));
    await expect(c.run(safari(langOf(c.title), { axeViolations: onLegal }))).rejects.toThrow('label: 1');
  });
});

describe('the iPhone closed-testing journey', () => {
  const TITLE = 'applying and following the mailed link confirms the address';
  const journey = () => {
    const found = IPHONE_CASES.find(({ title }) => title === TITLE);
    if (found === undefined) throw new Error(`no case titled ${TITLE}`);
    return found;
  };
  const sent = t('en', 'closedTesting.sent');

  beforeEach(() => {
    mailbox.plusAddress.mockClear();
    mailbox.waitForMail.mockClear();
    mailbox.waitForMail.mockResolvedValue({
      subject: t('en', 'closedTesting.mailSubject'),
      text: 'body',
      confirmLink: 'https://dev.example/closed-testing/confirm?t=abc',
    });
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    vi.stubEnv('TEST_MAILBOX_PASSWORD', 'secret');
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('is in the suite once', () => {
    expect(IPHONE_CASES.filter(({ title }) => title === TITLE)).toHaveLength(1);
  });

  it('applies with its own plus-address by real typing and taps, reads the mail, follows its link and confirms', async () => {
    const steps: string[] = [];
    mailbox.waitForMail.mockImplementation((tag: string, deps: { password: string }) => {
      steps.push(`mail ${tag} ${deps.password}`);
      return Promise.resolve({
        subject: t('en', 'closedTesting.mailSubject'),
        text: 'body',
        confirmLink: 'https://dev.example/closed-testing/confirm?t=abc',
      });
    });
    const page = safari('en', {
      goto: (path) => (steps.push(`goto ${path}`), Promise.resolve(200)),
      type: (selector, text) => (steps.push(`type ${selector} ${text}`), Promise.resolve()),
      tap: (selector) => (steps.push(`tap ${selector}`), Promise.resolve()),
      waitForText: (selector, text) => (steps.push(`wait ${selector} ${text}`), Promise.resolve()),
    });
    const check = countingCheck();
    await journey().run(page, check);
    // Its twin on CI ran 5 (shyden-labs/ShyTalk#180 AC7).
    expect(check.count).toBe(5);
    expect(mailbox.plusAddress).toHaveBeenCalledWith('iphone-air-1700000000000');
    expect(steps).toEqual([
      'goto /closed-testing',
      'type #apply-email box+iphone-air-1700000000000@mail.test',
      'tap #apply-adult',
      'tap #apply-submit',
      `wait #apply-answer ${sent}`,
      'mail iphone-air-1700000000000 secret',
      'goto /closed-testing/confirm?t=abc',
      'tap #confirm-button',
      `wait h1, [role="heading"][aria-level="1"] ${t('en', 'closedTesting.confirmedHeading')}`,
    ]);
  });

  it('fails naming what is hidden when the sent answer or the confirmed heading is not shown', async () => {
    const hidden = (gone: string) => safari('en', { isVisible: (selector) => Promise.resolve(selector !== gone) });
    await expect(journey().run(hidden('#apply-answer'))).rejects.toThrow('no visible answer');
    await expect(journey().run(hidden('h1, [role="heading"][aria-level="1"]'))).rejects.toThrow('no visible top heading');
  });

  it('fails when the mail has another subject', async () => {
    mailbox.waitForMail.mockResolvedValue({
      subject: 'Other',
      text: 'body',
      confirmLink: 'https://dev.example/closed-testing/confirm?t=abc',
    });
    await expect(journey().run(safari('en'))).rejects.toThrow('Other');
  });

  it('fails without reading mail when the sent answer never shows', async () => {
    const page = safari('en', { waitForText: () => Promise.reject(new Error('#apply-answer held null')) });
    await expect(journey().run(page)).rejects.toThrow('#apply-answer held null');
    expect(mailbox.waitForMail).not.toHaveBeenCalled();
  });

  it('passes an empty password when none is set, which waitForMail refuses by name', async () => {
    vi.stubEnv('TEST_MAILBOX_PASSWORD', undefined);
    await journey().run(safari('en'));
    expect(mailbox.waitForMail).toHaveBeenCalledWith('iphone-air-1700000000000', { password: '' });
  });
});

describe('the iPhone joining journey: a recovery shows on the signed-in device (shyden-labs/ShyTalk#180)', () => {
  // Joining went into three journeys, each with its own address (shyden-labs/ShyTalk#677: one address may be mailed
  // 3 times in 15 minutes); the model runs them in order, each from a fresh start, as tests/phones/run.ts does.
  const TITLES = [
    'joining with the mailed code and an authenticator app, then signing back in with it',
    'a recovery started for an address shows once the member signs in with a saved recovery code, and is cancelled there',
    'a ShyDesk suspension blocks the member, whose sign-in then says so and links the appeal page',
  ];
  const journey = () => {
    const found = TITLES.map((wanted) => {
      const named = IPHONE_CASES.find(({ title }) => title === wanted);
      if (named === undefined) throw new Error(`no case titled ${wanted}`);
      return named;
    });
    return {
      run: async (page: SafariPage, check: Check): Promise<void> => {
        for (const each of found) {
          await page.freshStart();
          await each.run(page, check);
        }
      },
    };
  };
  const NOTICE = '#recovery-pending';
  const SIGNED_IN = '[data-testid="signed-in"]';
  const H1 = 'h1, [role="heading"][aria-level="1"]';
  const CODES = '[data-testid="recovery-codes"] li, [data-testid="recovery-codes"] [role="listitem"]';
  const DEVICES = '[data-testid="devices"] li, [data-testid="devices"] [role="listitem"]';
  const SECOND_STEP = '[data-testid="second-step"]';

  /**
   * The mailbox as it should be: each send (the sign-up and recovery forms, the sign-in page, the app's start) makes
   * a new code, 111111 times its number; the first read after a send still finds the one before, as real mail lags.
   */
  const mail = { sends: 0, stale: false, sentAt: 0, notice: false };
  function mailed(): void {
    mail.sends += 1;
    // The first read after a send answers the mail before it, which is a recovery's notice when one was mailed last.
    mail.stale = mail.sends > 1 || mail.notice;
    mail.sentAt = Date.now();
  }
  const mailNumbered = (n: number) => ({ subject: t('en', 'email.codeSubject'), text: `code ${String(111111 * Math.max(n, 1))}` });
  function newestMail(): ReturnType<typeof mailNumbered> {
    // A recovery's start mails its notice, with no code (shyden-labs/ShyTalk#677): it is the newest mail until a send's
    // code lands, so the first read after that send still answers it.
    if (mail.notice) {
      if (mail.stale) mail.notice = false;
      mail.stale = false;
      return { subject: t('en', 'email.recoveryStartedSubject'), text: 'no code here' };
    }
    const n = mail.stale ? mail.sends - 1 : mail.sends;
    mail.stale = false;
    return mailNumbered(n);
  }
  /** The app's routes as they should be: a sign-in code sent, a challenge for this member, then a session (#677). */
  function appAnswer(url: string): Response {
    if (url.endsWith('/api/app/email/start')) {
      mailed();
      return Response.json({ sent: true }, { status: 202 });
    }
    if (url.endsWith('/api/app/email/verify'))
      return Response.json({ secondStep: { challenge: 'c-iphone', methods: ['totp', 'recovery-code'] } });
    if (url.endsWith('/api/app/sign-in/recovery-code')) return Response.json({ token: 't', userId: 'u-iphone', left: 8 });
    return Response.json({ applied: true });
  }

  /** Safari on the account pages as they should be: the notice shows once a recovery started, until it is cancelled. */
  function accountPages(
    overrides: {
      notice?: (pending: boolean) => boolean;
      noticeText?: string;
      answerText?: string;
      shown?: (selector: string) => boolean;
      count?: (selector: string) => number | undefined;
      firstCode?: string;
    } = {},
  ) {
    const steps: string[] = [];
    let started = false;
    let pending = false;
    let signedOut = false;
    // What the page shows comes from the steps since the last fresh start: each journey has its own browser and address.
    const since = (): string[] => steps.slice(steps.lastIndexOf('fresh start') + 1);
    const page = safari('en', {
      freshStart: () => {
        steps.push('fresh start');
        started = false;
        pending = false;
        signedOut = false;
        Object.assign(mail, { sends: 0, stale: false, sentAt: 0, notice: false });
        return Promise.resolve();
      },
      goto: (path) => {
        steps.push(`goto ${path}`);
        return Promise.resolve(200);
      },
      type: (selector, text) => (steps.push(`type ${selector} ${text}`), Promise.resolve()),
      tap: (selector) => {
        steps.push(`tap ${selector}`);
        if (selector === '#email-submit' || selector === '#signin-send') mailed();
        if (selector === '#code-submit' && since().includes('goto /recover')) {
          started = true;
          mail.notice = true;
        }
        if (selector === '#signed-in-sign-out') signedOut = true;
        if (selector === '#signin-recovery-submit' && started) pending = true;
        if (selector === '#recovery-cancel') pending = false;
        return Promise.resolve();
      },
      waitForText: (selector, text) => (steps.push(`wait ${selector} ${text}`), Promise.resolve()),
      isVisible: (selector) => {
        if (selector === NOTICE) return Promise.resolve((overrides.notice ?? ((shown) => shown))(pending));
        // Signed in, the sign-up and recovery pages show only the signed-in line, until its Sign out (#213).
        if (selector === SIGNED_IN) return Promise.resolve(!signedOut && overrides.shown?.(selector) !== false);
        // The address form shows once the page has asked whether it is signed in, until its code is accepted;
        // signed in, it shows only after Sign out (#213).
        if (selector === '#email-address')
          return Promise.resolve((signedOut || !since().includes('tap #code-submit')) && overrides.shown?.(selector) !== false);
        // The second step shows once the first step's code is sent (#677); this member holds no passkey.
        if (selector === SECOND_STEP || selector === '#use-recovery-code')
          return Promise.resolve(since().includes('tap #signin-code-submit') && overrides.shown?.(selector) !== false);
        return Promise.resolve(
          ['#email-answer', '[data-testid="totp-secret"]', H1].includes(selector) && overrides.shown?.(selector) !== false,
        );
      },
      count: (selector) => Promise.resolve(overrides.count?.(selector) ?? (selector === CODES ? 10 : selector === DEVICES ? 1 : 0)),
      rows: (selector) =>
        Promise.resolve(selector === CODES ? [['AB12-CD34-EF56-GH78'], ['APP2-CD34-EF56-GH78'], ['BLK3-CD34-EF56-GH78']] : []),
      text: (selector) => {
        if (selector === '[data-testid="totp-secret"]') return Promise.resolve('JBSWY3DPEHPK3PXP');
        if (selector === CODES) return Promise.resolve(overrides.firstCode ?? 'AB12-CD34-EF56-GH78');
        if (selector === '[data-testid="method-authenticator"]') return Promise.resolve(t('en', 'account.authenticatorOn'));
        if (selector === '#email-answer')
          return Promise.resolve(overrides.answerText ?? t('en', 'account.recoveryStarted').replace('{completesAt}', '14 Nov 2026, 10:00'));
        if (selector === '#recovery-pending-text')
          return Promise.resolve(overrides.noticeText ?? t('en', 'account.recoveryPending').replace('{startedAt}', '13 Nov 2026, 10:00'));
        return Promise.resolve('');
      },
    });
    return { page, steps };
  }

  /** Runs the journey, letting its waits pass on fake time. */
  async function run(page: SafariPage, check = countingCheck()): Promise<void> {
    const state = { settled: false };
    const running = journey()
      .run(page, check)
      .finally(() => {
        state.settled = true;
      });
    running.catch(() => undefined);
    // Each wait sets its next timer only after its look answers, so time moves a second at a time.
    for (let second = 0; second < 130 && !state.settled; second += 1) await vi.advanceTimersByTimeAsync(1_000);
    await running;
  }

  let sent: { url: string; init: RequestInit }[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ now: 1700000000000 });
    vi.stubEnv('TEST_MAILBOX_PASSWORD', 'secret');
    vi.stubEnv('PHONE_BASE_URL', 'https://dev.example');
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
    vi.stubEnv('E2E_DEV_PASS', 'the-dev-pass');
    vi.stubEnv('E2E_SHYDESK_CALLBACK_SECRET', 'shydesk-secret');
    sent = [];
    // The app's sign-in names the member; ShyDesk's suspension is applied (#343 AC2).
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      sent.push({ url: String(url), init });
      return Promise.resolve(appAnswer(String(url)));
    });
    Object.assign(mail, { sends: 0, stale: false, sentAt: 0, notice: false });
    mailbox.waitForAnyMail.mockReset();
    mailbox.waitForAnyMail.mockImplementation(() => Promise.resolve(newestMail()));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('starts a recovery for its own address, types the new code once it arrives, sees the notice and cancels it there', async () => {
    const { page, steps } = accountPages();
    const check = countingCheck();
    await run(page, check);
    // Its twin on CI runs 48: 19 (shyden-labs/ShyTalk#180 AC7), 9 for the signed-in pages and the sign-in, 1 for the
    // codes left and 1 for the sign-up form showing before it is typed in (#213), 6 for the blocked member (#343), and
    // 12 for the code-first sign-in (#677): 2 for each of the page's three first steps, 3 for the second step shown,
    // and 3 for the app's first step. Its three journeys (#677) each join with their own address, so the 12 joining
    // checks run twice more: 72.
    expect(check.count).toBe(72);
    const address = 'box+iphone-air-1700000000000@mail.test';
    const firstStep = (code: string, at = address) => [
      `type #signin-email ${at}`,
      'tap #signin-send',
      `wait #signin-answer ${t('en', 'account.sent')}`,
      `type #signin-email-code ${code}`,
      'tap #signin-code-submit',
    ];
    // Each journey from its fresh start, its codes numbered by its own mailbox's sends.
    const [, joining, recovering, suspended] = steps
      .join('\n')
      .split('fresh start')
      .map((each) => each.split('\n').filter(Boolean));
    if (joining === undefined || recovering === undefined || suspended === undefined) throw new Error('three journeys did not run');
    // Each journey types its own address, as each Playwright test's mailbox has its own.
    const typed = (journey: string[]): string => journey.find((step) => step.startsWith('type #email-address '))?.slice(20) ?? '';
    const addresses = [joining, recovering, suspended].map(typed);
    expect(addresses[0]).toBe(address);
    expect(new Set(addresses).size).toBe(3);
    for (const each of addresses) expect(each).toMatch(/^box\+iphone-air-\d+@mail\.test$/u);
    // One address may be mailed 3 times in 15 minutes (LIMIT_15_MIN): joining 2, recovering 3, and the suspended
    // member's 2 on the page plus the app's start.
    const mailings = (journey: string[]): number =>
      journey.filter((step) => step === 'tap #email-submit' || step === 'tap #signin-send').length;
    expect([mailings(joining), mailings(recovering), mailings(suspended) + 1]).toEqual([2, 3, 3]);
    expect(joining.slice(joining.indexOf('tap #sign-out'))).toEqual([
      'tap #sign-out',
      `wait ${H1} ${t('en', 'account.signInTitle')}`,
      ...firstStep('222222'),
      'type #signin-code 123456',
      'tap #signin-submit',
      `wait ${H1} ${t('en', 'account.accountTitle')}`,
    ]);
    expect(recovering.slice(recovering.indexOf('goto /sign-up', 1))).toEqual([
      'goto /sign-up',
      `wait ${SIGNED_IN} ${t('en', 'account.signedInFirst')}`,
      'goto /recover',
      `wait ${SIGNED_IN} ${t('en', 'account.signedInFirst')}`,
      'tap #signed-in-sign-out',
      `type #email-address ${typed(recovering)}`,
      'tap #email-submit',
      `wait #email-answer ${t('en', 'account.sent')}`,
      'type #email-code 222222',
      'tap #code-submit',
      'goto /sign-in',
      ...firstStep('333333', typed(recovering)),
      'tap #use-recovery-code',
      'type #signin-recovery-code AB12-CD34-EF56-GH78',
      'tap #signin-recovery-submit',
      `wait #signin-answer ${t('en', 'account.codesLeftAfterSignIn').replace('{count}', '9')}`,
      'tap #signin-continue a',
      `wait ${H1} ${t('en', 'account.accountTitle')}`,
      'tap #recovery-cancel',
    ]);
    expect(suspended.slice(suspended.indexOf('goto /sign-in'))).toEqual([
      'goto /sign-in',
      ...firstStep('333333', typed(suspended)),
      'tap #use-recovery-code',
      'type #signin-recovery-code BLK3-CD34-EF56-GH78',
      'tap #signin-recovery-submit',
      `wait #signin-answer ${t('en', 'account.memberBlocked')}`,
      'tap #signin-appeal a',
      `wait ${H1} ${t('en', 'support.appealTitle')}`,
    ]);
    // Read once for each sign-up, then twice for each later code (the stale mail, then the new one): 3, 5 and 5.
    expect(mailbox.waitForAnyMail).toHaveBeenCalledTimes(13);
    // The app's first step and second step, through DEV's password; then ShyDesk's suspension of that member.
    expect(sent.map(({ url }) => url)).toEqual([
      'https://dev.example/api/app/email/start',
      'https://dev.example/api/app/email/verify',
      'https://dev.example/api/app/sign-in/recovery-code',
      'https://dev.example/api/shydesk/callback',
    ]);
    // shyden-labs/ShyTalk#314: DEV's door takes the run's machine pass in its header; no site password is sent.
    for (const { init } of sent.slice(0, 3)) {
      expect(new Headers(init.headers).get('x-dev-pass')).toBe('the-dev-pass');
      expect(new Headers(init.headers).get('authorization')).toBeNull();
    }
    expect(JSON.parse(sent[0]?.init.body as string)).toEqual({ email: typed(suspended), purpose: 'sign-in' });
    expect(JSON.parse(sent[1]?.init.body as string)).toEqual({ email: typed(suspended), purpose: 'sign-in', code: '222222' });
    expect(JSON.parse(sent[2]?.init.body as string)).toEqual({ challenge: 'c-iphone', code: 'APP2-CD34-EF56-GH78' });
    const suspension = JSON.parse(sent[3]?.init.body as string) as { subject_user_id: string };
    expect(suspension.subject_user_id).toBe('u-iphone');
    expect(new Headers(sent[3]?.init.headers).get('shydesk-signature')).toMatch(/^v1=[0-9a-f]{64}$/u);
  });

  it('waits for the authenticator key, which the page shows once its setup fetch answers (1.1 s on the iPhone Air, 2026-11-14)', async () => {
    let tappedAt: number | undefined;
    const KEY = '[data-testid="totp-secret"]';
    const { page } = accountPages({ shown: (selector) => selector !== KEY || (tappedAt !== undefined && Date.now() - tappedAt >= 1_000) });
    const tap = page.tap.bind(page);
    page.tap = (selector) => {
      if (selector === '#setup-authenticator') tappedAt = Date.now();
      return tap(selector);
    };
    const check = countingCheck();
    await run(page, check);
    expect(check.count).toBe(72);
  });

  it('waits for the recovery codes, which show once the confirm answers: their hidden heading already holds its text', async () => {
    let confirmedAt: number | undefined;
    const { page } = accountPages({
      count: (selector) => (selector === CODES ? (confirmedAt !== undefined && Date.now() - confirmedAt >= 1_000 ? 10 : 0) : undefined),
    });
    const tap = page.tap.bind(page);
    page.tap = (selector) => {
      if (selector === '#totp-confirm') confirmedAt = Date.now();
      return tap(selector);
    };
    const check = countingCheck();
    await run(page, check);
    expect(check.count).toBe(72);
  });

  it('waits for the authenticator to read On, which the account page fills in after its heading shows (#190 run 8)', async () => {
    const { page, steps } = accountPages();
    const text = page.text.bind(page);
    page.text = (selector) => (selector === '[data-testid="method-authenticator"]' ? Promise.resolve('') : text(selector));
    const check = countingCheck();
    await run(page, check);
    expect(check.count).toBe(72);
    expect(steps).toContain(`wait [data-testid="method-authenticator"] ${t('en', 'account.authenticatorOn')}`);
  });

  it('waits for the signed-in device, which the account page lists after its methods (#190 run 11: read 0)', async () => {
    let onAt: number | undefined;
    const { page } = accountPages({
      count: (selector) => (selector === DEVICES ? (onAt !== undefined && Date.now() - onAt >= 1_000 ? 1 : 0) : undefined),
    });
    const wait = page.waitForText.bind(page);
    page.waitForText = (selector, text) => {
      if (selector === '[data-testid="method-authenticator"]') onAt = Date.now();
      return wait(selector, text);
    };
    const check = countingCheck();
    await run(page, check);
    expect(check.count).toBe(72);
  });

  it('fails naming the count when no recovery codes show within 15 s', async () => {
    let confirmedAt: number | undefined;
    const { page } = accountPages({
      count: (selector) => (selector === CODES ? (confirmedAt !== undefined && Date.now() - confirmedAt > 15_000 ? 10 : 0) : undefined),
    });
    const tap = page.tap.bind(page);
    page.tap = (selector) => {
      if (selector === '#totp-confirm') confirmedAt = Date.now();
      return tap(selector);
    };
    await expect(run(page)).rejects.toThrow('ten recovery codes, not 0');
  });

  it('fails naming the key when the authenticator key is not shown within 15 s', async () => {
    let tappedAt: number | undefined;
    const KEY = '[data-testid="totp-secret"]';
    const { page } = accountPages({ shown: (selector) => selector !== KEY || (tappedAt !== undefined && Date.now() - tappedAt > 15_000) });
    const tap = page.tap.bind(page);
    page.tap = (selector) => {
      if (selector === '#setup-authenticator') tappedAt = Date.now();
      return tap(selector);
    };
    await expect(run(page)).rejects.toThrow('no visible authenticator key');
  });

  it('fails naming the key when the authenticator key is not shown', async () => {
    const { page } = accountPages({ shown: (selector) => selector !== '[data-testid="totp-secret"]' });
    await expect(run(page)).rejects.toThrow('no visible authenticator key');
  });

  it('fails naming the count when there are not ten recovery codes', async () => {
    const { page } = accountPages({ count: (selector) => (selector === CODES ? 9 : undefined) });
    await expect(run(page)).rejects.toThrow('ten recovery codes, not 9');
  });

  it('fails when the first recovery code is not four groups of four Crockford letters', async () => {
    const { page } = accountPages({ firstCode: 'AB12-CD34-EF56-GH7U' });
    await expect(run(page)).rejects.toThrow('AB12-CD34-EF56-GH7U');
  });

  it('fails naming the count when the account page lists another number of devices than this one', async () => {
    const { page } = accountPages({ count: (selector) => (selector === DEVICES ? 2 : undefined) });
    await expect(run(page)).rejects.toThrow('one signed-in device, not 2');
  });

  it('fails naming the answer when the sent answer is not shown', async () => {
    const { page } = accountPages({ shown: (selector) => selector !== '#email-answer' });
    await expect(run(page)).rejects.toThrow('no visible answer');
  });

  it('fails when a notice shows before any recovery started', async () => {
    const { page } = accountPages({ notice: () => true });
    await expect(run(page)).rejects.toThrow('a recovery notice before any recovery started');
  });

  it('fails naming the notice when it never shows', async () => {
    const { page } = accountPages({ notice: () => false });
    await expect(run(page)).rejects.toThrow('waited 60 s for the recovery notice');
  });

  it('fails naming the recovery-started answer when the page never shows it', async () => {
    const { page } = accountPages({ answerText: t('en', 'account.sent') });
    await expect(run(page)).rejects.toThrow('waited 60 s for the recovery-started answer');
  });

  it('fails when the notice says something else', async () => {
    const { page } = accountPages({ noticeText: 'Something else' });
    await expect(run(page)).rejects.toThrow('Something else');
  });

  it('fails naming E2E_DEV_PASS when the phone run gives DEV none, asking nothing of DEV (shyden-labs/ShyTalk#314)', async () => {
    vi.stubEnv('E2E_DEV_PASS', undefined);
    const { page } = accountPages();
    await expect(run(page)).rejects.toThrow('E2E_DEV_PASS is unset');
    expect(sent).toEqual([]);
  });

  it('sends no DEV pass to TEST, which has no DEV door (shyden-labs/ShyTalk#314)', async () => {
    vi.stubEnv('SITE_ENVIRONMENT', 'test');
    vi.stubEnv('E2E_DEV_PASS', undefined);
    const { page } = accountPages();
    await run(page);
    expect(new Headers(sent[0]?.init.headers).has('x-dev-pass')).toBe(false);
    expect(new Headers(sent[0]?.init.headers).has('authorization')).toBe(false);
  });

  it.each([
    ['the app sign-in', '/api/app/sign-in/recovery-code'],
    ['the suspension', '/api/shydesk/callback'],
  ])('fails when %s is refused (#343)', async (_name, path) => {
    vi.stubGlobal('fetch', (url: URL) =>
      Promise.resolve(String(url).endsWith(path) ? Response.json({ error: 'refused' }, { status: 401 }) : appAnswer(String(url))),
    );
    const { page, steps } = accountPages();
    await expect(run(page)).rejects.toThrow(/401/u);
    expect(steps).not.toContain('tap #signin-appeal a');
  });

  it('fails naming the notice when it stays after the cancel', async () => {
    let shown = false;
    const { page } = accountPages({ notice: (pending) => (shown ||= pending) });
    await expect(run(page)).rejects.toThrow('waited 60 s for the recovery notice to hide');
  });

  it('waits for the sign-up form, which shows once the page has asked whether it is signed in (#213: 0 typed on both phones, 2026-11-16)', async () => {
    let visitedAt: number | undefined;
    const ready = () => visitedAt !== undefined && Date.now() - visitedAt >= 1_000;
    const { page, steps } = accountPages({ shown: (selector) => selector !== '#email-address' || ready() });
    const goto = page.goto.bind(page);
    page.goto = (path) => {
      if (path === '/sign-up' && visitedAt === undefined) visitedAt = Date.now();
      return goto(path);
    };
    const type = page.type.bind(page);
    let typedWhileHidden = false;
    page.type = (selector, text) => {
      if (selector === '#email-address' && visitedAt !== undefined && !ready()) typedWhileHidden = true;
      return type(selector, text);
    };
    const check = countingCheck();
    await run(page, check);
    expect(typedWhileHidden).toBe(false);
    expect(steps).toContain('type #email-address box+iphone-air-1700000000000@mail.test');
    expect(check.count).toBe(72);
  });

  it('waits for the signed-in line, which shows once the page has asked whether it is signed in (#213 run 4: read hidden on the recovery page)', async () => {
    let visitedAt = 0;
    const { page } = accountPages({ shown: (selector) => selector !== SIGNED_IN || Date.now() - visitedAt >= 1_000 });
    const goto = page.goto.bind(page);
    page.goto = (path) => {
      visitedAt = Date.now();
      return goto(path);
    };
    const check = countingCheck();
    await run(page, check);
    expect(check.count).toBe(72);
  });

  it('fails naming the page when its signed-in line never shows', async () => {
    const { page } = accountPages({ shown: (selector) => selector !== SIGNED_IN });
    await expect(run(page)).rejects.toThrow('no visible signed-in line on the sign-up page');
  });

  it('fails naming the sign-up form when it never shows', async () => {
    const { page } = accountPages({ shown: (selector) => selector !== '#email-address' });
    await expect(run(page)).rejects.toThrow('no visible sign-up form');
  });

  // Joining without a second step (shyden-labs/ShyTalk#677 AC7): it shares this journey's pages and mailbox.
  it('joins with the mailed code, skips the second step, and signs back in with a code alone, as many checks as its twin on CI', async () => {
    const skip = IPHONE_CASES.find(
      ({ title }) => title === 'joining with the mailed code and skipping the second step, then signing back in with a code alone',
    );
    if (skip === undefined) throw new Error('no skip journey');
    const { page, steps } = accountPages();
    const check = countingCheck();
    const state = { settled: false };
    const running = skip.run(page, check).finally(() => {
      state.settled = true;
    });
    running.catch(() => undefined);
    for (let second = 0; second < 130 && !state.settled; second += 1) await vi.advanceTimersByTimeAsync(1_000);
    await running;
    // Its twin on CI runs 10: the form, the sent and confirmed answers, axe in light and dark with the second step
    // offered, the account page and its authenticator Off, the first step's 2, and the account page again.
    expect(check.count).toBe(10);
    const address = 'box+iphone-air-skip-1700000000000@mail.test';
    expect(steps).toEqual([
      'goto /sign-up',
      `type #email-address ${address}`,
      'tap #terms-accept',
      'tap #email-submit',
      `wait #email-answer ${t('en', 'account.sent')}`,
      'type #email-code 111111',
      'tap #code-submit',
      `wait #email-answer ${t('en', 'account.signUpConfirmed')}`,
      'tap #skip-second-step',
      `wait ${H1} ${t('en', 'account.accountTitle')}`,
      `wait [data-testid="method-authenticator"] ${t('en', 'account.authenticatorOff')}`,
      'tap #sign-out',
      `wait ${H1} ${t('en', 'account.signInTitle')}`,
      `type #signin-email ${address}`,
      'tap #signin-send',
      `wait #signin-answer ${t('en', 'account.sent')}`,
      'type #signin-email-code 222222',
      'tap #signin-code-submit',
      `wait ${H1} ${t('en', 'account.accountTitle')}`,
    ]);
  });

  it('fails naming the sign-in code mail when it never replaces the sign-up one', async () => {
    mailbox.waitForAnyMail.mockReset();
    mailbox.waitForAnyMail.mockResolvedValue(mailNumbered(1));
    const { page } = accountPages();
    await expect(run(page)).rejects.toThrow('waited 120 s for the sign-in code mail');
  });

  it('fails naming the recovery mail when it never replaces the sign-up one', async () => {
    const { page, steps } = accountPages();
    const recovering = (): boolean => steps.slice(steps.lastIndexOf('fresh start') + 1).includes('goto /recover');
    mailbox.waitForAnyMail.mockReset();
    // In the recovery journey, mail stops after the sign-up code: the recovery's never comes.
    mailbox.waitForAnyMail.mockImplementation(() => Promise.resolve(recovering() && mail.sends >= 2 ? mailNumbered(1) : newestMail()));
    await expect(run(page)).rejects.toThrow('waited 120 s for the recovery code mail');
  });

  it('waits as long as the mail reader for the recovery code: real mail took 48 s (shyden-labs/ShyTalk#185)', async () => {
    const { page, steps } = accountPages();
    const recovering = (): boolean => steps.slice(steps.lastIndexOf('fresh start') + 1).includes('goto /recover');
    mailbox.waitForAnyMail.mockReset();
    // The recovery's mail, its journey's second, comes 90 s after it was asked for.
    mailbox.waitForAnyMail.mockImplementation(() =>
      Promise.resolve(recovering() && mail.sends === 2 && Date.now() - mail.sentAt < 90_000 ? mailNumbered(1) : newestMail()),
    );
    await run(page);
    expect(steps).toContain('type #email-code 222222');
  });
});

describe('the iPhone recovery pages', () => {
  const TITLE = 'asking to recover shows the code step, and a cancel link answers on its press';
  const recovery = () => {
    const found = IPHONE_CASES.find(({ title }) => title === TITLE);
    if (found === undefined) throw new Error(`no case titled ${TITLE}`);
    return found;
  };

  /** Safari on the recovery pages as they should be: the code field after a start, the cancel answer after its tap. */
  function recoveryPages(overrides: Partial<SafariPage> = {}) {
    const steps: string[] = [];
    let tapped = '';
    const page = safari('en', {
      goto: (path) => (steps.push(`goto ${path}`), Promise.resolve(200)),
      type: (selector, text) => (steps.push(`type ${selector} ${text}`), Promise.resolve()),
      tap: (selector) => ((tapped = selector), steps.push(`tap ${selector}`), Promise.resolve()),
      waitForText: (selector, text) => (steps.push(`wait ${selector} ${text}`), Promise.resolve()),
      isVisible: (selector) =>
        Promise.resolve(
          selector === '#email-address' ||
            (selector === '#email-code' ? tapped === '#email-submit' : selector === '#cancel-answer' && tapped === '#cancel-button'),
        ),
      ...overrides,
    });
    return { page, steps };
  }

  beforeEach(() => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('starts a recovery, sees the code step, and sees the cancel page answer only once its button is tapped, as many checks as its twin on CI', async () => {
    const { page, steps } = recoveryPages();
    const check = countingCheck();
    await recovery().run(page, check);
    expect(steps).toEqual([
      'goto /recover',
      'type #email-address box+iphone-air-recover-1700000000000@mail.test',
      'tap #email-submit',
      `wait #email-answer ${t('en', 'account.sent')}`,
      'goto /recover/cancel/#not-a-real-token',
      'tap #cancel-button',
      `wait #cancel-answer ${t('en', 'account.cancelled')}`,
    ]);
    // Its twin on CI runs 6: 4 (shyden-labs/ShyTalk#180 AC7), the form showing before it is typed in (#213) and no terms
    // box on a recovery (#142).
    expect(check.count).toBe(6);
  });

  it('waits for the recovery form, which shows once the page has asked whether it is signed in (#213)', async () => {
    let looks = 0;
    let typedWhileHidden = false;
    const { page } = recoveryPages();
    const isVisible = page.isVisible.bind(page);
    page.isVisible = (selector) => (selector === '#email-address' ? Promise.resolve(++looks > 2) : isVisible(selector));
    const type = page.type.bind(page);
    page.type = (selector, text) => {
      if (selector === '#email-address' && looks <= 2) typedWhileHidden = true;
      return type(selector, text);
    };
    // The quarter-second looks pass on fake time, so the test waits on none (shyden-labs/ShyTalk#264: 504 ms on the real clock).
    vi.useFakeTimers({ now: 1700000000000 });
    try {
      const running = recovery().run(page, countingCheck());
      await vi.runAllTimersAsync();
      await running;
    } finally {
      vi.useRealTimers();
    }
    expect(typedWhileHidden).toBe(false);
    expect(looks).toBeGreaterThan(2);
  });

  it('fails naming the recovery form when it never shows', async () => {
    let now = 1700000000000;
    vi.spyOn(Date, 'now').mockImplementation(() => (now += 16_000));
    const { page } = recoveryPages({ isVisible: () => Promise.resolve(false) });
    await expect(recovery().run(page)).rejects.toThrow('no visible recovery form');
  });

  it('fails naming the code field when it never shows', async () => {
    const { page } = recoveryPages({ isVisible: (selector) => Promise.resolve(selector === '#email-address') });
    await expect(recovery().run(page)).rejects.toThrow('no code field after the start');
  });

  it('fails when the cancel page answers before its button is tapped', async () => {
    const { page } = recoveryPages({ isVisible: () => Promise.resolve(true) });
    await expect(recovery().run(page)).rejects.toThrow('the cancel page answered before its button was tapped');
  });
});

describe('the English-only note on a legal page (shyden-labs/ShyTalk#190)', () => {
  const NOTE = '[data-english-only="th"]';
  const home = () => {
    const found = IPHONE_CASES.find(({ title }) => title.startsWith('th: the home page answers'));
    if (found === undefined) throw new Error('no th home case');
    return found;
  };
  /** Safari on th's pages, the note shown `afterMs` after each legal-link tap, as the page's own script reveals it. */
  function delayedNote(afterMs: number): SafariPage {
    let tappedAt: number | undefined;
    const page = safari('th', {
      isVisible: (selector) =>
        Promise.resolve(
          selector === NOTE ? tappedAt !== undefined && Date.now() - tappedAt >= afterMs : selector !== '[data-english-only]:not([hidden])',
        ),
    });
    const tap = page.tap.bind(page);
    page.tap = (selector) => {
      tappedAt = Date.now();
      return tap(selector);
    };
    page.goto = (path) => {
      tappedAt = undefined;
      return Promise.resolve(path.endsWith('/no-such-page') ? 404 : 200);
    };
    return page;
  }
  async function run(page: SafariPage, check = countingCheck()): Promise<void> {
    const state = { settled: false };
    const running = home()
      .run(page, check)
      .finally(() => {
        state.settled = true;
      });
    running.catch(() => undefined);
    for (let step = 0; step < 400 && !state.settled; step += 1) await vi.advanceTimersByTimeAsync(250);
    await running;
  }
  beforeEach(() => {
    vi.useFakeTimers({ now: 1700000000000 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('waits for the note the page reveals after it loads, as Playwright’s toBeVisible() waits', async () => {
    const check = countingCheck();
    await run(delayedNote(1_000), check);
    // 68 with the home page's look in both modes (shyden-labs/ShyTalk#586) and the acceptance line on the privacy page (#142).
    expect(check.count).toBe(68);
  });

  it('fails naming the note when it is not shown within 15 s', async () => {
    await expect(run(delayedNote(15_001))).rejects.toThrow('no visible note');
  });
});

describe('the iPhone holding-page cases (shyden-labs/ShyTalk#261, #273)', () => {
  const holding = IPHONE_CASES.filter(({ title }) => kind(title).startsWith('the holding page')).map((c) => [c.title, c] as const);
  const localeOf = (title: string): Locale => LOCALE[langOf(title)] ?? 'en';

  it('holds one in every language', () => {
    expect(holding.map(([title]) => langOf(title))).toEqual(Object.keys(LOCALE));
  });

  it.each(holding)('%s: opens the holding page, and again for its roadmap link', async (title, c) => {
    const page = safari(langOf(title));
    await c.run(page);
    // Opened, then in dark mode and back in light for its look (shyden-labs/ShyTalk#586), then again for the press on its
    // roadmap link (shyden-labs/ShyTalk#407).
    expect(page.visited).toEqual(Array.from({ length: 4 }, () => `${PREFIX[langOf(title)] ?? '?'}/holding`));
  });

  it.each(holding)('%s: fails on anything but 200', async (title, c) => {
    await expect(c.run(safari(langOf(title), { goto: () => Promise.resolve(404) }))).rejects.toThrow();
  });

  it.each(holding)('%s: fails when the language menu does not open, or its pick leads elsewhere', async (title, c) => {
    const locale = localeOf(title);
    await expect(c.run(safari(langOf(title), { menuLive: () => Promise.resolve(wantedLive(locale, 420, false)) }))).rejects.toThrow(
      'the menu, opened by a tap',
    );
    // The address is looked at every quarter second up to 15 s: the clock is stood in, so the wait takes no time.
    vi.useFakeTimers({ now: 1700000000000 });
    try {
      const state = { settled: false };
      const running = c.run(safari(langOf(title), { url: () => Promise.resolve(`${DEV}/elsewhere/`) })).finally(() => {
        state.settled = true;
      });
      running.catch(() => undefined);
      for (let step = 0; step < 100 && !state.settled; step += 1) await vi.advanceTimersByTimeAsync(250);
      await expect(running).rejects.toThrow("the picked language's page");
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(holding)('%s: fails naming a line that is hidden or holds other words', async (title, c) => {
    await expect(c.run(safari(langOf(title), { isVisible: (selector) => Promise.resolve(selector !== 'p.badge') }))).rejects.toThrow(
      'p.badge',
    );
    await expect(
      c.run(
        safari(langOf(title), {
          text: (selector) => Promise.resolve(selector === 'p.tagline' ? 'other words' : selectorText(localeOf(title), selector, true)),
        }),
      ),
    ).rejects.toThrow();
    await expect(
      c.run(
        safari(langOf(title), {
          text: (selector) => Promise.resolve(selector === 'h1 span' ? 'Shy' : selectorText(localeOf(title), selector, true)),
        }),
      ),
    ).rejects.toThrow();
  });

  it.each(holding)('%s: fails when a hello is missing, moved or translated', async (title, c) => {
    const hellos: string[][] = HELLOS.map(({ lang, word }) => [lang, word]);
    for (const wrong of [hellos.slice(1), hellos.toReversed(), hellos.map(([lang = '']) => [lang, 'hello'])]) {
      await expect(
        c.run(safari(langOf(title), { rows: (selector) => Promise.resolve(selector === 'ul.hellos > li' ? wrong : []) })),
      ).rejects.toThrow();
    }
  });

  it.each(holding)(
    '%s: fails when the look is wrong: motion against the setting, a missing font, or a page wider than a phone',
    async (title, c) => {
      const phone = wantedFacts(420, false);
      for (const wrong of [
        { ...wantedFacts(420, true), moving: ['hello'] },
        { ...phone, fonts: { ...phone.fonts, '800 18px "Noto Sans Thai"': false } },
        { ...phone, fits: false },
        { ...phone, iconLoaded: false },
        wantedFacts(700, false),
      ]) {
        await expect(c.run(safari(langOf(title), { holdingFacts: () => Promise.resolve(wrong) }))).rejects.toThrow();
      }
    },
  );

  it.each(holding)('%s: fails on an axe violation or a CSP refusal', async (title, c) => {
    await expect(c.run(safari(langOf(title), { axeViolations: () => Promise.resolve(['region: 1']) }))).rejects.toThrow();
    await expect(c.run(safari(langOf(title), { cspRefusals: () => Promise.resolve(['refused']) }))).rejects.toThrow();
  });
});

describe('the iPhone link-preview cases (shyden-labs/ShyTalk#198)', () => {
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const previews = IPHONE_CASES.filter(({ title }) => kind(title).startsWith('every page carries its link preview')).map(
    (c) => [c.title, c] as const,
  );

  it('holds one in every language', () => {
    expect(previews.map(([title]) => langOf(title))).toEqual(Object.keys(LOCALE));
  });

  it.each(previews)('%s: opens the home page once and reads every page this language builds from it', async (title, c) => {
    const lang = langOf(title);
    const asked: string[] = [];
    const page = safari(lang, {
      previewFacts: (path) => {
        asked.push(path);
        return Promise.resolve(wantedPreview(DEV, LOCALE[lang] ?? 'en', lang, path, 'A title'));
      },
    });
    await c.run(page);
    expect(page.visited).toEqual([`${PREFIX[lang] ?? '?'}/`]);
    expect(asked).toEqual(sitePages(PAGE_FILES, LOCALE[lang] ?? 'en').map((file) => pageUrl('', pagePath(file))));
  });

  it.each(previews)('%s: fails naming each page whose preview is wrong, after checking every page', async (title, c) => {
    const lang = langOf(title);
    const locale = LOCALE[lang] ?? 'en';
    const [first, , third] = sitePages(PAGE_FILES, locale).map((file) => pageUrl('', pagePath(file)));
    const asked: string[] = [];
    const page = safari(lang, {
      previewFacts: (path) => {
        asked.push(path);
        const facts = wantedPreview(DEV, locale, lang, path, 'A title');
        if (path === first) facts.tags['og:image:alt'] = null;
        if (path === third) facts.picture.manyColours = false;
        return Promise.resolve(facts);
      },
    });
    const failure = await c.run(page).catch((error: unknown) => (error as Error).message);
    expect(failure).toContain(`${String(first)}: the link preview`);
    expect(failure).toContain(`${String(third)}: the link preview`);
    expect(asked).toHaveLength(sitePages(PAGE_FILES, locale).length);
  });

  it.each(previews)('%s: fails naming a page with no title', async (title, c) => {
    const lang = langOf(title);
    const page = safari(lang, {
      previewFacts: (path) => Promise.resolve(wantedPreview(DEV, LOCALE[lang] ?? 'en', lang, path, '')),
    });
    await expect(c.run(page)).rejects.toThrow(`${PREFIX[lang] ?? '?'}/: no title`);
  });

  it.each(previews)('%s: fails naming why when the run names no environment', async (title, c) => {
    vi.stubEnv('SITE_ENVIRONMENT', '');
    await expect(c.run(safari(langOf(title)))).rejects.toThrow('SITE_ENVIRONMENT is unset');
  });
});

describe('the ticket page (shyden-labs/ShyTalk#37 AC1)', () => {
  const ticket = IPHONE_CASES.find(({ title }) => title.startsWith('the ticket page opens the ticket view'));
  const TOKEN_ADDRESS = `${TICKET_PATH}#t=${E2E_TICKET_TOKEN}`;

  it('is in the suite once', () => {
    expect(IPHONE_CASES.filter(({ title }) => title.startsWith('the ticket page opens the ticket view'))).toHaveLength(1);
  });

  it('passes on the site as it should be, running the 14 checks its twin runs on CI', async () => {
    const page = safari('en');
    const check = countingCheck();
    await expect(ticket?.run(page, check)).resolves.toBeUndefined();
    expect(page.visited).toEqual([TOKEN_ADDRESS]);
    expect(check.count).toBe(14);
  });

  it('reads a page language the site does not have as English, the language-free page staying where it is', async () => {
    const page = safari('fr');
    const check = countingCheck();
    await expect(ticket?.run(page, check)).resolves.toBeUndefined();
    expect(check.count).toBe(14);
  });

  it('fails naming the address when the page loses the emailed token', async () => {
    const page = safari('en', { url: () => Promise.resolve(`${DEV}${TICKET_PATH}`) });
    await expect(ticket?.run(page)).rejects.toThrow(TICKET_PATH);
  });

  it('fails when the page shows one language but sits at another language’s address', async () => {
    const page = safari('th', { url: () => Promise.resolve(`${DEV}${TOKEN_ADDRESS}`) });
    await expect(ticket?.run(page)).rejects.toThrow(`/th${TICKET_PATH}`);
  });

  // shyden-labs/ShyTalk#352: the menu keeps the token, and English picked stays English.
  it('fails naming it when the menu drops the token', async () => {
    const page = safari('en');
    const shown = page.url.bind(page);
    // The address loses its fragment only on the language picked from the menu.
    page.url = async () => {
      const address = await shown();
      return address.includes('/id/') ? (address.split('#')[0] ?? '') : address;
    };
    // The quarter-second looks pass on fake time, up to the ceiling, so the test waits on none.
    vi.useFakeTimers({ now: 1700000000000 });
    try {
      const running = ticket?.run(page).catch((error: unknown) => error as Error);
      await vi.runAllTimersAsync();
      expect((await running)?.message).toContain('another language keeps the token');
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails naming it when English picked moves to the browser’s language', async () => {
    const page = safari('en');
    const counted = page.count.bind(page);
    page.count = (selector) => (selector === 'shydesk-support[data-language-kept]' ? Promise.resolve(0) : counted(selector));
    vi.useFakeTimers({ now: 1700000000000 });
    try {
      const running = ticket?.run(page).catch((error: unknown) => error as Error);
      await vi.runAllTimersAsync();
      expect((await running)?.message).toContain('the page stays on English');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the appeal page (shyden-labs/ShyTalk#310 AC4)', () => {
  const title = 'the appeal page opens the appeal view in the browser’s language, keeping the notice’s token';
  const appeal = IPHONE_CASES.find((c) => c.title.startsWith(title));
  const TOKEN_ADDRESS = `${APPEAL_PATH}#appeal=${E2E_APPEAL_TOKEN}`;
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('is in the suite once', () => {
    expect(IPHONE_CASES.filter((c) => c.title.startsWith(title))).toHaveLength(1);
  });

  it('passes on the site as it should be, running the 17 checks its twin runs on CI', async () => {
    const page = safari('en');
    const check = countingCheck();
    await expect(appeal?.run(page, check)).resolves.toBeUndefined();
    expect(page.visited).toEqual([TOKEN_ADDRESS]);
    expect(check.count).toBe(17);
  });

  it('reads a page language the site does not have as English, the language-free page staying where it is', async () => {
    const page = safari('fr');
    const check = countingCheck();
    await expect(appeal?.run(page, check)).resolves.toBeUndefined();
    expect(check.count).toBe(17);
  });

  it('fails naming the address when the page loses the notice’s token', async () => {
    const page = safari('en', { url: () => Promise.resolve(`${DEV}${APPEAL_PATH}`) });
    await expect(appeal?.run(page)).rejects.toThrow(APPEAL_PATH);
  });

  it('fails when the page shows one language but sits at another language’s address', async () => {
    const page = safari('th', { url: () => Promise.resolve(`${DEV}${TOKEN_ADDRESS}`) });
    await expect(appeal?.run(page)).rejects.toThrow(`/th${APPEAL_PATH}`);
  });

  it('fails when a second line stands above the form', async () => {
    const page = safari('en', { count: (selector) => Promise.resolve(selector === '[data-line]' ? 2 : 1) });
    await expect(appeal?.run(page)).rejects.toThrow('2 !== 1');
  });

  it('fails naming the line when an appeal line is not visible', async () => {
    const page = safari('en', { isVisible: (selector) => Promise.resolve(selector !== '[data-line="appealIntro"]') });
    await expect(appeal?.run(page)).rejects.toThrow('appealIntro is not visible');
  });

  it('fails when the page embeds a view other than the appeal view', async () => {
    const page = safari('en', { count: () => Promise.resolve(0) });
    await expect(appeal?.run(page)).rejects.toThrow();
  });
});

describe('the iPhone copy of the roadmap page (shyden-labs/ShyTalk#321 AC3)', () => {
  /** Each language's roadmap case, by language, so every test runs (and fails) even before a case exists. */
  const roadmap = Object.keys(LOCALE).map((lang) => {
    const found = cases('the roadmap page shows the board at once').find(({ title }) => langOf(title) === lang);
    const missing = { title: `${lang}: (no roadmap case)`, run: () => Promise.reject(new Error(`no ${lang} roadmap case`)) };
    return [lang, found ?? missing] as const;
  });

  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('holds the roadmap case in every language', () => {
    expect(cases('the roadmap page shows the board at once').map(({ title }) => langOf(title))).toEqual([
      'en',
      'id',
      'th',
      'vi',
      'zh-Hans',
    ]);
  });

  it.each(roadmap)('%s roadmap: opens the roadmap at its own address', async (lang, c) => {
    const page = safari(lang);
    await c.run(page);
    // Then once more in dark mode for its look (shyden-labs/ShyTalk#586).
    expect(page.visited).toEqual([`${PREFIX[lang] ?? '?'}/roadmap`, `${PREFIX[lang] ?? '?'}/roadmap`]);
  });

  it.each(roadmap)('%s roadmap: fails naming the milestones whose button does not say its state', async (lang, c) => {
    const locale = LOCALE[lang] ?? 'en';
    const page = safari(lang, { roadmapFacts: () => Promise.resolve(roadmapFacts(locale, { labels: ['Groundwork'] })) });
    await expect(c.run(page)).rejects.toThrow('Groundwork');
  });

  it.each(roadmap)('%s roadmap: fails when a press does not open the panel', async (lang, c) => {
    const page = safari(lang, { isVisible: () => Promise.resolve(false) });
    await expect(c.run(page)).rejects.toThrow('the panel did not open');
  });

  it.each(roadmap)('%s roadmap: fails when the panel will not shut', async (lang, c) => {
    const page = safari(lang, { isVisible: (selector) => Promise.resolve(selector === ROADMAP_PANEL || selector === ROADMAP_H1) });
    await expect(c.run(page)).rejects.toThrow('the panel did not shut');
  });

  // #408: the bar's value and its percent inside it follow the words' percent; words with none fail both checks.
  it.each(roadmap)('%s roadmap: fails when the bar disagrees with its words, or its words carry no percent', async (lang, c) => {
    const page = safari(lang);
    const shown = page.text.bind(page);
    const read = page.attribute.bind(page);
    await expect(
      c.run(
        safari(lang, {
          attribute: (selector, name) => (selector === '[role="progressbar"]' ? Promise.resolve('12') : read(selector, name)),
        }),
      ),
    ).rejects.toThrow(/12.*57|57.*12/u);
    await expect(
      c.run(safari(lang, { text: (selector) => (selector === '.bar-words' ? Promise.resolve('no number here') : shown(selector)) })),
    ).rejects.toThrow('none');
  });

  // #408 AC3: in each appearance the percent written in the bar is in sight and is the words' own.
  it.each(roadmap.flatMap(([lang, c]) => (['light', 'dark'] as const).map((style) => [lang, style, c] as const)))(
    '%s roadmap: fails when the bar hides its percent, or shows another, in the %s appearance alone',
    async (lang, style, c) => {
      const percentIn = '[role="progressbar"] .bar-percent';
      const hides = safari(lang);
      const seen = hides.isVisible.bind(hides);
      hides.isVisible = (selector) =>
        selector === percentIn && hides.appearances.at(-1) === style ? Promise.resolve(false) : seen(selector);
      await expect(c.run(hides)).rejects.toThrow(`${style}: the bar's percent is out of sight`);
      const differs = safari(lang);
      const shown = differs.text.bind(differs);
      differs.text = (selector) =>
        selector === percentIn && differs.appearances.at(-1) === style ? Promise.resolve('3%') : shown(selector);
      await expect(c.run(differs)).rejects.toThrow(`${style}: the bar's percent`);
    },
  );

  it.each(roadmap)('%s roadmap: fails when the read time is not worded in the phone’s own zone', async (lang, c) => {
    const locale = LOCALE[lang] ?? 'en';
    const page = safari(lang, { roadmapFacts: () => Promise.resolve(roadmapFacts(locale, { zone: 'UTC' })) });
    // Worded in UTC where the phone is in Jakarta: the error shows both.
    await expect(c.run(page)).rejects.toThrow('UTC');
  });

  it.each(roadmap)(
    '%s roadmap: fails naming the reason when the page’s facts cannot be read, running every other check',
    async (lang, c) => {
      const page = safari(lang, { roadmapFacts: () => Promise.reject(new Error('the facts script threw')) });
      // With no facts, the panel's heading is checked against no label: both failures are named, in order.
      await expect(c.run(page)).rejects.toThrow(/the facts script threw[\s\S]*\(no label\)/);
    },
  );

  it.each(roadmap)('%s roadmap: fails naming no label when the page has no milestone buttons to name', async (lang, c) => {
    const locale = LOCALE[lang] ?? 'en';
    const page = safari(lang, { roadmapFacts: () => Promise.resolve(roadmapFacts(locale, { labels: [] })) });
    await expect(c.run(page)).rejects.toThrow('(no label)');
  });

  it.each(roadmap)('%s roadmap: reads the drawing in the light appearance, then the dark one', async (lang, c) => {
    const page = safari(lang);
    await c.run(page);
    // Then dark for its look, and the iPhone left in light (shyden-labs/ShyTalk#586).
    expect(page.appearances).toEqual(['light', 'dark', 'dark', 'light']);
  });

  it.each(roadmap)('%s roadmap: fails naming what covers a bubble or label, in which mode, running every other check', async (lang, c) => {
    const page = safari(lang, {
      roadmapDrawing: () =>
        Promise.resolve({
          scheme: 'dark',
          covered: ['faint "hallo" over bubble "你好"'],
          seeThrough: ['你好'],
          lowContrast: ['"Launch" 3.10:1'],
        }),
    });
    // Read as dark both times: the light step fails on its mode, and each list is named.
    await expect(c.run(page)).rejects.toThrow(/'light'[\s\S]*faint "hallo" over bubble "你好"[\s\S]*你好[\s\S]*"Launch" 3\.10:1/);
  });

  it.each(roadmap)('%s roadmap: fails naming the reason when the drawing cannot be read', async (lang, c) => {
    const page = safari(lang, { roadmapDrawing: () => Promise.reject(new Error('the drawing script threw')) });
    await expect(c.run(page)).rejects.toThrow('the drawing script threw');
  });

  it.each(roadmap)('%s roadmap: fails when the page does not fit the phone', async (lang, c) => {
    const locale = LOCALE[lang] ?? 'en';
    const page = safari(lang, { roadmapFacts: () => Promise.resolve(roadmapFacts(locale, { fits: false })) });
    await expect(c.run(page)).rejects.toThrow("the page does not fit the phone's width");
  });

  it.each(roadmap)('%s roadmap: fails on a CSP refusal and on an axe violation, running every other check', async (lang, c) => {
    const page = safari(lang, {
      cspRefusals: () => Promise.resolve(['refused']),
      axeViolations: () => Promise.resolve(['label: 1']),
    });
    const check = countingCheck();
    const error = await c.run(page, check).catch((caught: unknown) => caught);
    expect(String(error)).toContain('refused');
    expect(String(error)).toContain('label: 1');
    // 29 since the progress bar's two checks (#408) and the estimated launch line (#409); 33 with its look (#586); 37 with the bar in each mode (#408).
    expect(check.count).toBe(37);
  });
});

describe('the iPhone copy of the live roadmap (shyden-labs/ShyTalk#321 AC3)', () => {
  const TITLE = 'the roadmap page takes a fresh board read on its own, with no reload';
  const live = IPHONE_CASES.find(({ title }) => title === TITLE);
  const SECRET = 'dev-webhook-secret';
  let sent: { url: string; init: RequestInit }[];

  beforeEach(() => {
    vi.useFakeTimers({ now: 1700000000000 });
    vi.stubEnv('PHONE_BASE_URL', 'https://dev.example');
    vi.stubEnv('E2E_ROADMAP_WEBHOOK_SECRET', SECRET);
    sent = [];
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      sent.push({ url: String(url), init });
      return Promise.resolve(Response.json({ state: 'reading' }, { status: 202 }));
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  /** The page's version goes up `after` looks at it, as a fresh read reaching it does. */
  function readingPage(after: number, over: Partial<RoadmapFacts> = {}): SafariPage & { visited: string[] } {
    let looks = 0;
    const page = safari('en');
    let marked = false;
    return {
      ...page,
      markPage: async () => {
        marked = true;
        await page.markPage();
      },
      roadmapFacts: () => {
        looks += 1;
        return Promise.resolve(roadmapFacts('en', { version: looks > after ? 2 : 1, marked, ...over }));
      },
    };
  }

  it('sits after every language’s cases, as its Playwright twin does', () => {
    const at = IPHONE_CASES.findIndex(({ title }) => title === TITLE);
    expect(IPHONE_CASES[at - 1]?.title.startsWith('zh-Hans: the roadmap page')).toBe(true);
  });

  it('opens the roadmap, sends the board’s signed delivery to the site, and sees the fresh read land with no reload', async () => {
    const page = readingPage(3);
    const check = countingCheck();
    const run = live?.run(page, check);
    await vi.advanceTimersByTimeAsync(2000);
    await expect(run).resolves.toBeUndefined();
    expect(page.visited).toEqual(['/roadmap']);
    const { body, headers } = boardDelivery(SECRET);
    expect(sent).toEqual([{ url: 'https://dev.example/hooks/github', init: { method: 'POST', body, headers } }]);
    // Its Playwright twin's six: the socket, the answer's status and words, the fresh read, no reload, the milestones.
    expect(check.count).toBe(6);
  });

  it('fails naming the wait when no fresh read reaches the page within 10 s', async () => {
    const run = live?.run(readingPage(Number.POSITIVE_INFINITY)).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(String(await run)).toContain('no fresh read reached the page within 10 s');
  });

  it('fails when the page was reloaded to show it', async () => {
    const page = readingPage(3);
    const run = live?.run({ ...page, markPage: () => Promise.resolve() }).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await run).toBeInstanceOf(Error);
  });

  it('fails when the socket never opens, waiting no more than 10 s', async () => {
    const run = live?.run(readingPage(3, { socket: 'closed' })).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(10_500);
    expect(String(await run)).toContain('closed');
  });

  it('fails when the site refuses the delivery', async () => {
    vi.stubGlobal('fetch', () => Promise.resolve(Response.json({ error: 'bad_signature' }, { status: 401 })));
    const run = live?.run(readingPage(3)).catch((caught: unknown) => caught);
    await vi.advanceTimersByTimeAsync(2000);
    expect(String(await run)).toContain('401');
  });
});

describe('the iPhone navy-look case on the account page (shyden-labs/ShyTalk#574)', () => {
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const accountCases = IPHONE_CASES.filter(({ title }) => title.includes('the navy brand look') && title.includes('/account/, '));

  it('exists once per language', () => {
    expect(accountCases.map(({ title }) => langOf(title)).sort()).toEqual(Object.keys(LOCALE).sort());
  });

  it.each(accountCases.map((c) => [c.title, c] as const))(
    '%s: judges the look only once the sign-in page it lands on has loaded, in each appearance',
    async (_, c) => {
      const steps: string[] = [];
      const page = safari(langOf(c.title), {
        waitForText: () => {
          steps.push('heading');
          return Promise.resolve();
        },
        waitForLoad: () => {
          steps.push('load');
          return Promise.resolve();
        },
        siteLook: () => {
          steps.push('look');
          return Promise.resolve(BRAND_LOOK);
        },
      });
      await expect(c.run(page, countingCheck())).resolves.toBeUndefined();
      expect(steps).toEqual(['heading', 'load', 'look', 'heading', 'load', 'look']);
    },
  );
});

/**
 * The journeys that check their own page's look (shyden-labs/ShyTalk#586: one journey, all its assertions): each opens
 * its page in dark mode, fails naming the page when the dark look is off-brand, and leaves the iPhone in light mode, as
 * a visitor first finds it.
 */
describe('the iPhone journeys that check their own page look (shyden-labs/ShyTalk#586)', () => {
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const journeys = [
    'the home page answers 200',
    'an unknown page answers 404',
    "the holding page shows ShyTalk's brand",
    'the closed-testing page shows the form',
    'the confirm page passes axe',
    'the support page shows its heading',
    'the roadmap page shows the board at once',
  ].flatMap((start) => cases(start));

  it('covers each journey in every language', () => {
    expect(journeys).toHaveLength(7 * Object.keys(LOCALE).length);
  });

  it.each(journeys.map((c) => [c.title, c] as const))(
    '%s: fails on an off-brand dark look, then leaves the iPhone in light',
    async (_, c) => {
      const page: ReturnType<typeof safari> = safari(langOf(c.title), {
        siteLook: () =>
          Promise.resolve(page.appearances.at(-1) === 'dark' ? { background: 'rgb(255, 255, 255)', font: 'Outfit' } : BRAND_LOOK),
      });
      await expect(c.run(page, countingCheck())).rejects.toThrow(/ dark: the brand look/);
      expect(page.appearances).toContain('dark');
      expect(page.appearances.at(-1)).toBe('light');
    },
  );

  it('leaves the one-page look tests to every page no journey opens', () => {
    const looks = IPHONE_CASES.filter(({ title }) => title.startsWith('en: the navy brand look'));
    const expected = sitePages(PAGE_FILES, 'en')
      .map((file) => pageUrl('', pagePath(file)))
      .filter((path) => !lookedInItsJourney(path, 'en'));
    expect(looks.map(({ title }) => /on (\S+), passing/.exec(title)?.[1])).toEqual(expected);
  });
});

describe('the iPhone private API docs', () => {
  const TITLE = 'the private API docs answer a signed-out visitor with the 404 page, the spec included';
  const docs = () => {
    const found = IPHONE_CASES.find(({ title }) => title === TITLE);
    if (found === undefined) throw new Error(`no case titled ${TITLE}`);
    return found;
  };

  /** Safari on the 404 page: the site's navigation, no Swagger UI. */
  function notFoundPages(overrides: Partial<SafariPage> = {}) {
    const steps: string[] = [];
    const page = safari('en', {
      goto: (path) => (steps.push(`goto ${path}`), Promise.resolve(404)),
      isVisible: (selector) => Promise.resolve(selector === 'nav'),
      count: () => Promise.resolve(0),
      ...overrides,
    });
    return { page, steps };
  }

  let asked: { url: string; init: RequestInit }[] = [];
  const answer = (body: string, status: number, cacheControl: string) => {
    vi.stubGlobal('fetch', (url: URL, init: RequestInit) => {
      asked.push({ url: String(url), init });
      return Promise.resolve(new Response(body, { status, headers: { 'cache-control': cacheControl } }));
    });
  };

  beforeEach(() => {
    asked = [];
    vi.stubEnv('PHONE_BASE_URL', 'https://dev.example');
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
    vi.stubEnv('E2E_DEV_PASS', 'the-dev-pass');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it('finds the 404 page at both addresses and the spec held back, through the DEV door', async () => {
    answer('not found', 404, 'no-store');
    const { page, steps } = notFoundPages();
    const check = countingCheck();
    await docs().run(page, check);
    expect(steps).toEqual(['goto /staff/api-docs/', 'goto /staff/api-docs']);
    expect(asked).toEqual([
      { url: 'https://dev.example/staff/api-docs/openapi.json', init: { headers: { 'x-dev-pass': 'the-dev-pass' } } },
    ]);
    // Its twin on CI makes these 10 checks, and one more that every soft check held.
    expect(check.count).toBe(10);
  });

  it.each([
    ['the page answers 200', { goto: () => Promise.resolve(200) }],
    ['Swagger UI is on the page', { count: () => Promise.resolve(1) }],
    ['the page has no navigation', { isVisible: () => Promise.resolve(false) }],
    ['a page refuses something under its policy', { cspRefusals: () => Promise.resolve(['img-src data:']) }],
  ] as const)('fails when %s', async (_case, broken) => {
    answer('not found', 404, 'no-store');
    const { page } = notFoundPages(broken);
    await expect(docs().run(page, countingCheck())).rejects.toThrow();
  });

  it.each([
    ['answers 200', '{"openapi":"3.1.1"}', 200, 'no-store'],
    ['may be cached', 'not found', 404, 'public, max-age=60'],
    ['carries the spec', '{"openapi":"3.1.1"}', 404, 'no-store'],
  ] as const)('fails when the spec %s', async (_case, body, status, cacheControl) => {
    answer(body, status, cacheControl);
    const { page } = notFoundPages();
    await expect(docs().run(page, countingCheck())).rejects.toThrow();
  });
});

/**
 * Each form field's edge at 3:1 (WCAG 2.2 1.4.11; shyden-labs/ShyTalk#557 AC1), judged beside axe in every look, as the
 * end-to-end suite judges it: a weak field fails naming it, and so does a probe that sampled fewer fields than the page
 * holds, counted apart by the shared selector.
 */
describe("the iPhone look judges each form field's edge (shyden-labs/ShyTalk#557)", () => {
  beforeEach(() => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const looks = IPHONE_CASES.filter(({ title }) => title.includes('the navy brand look'));
  const weak: FieldSample = {
    name: 'input#email',
    shown: true,
    fill: 'rgba(0, 0, 0, 0)',
    border: 'rgb(204, 204, 204)',
    borderWidth: 1,
    surround: 'rgb(255, 255, 255)',
  };
  const holdsOne = (selector: string) => Promise.resolve(selector === FIELD_SELECTOR ? 1 : 0);

  it('has looks to judge', () => {
    expect(looks.length).toBeGreaterThan(0);
  });

  it.each(looks.map((c) => [c.title, c] as const))('%s: fails naming a field whose edge is under 3:1', async (_, c) => {
    const page = safari(langOf(c.title), { fieldColours: () => Promise.resolve([weak]), count: holdsOne });
    await expect(c.run(page, countingCheck())).rejects.toThrow('input#email: 1.61:1, under 3:1');
  });

  it.each(looks.map((c) => [c.title, c] as const))('%s: fails when the probe sampled fewer fields than the page holds', async (_, c) => {
    const page = safari(langOf(c.title), { count: holdsOne });
    await expect(c.run(page, countingCheck())).rejects.toThrow('sampled 0 of the 1 fields the page holds');
  });
});

/**
 * The staff pages signed in (shyden-labs/ShyTalk#692 AC5), as the end-to-end suite checks them: the iPhone signs in as
 * DEV's staff account and as a member who is not staff, each named by the phone run's settings, typing the code its
 * authenticator shows now.
 */
describe('the iPhone staff pages, signed in (shyden-labs/ShyTalk#692)', () => {
  const STAFF_TITLE = 'signed in as staff, the API docs and the floor page pass axe in light and dark mode, every operation opened';
  const MEMBER_TITLE =
    'a signed-in member who is not staff gets the 404 page from the API docs and the not-allowed message on the floor page';
  const named = (title: string) => {
    const found = IPHONE_CASES.find((entry) => entry.title === title);
    if (found === undefined) throw new Error(`no case titled ${title}`);
    return found;
  };
  // RFC 4648 base32 of 20 bytes, as an authenticator app shows a key.
  const STAFF_KEY = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  const MEMBER_KEY = 'MFRGGZDFMZTWQ2LKNNWG23TPOBYXE43U';
  const NOW = Date.UTC(2026, 11, 26, 6, 0, 10);
  const FLOOR_ANSWER = '[data-testid="staff-floor-answer"]';
  const OPERATIONS = ['operations-health-getHealth', 'operations-staff-getMe'];

  /** The case's run, its waits passed on fake time. */
  async function settled(running: Promise<void>): Promise<void> {
    running.catch(() => undefined);
    await vi.runAllTimersAsync();
    return running;
  }

  /** Safari as staff finds the pages: every documented path, one server, each operation opening on its tap. */
  function staffPages(overrides: Partial<SafariPage> = {}) {
    const typed: string[] = [];
    const tapped: string[] = [];
    const page = safari('en', {
      type: (selector, text) => (typed.push(`${selector} ${text}`), Promise.resolve()),
      tap: (selector) => (tapped.push(selector), Promise.resolve()),
      rows: (selector) =>
        Promise.resolve(
          selector === '.opblock-summary-path'
            ? SPEC_PATHS.map((path) => [path, path])
            : selector === '.servers select option'
              ? [[DEV, DEV]]
              : selector === '.opblock'
                ? OPERATIONS.map((id) => [id, ''])
                : [],
        ),
      count: (selector) => Promise.resolve(selector === '.opblock' ? OPERATIONS.length : 0),
      attribute: (selector, name) => Promise.resolve(name === 'aria-expanded' && tapped.includes(selector) ? 'true' : null),
      isVisible: (selector) => Promise.resolve(selector !== '[data-testid="staff-floor-answer"]'),
      ...overrides,
    });
    return { page, typed, tapped };
  }

  beforeEach(() => {
    // The quarter-second looks pass on fake time, so no test waits on a ceiling (shyden-labs/ShyTalk#264).
    vi.useFakeTimers({ now: NOW });
    vi.stubEnv('PHONE_BASE_URL', DEV);
    // Test-mailbox plus addresses: the sign-in code is read by the tag (shyden-labs/ShyTalk#677).
    vi.stubEnv('E2E_STAFF_EMAIL', 'box+staff-phone@mail.test');
    vi.stubEnv('E2E_STAFF_AUTHENTICATOR_KEY', STAFF_KEY);
    vi.stubEnv('E2E_MEMBER_EMAIL', 'box+member-phone@mail.test');
    mailbox.waitForAnyMail.mockReset();
    mailbox.waitForAnyMail.mockImplementation(() => Promise.resolve({ subject: t('en', 'email.codeSubject'), text: '482915' }));
    vi.stubEnv('E2E_MEMBER_AUTHENTICATOR_KEY', MEMBER_KEY);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it('signs in as staff by typing, then opens both pages in light and then dark, tapping every operation', async () => {
    const { page, typed, tapped } = staffPages();
    await settled(named(STAFF_TITLE).run(page, countingCheck()));
    // totpAt stands in for the authenticator here (the mock above): the code typed is the one it made for this key, now.
    expect(typed).toEqual(['#signin-email box+staff-phone@mail.test', '#signin-email-code 482915', '#signin-code 123456']);
    expect(mailbox.waitForAnyMail.mock.calls.map(([tag]) => tag)).toContain('staff-phone');
    expect(vi.mocked(totpAt)).toHaveBeenLastCalledWith(base32(STAFF_KEY), 0);
    expect(page.visited).toEqual(['/sign-in/', '/staff/api-docs/', '/staff/floor', '/staff/api-docs/', '/staff/floor']);
    expect(page.appearances).toEqual(['light', 'dark', 'light']);
    const opened = OPERATIONS.map((id) => `#${id} .opblock-summary-control`);
    expect(tapped).toEqual(['#signin-send', '#signin-code-submit', '#signin-submit', ...opened, ...opened]);
  });

  it.each([
    ['E2E_STAFF_EMAIL', 'E2E_STAFF_EMAIL is unset'],
    ['E2E_STAFF_AUTHENTICATOR_KEY', 'E2E_STAFF_AUTHENTICATOR_KEY is unset'],
  ])('fails naming %s when the phone run does not give it', async (name, message) => {
    vi.stubEnv(name, '');
    await expect(settled(named(STAFF_TITLE).run(staffPages().page, countingCheck()))).rejects.toThrow(message);
  });

  it.each<[string, Partial<SafariPage>]>([
    [
      'a documented path is missing',
      { rows: (selector) => Promise.resolve(selector === '.opblock-summary-path' ? [['/api/health', '']] : []) },
    ],
    ['the docs page is not 200', { goto: () => Promise.resolve(404) }],
    ['an operation stays shut', { attribute: () => Promise.resolve('false') }],
    ['axe finds a violation', { axeViolations: () => Promise.resolve(['color-contrast: 1']) }],
    ['the floor form is hidden', { isVisible: () => Promise.resolve(false) }],
    ['a CSP refusal is logged', { cspRefusals: () => Promise.resolve(['Refused to load the image']) }],
  ])('fails when %s', async (_case, broken) => {
    await expect(settled(named(STAFF_TITLE).run(staffPages(broken).page, countingCheck()))).rejects.toThrow();
  });

  it('fails naming E2E_STAFF_EMAIL when its address has no plus tag to read the sign-in code by, typing nothing', async () => {
    vi.stubEnv('E2E_STAFF_EMAIL', 'staff@mail.test');
    const { page, typed } = staffPages();
    await expect(settled(named(STAFF_TITLE).run(page, countingCheck()))).rejects.toThrow('E2E_STAFF_EMAIL has no plus tag');
    expect(typed).toEqual([]);
  });

  it.each(['E2E_STAFF_EMAIL', 'E2E_STAFF_AUTHENTICATOR_KEY'])(
    'fails naming %s when the phone run leaves it out altogether',
    async (name) => {
      vi.stubEnv(name, undefined);
      await expect(settled(named(STAFF_TITLE).run(staffPages().page, countingCheck()))).rejects.toThrow(`${name} is unset`);
    },
  );

  it('fails when a documented path is shown without its address', async () => {
    const { page } = staffPages();
    const rows = page.rows.bind(page);
    page.rows = (selector, attributes) =>
      selector === '.opblock-summary-path'
        ? Promise.resolve(SPEC_PATHS.map((path, index) => [index === 0 ? null : path, path]))
        : rows(selector, attributes);
    await expect(settled(named(STAFF_TITLE).run(page, countingCheck()))).rejects.toThrow('every documented path');
  });

  it('fails naming an operation shown without its id, tapping nothing for it', async () => {
    const { page, tapped } = staffPages();
    const rows = page.rows.bind(page);
    page.rows = (selector, attributes) => (selector === '.opblock' ? Promise.resolve([[null, '']]) : rows(selector, attributes));
    await expect(settled(named(STAFF_TITLE).run(page, countingCheck()))).rejects.toThrow('an operation without an id');
    expect(tapped).toEqual(['#signin-send', '#signin-code-submit', '#signin-submit']);
  });

  it('fails when the docs list a second server', async () => {
    const { page } = staffPages();
    const rows = page.rows.bind(page);
    page.rows = (selector, attributes) =>
      selector === '.servers select option'
        ? Promise.resolve([
            [DEV, DEV],
            ['https://elsewhere.example', ''],
          ])
        : rows(selector, attributes);
    await expect(settled(named(STAFF_TITLE).run(page, countingCheck()))).rejects.toThrow();
  });

  it('leaves the iPhone in light even when a check fails in dark', async () => {
    const { page } = staffPages({ axeViolations: () => Promise.resolve(['color-contrast: 1']) });
    await expect(settled(named(STAFF_TITLE).run(page, countingCheck()))).rejects.toThrow();
    expect(page.appearances.at(-1)).toBe('light');
  });

  /** Safari as a member who is not staff finds the pages: the 404 page, and the floor's not-allowed line. */
  function memberPages(overrides: Partial<SafariPage> = {}, floorLine = t('en', 'staff.floor.notAllowed')) {
    const typed: string[] = [];
    const waited: string[] = [];
    const page = safari('en', {
      type: (selector, text) => (typed.push(`${selector} ${text}`), Promise.resolve()),
      goto: (path) => (page.visited.push(path), Promise.resolve(path.startsWith('/staff/api-docs') ? 404 : 200)),
      isVisible: (selector) =>
        Promise.resolve(
          selector === 'nav' || selector === '#signin-email' || selector === '[data-testid="second-step"]' || selector === FLOOR_ANSWER,
        ),
      // As Safari's own wait does: it holds until the element shows the line, and fails naming what it found instead.
      waitForText: (selector, text) => {
        waited.push(`${selector} ${text}`);
        return selector === FLOOR_ANSWER && text !== floorLine ? Promise.reject(new Error(`found ${floorLine}`)) : Promise.resolve();
      },
      ...overrides,
    });
    return { page, typed, waited };
  }

  it('signs in as the member by typing, then finds the 404 page, the spec too, and the not-allowed line', async () => {
    const { page, typed, waited } = memberPages();
    await settled(named(MEMBER_TITLE).run(page, countingCheck()));
    expect(waited.at(-1)).toBe(`${FLOOR_ANSWER} ${t('en', 'staff.floor.notAllowed')}`);
    // totpAt stands in for the authenticator here (the mock above): the code typed is the one it made for this key, now.
    expect(typed).toEqual(['#signin-email box+member-phone@mail.test', '#signin-email-code 482915', '#signin-code 123456']);
    expect(vi.mocked(totpAt)).toHaveBeenLastCalledWith(base32(MEMBER_KEY), 0);
    expect(page.visited).toEqual(['/sign-in/', '/staff/api-docs/', '/staff/api-docs/openapi.json', '/staff/floor']);
  });

  it.each<[string, Partial<SafariPage>]>([
    ['the docs answer 200', { goto: (path) => Promise.resolve(path === '/staff/api-docs/' ? 200 : 404) }],
    ['the spec answers 200', { goto: (path) => Promise.resolve(path.endsWith('openapi.json') ? 200 : 404) }],
    ['Swagger UI is on the page', { count: (selector) => Promise.resolve(selector === '#swagger-ui' ? 1 : 0) }],
    ['the floor form shows', { isVisible: () => Promise.resolve(true) }],
  ])('fails when %s', async (_case, broken) => {
    await expect(settled(named(MEMBER_TITLE).run(memberPages(broken).page, countingCheck()))).rejects.toThrow();
  });

  it('fails when the floor page says something other than not-allowed', async () => {
    const { page } = memberPages({}, t('en', 'staff.floor.failed'));
    await expect(settled(named(MEMBER_TITLE).run(page, countingCheck()))).rejects.toThrow(`found ${t('en', 'staff.floor.failed')}`);
  });

  it('fails naming E2E_MEMBER_EMAIL when the phone run does not give it', async () => {
    vi.stubEnv('E2E_MEMBER_EMAIL', '');
    await expect(settled(named(MEMBER_TITLE).run(memberPages().page, countingCheck()))).rejects.toThrow('E2E_MEMBER_EMAIL is unset');
  });
});
