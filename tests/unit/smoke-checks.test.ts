import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parsePlan, type Plan } from '../../scripts/smoke.ts';

/**
 * ShyTalk's after-deploy checks (shyden-labs/ShyTalk#587 AC1): the home page in English and one other language with
 * its heading, the sign-in page, and the roadmap, each read from the page the deploy serves, under one ceiling within
 * the 2 minutes AC4 allows. The checks never follow a redirect, so each path is the one the site answers 200 on
 * (`/roadmap/` answers 307 to `/roadmap`, measured on TEST 2026-12-01).
 */
const plan = (file = 'smoke-checks.json'): Plan => {
  const parsed = parsePlan(readFileSync(file, 'utf8'), file);
  if (Array.isArray(parsed)) throw new Error(`${file} is refused: ${parsed.join('; ')}`);
  return parsed;
};

const LANGUAGES = [
  ['English', ''],
  ['Indonesian', '/id'],
  ['Thai', '/th'],
  ['Vietnamese', '/vi'],
  ['Chinese', '/zh'],
] as const;

/** Turnstile's token field, filled once its check answers (non-prod ShyDesk uses the always-pass test key). */
const TOKEN = '[name="cf-turnstile-response"]';
/** ShyDesk's piece says its view drew in data-state, the same in every language; `form.panel` would not tell a drawn
 * view from a refused one (shyden-labs/shydesk#339, its docs/embedding.md, "Testing the piece"). */
const READY = 'shydesk-support[data-state="ready"]';

describe("ShyTalk's after-deploy checks", () => {
  // ShyDesk's piece says it is ready in data-state, the same in every language (shyden-labs/repo-template#246); its
  // form draws, and Turnstile answers, in every language with no CSP violation, light and dark (shyden-labs/ShyTalk#700).
  it('checks the sign-in page and the roadmap by heading, and ShyDesk’s piece on the support page by its ready state', () => {
    expect(plan().checks).toEqual([
      { kind: 'signin', name: 'sign-in page', path: '/sign-in/', marker: '<h1>Sign in' },
      { kind: 'page', name: 'roadmap page', path: '/roadmap', marker: '<h1>The road to launch' },
      { kind: 'ready', name: 'support page’s ShyDesk piece', path: '/support', selector: 'shydesk-support[data-state="ready"]' },
    ]);
  });

  // On DEV alone (shyden-labs/ShyTalk#700): live ShyDesk sets no data-state before its v0.1.0 and has no fixture,
  // and its real Turnstile key is no test key. ShyDesk's DEV fixture ticket and appeal (shyden-labs/shydesk#449)
  // come in by placeholder from the `dev` environment's secrets.
  it('checks on DEV the support form with Turnstile’s token, the ticket page and the appeal page, each drawn in all five languages', () => {
    expect(plan('smoke-checks.dev.json').checks).toEqual(
      LANGUAGES.flatMap(([language, prefix]) => [
        { kind: 'drawn', name: `support form in ${language}`, path: `${prefix}/support`, selector: READY, filled: TOKEN },
        { kind: 'drawn', name: `ticket page in ${language}`, path: `${prefix}/support/ticket#t=\${SMOKE_SHYDESK_TICKET}`, selector: READY },
        { kind: 'drawn', name: `appeal page in ${language}`, path: `${prefix}/appeal#appeal=\${SMOKE_SHYDESK_APPEAL}`, selector: READY },
      ]),
    );
  });

  // Not on DEV, whose homes answer the holding page while live holds (shyden-labs/ShyTalk#741).
  it('checks the home page in English and Indonesian by heading where the built home answers', () => {
    expect(plan('smoke-checks.home.json')).toEqual({
      ceilingSeconds: 60,
      checks: [
        { kind: 'page', name: 'home page in English', path: '/', marker: '<h1>Learn languages and cultures by talking' },
        { kind: 'page', name: 'home page in Indonesian', path: '/id/', marker: '<h1>Belajar bahasa dan budaya dengan bercakap-cakap' },
      ],
    });
  });

  // While production holds (shyden-labs/ShyTalk#742): its after-deploy smoke checks only what production serves, each
  // language's holding home by its tagline, the legal pages by heading, the support page and the roadmap; never the
  // sign-in page, which answers 404 there (measured with curl on https://shytalk.app 29 Dec 2026).
  it('checks on production, while it holds, the holding page at each home and each page it serves', () => {
    const tagline = (locale: string): string =>
      (JSON.parse(readFileSync(`apps/web/src/i18n/${locale}.json`, 'utf8')) as { site: { tagline: string } }).site.tagline;
    const homes = LANGUAGES.map(([language, prefix]) => ({
      kind: 'page',
      name: `holding page in ${language}`,
      path: `${prefix}/`,
      marker: `<p class="tagline">${tagline(prefix === '' ? 'en' : prefix.slice(1))}`,
    }));
    const legal = [
      ['privacy policy', '/privacy', '<h1>Privacy policy'],
      ['terms', '/terms', '<h1>Terms of use'],
      ['community guidelines', '/guidelines', '<h1>Community guidelines'],
      ['privacy policy in Indonesian', '/id/privacy', '<h1>Kebijakan privasi'],
      ['terms in Indonesian', '/id/terms', '<h1>Ketentuan penggunaan'],
      ['community guidelines in Indonesian', '/id/guidelines', '<h1>Pedoman komunitas'],
    ].map(([name, path, marker]) => ({ kind: 'page', name, path, marker }));
    expect(plan('smoke-checks.holding.json')).toEqual({
      ceilingSeconds: 60,
      checks: [
        ...homes,
        ...legal,
        { kind: 'page', name: 'roadmap page', path: '/roadmap', marker: '<h1>The road to launch' },
        { kind: 'ready', name: 'support page’s ShyDesk piece', path: '/support', selector: READY },
      ],
    });
  });

  // DEV is never behind live (shyden-labs/ShyTalk#741; Shyden 2026-11-29): each address live answers with a page
  // (measured with curl on https://shytalk.app 29 Dec 2026, all 200) answers the same page on DEV.
  it('checks on DEV that every address live answers holds the page live holds there', () => {
    const live = (JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as { env: { prod: { vars: { SITE_ORIGIN: string } } } }).env
      .prod.vars.SITE_ORIGIN;
    const homes = ['/', '/en/', '/id/', '/th/', '/vi/', '/zh/'];
    const legal = ['', '/id'].flatMap((prefix) => ['privacy', 'terms', 'guidelines'].map((page) => `${prefix}/${page}`));
    const support = LANGUAGES.flatMap(([, prefix]) => [`${prefix}/support`, `${prefix}/support/ticket`, `${prefix}/appeal`]);
    const roadmap = LANGUAGES.map(([, prefix]) => `${prefix}/roadmap`);
    expect(plan('smoke-checks.live.json')).toEqual({
      ceilingSeconds: 60,
      checks: [...homes, ...legal, ...support, ...roadmap].map((path) => ({ kind: 'live', name: `${path} as live`, path, live })),
    });
  });

  it('finishes DEV’s own checks within a minute too', () => {
    expect(plan('smoke-checks.dev.json').ceilingSeconds).toBe(60);
  });

  it('takes each heading from the site text the pages are built from', () => {
    const en = readFileSync('apps/web/src/i18n/en.json', 'utf8');
    const id = readFileSync('apps/web/src/i18n/id.json', 'utf8');
    expect([
      en.includes('Learn languages and cultures by talking'),
      id.includes('Belajar bahasa dan budaya dengan bercakap-cakap'),
      en.includes('The road to launch'),
    ]).toEqual([true, true, true]);
  });

  it('finishes all checks within a minute, inside the 2 minutes the smoke is allowed', () => {
    expect(plan().ceilingSeconds).toBe(60);
  });
});
