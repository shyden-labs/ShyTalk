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
/** Google's drawn button, its iframe inside our container (Google Identity Services). */
const GOOGLE_BUTTON = '#google-sign-in iframe[src^="https://accounts.google.com/gsi/button"]';
/** Apple's drawn button inside our container (Sign in with Apple JS). */
const APPLE_BUTTON = '#appleid-signin [role="button"]';

describe("ShyTalk's after-deploy checks", () => {
  // ShyDesk's piece says it is ready in data-state, the same in every language (shyden-labs/repo-template#246); its
  // form draws, and Turnstile answers, in every language with no CSP violation, light and dark (shyden-labs/ShyTalk#700).
  it('checks the home page in English and Indonesian, the sign-in page and the roadmap by heading, and ShyDesk’s piece on the support page by its ready state', () => {
    expect(plan().checks).toEqual([
      { kind: 'page', name: 'home page in English', path: '/', marker: '<h1>Learn languages and cultures by talking' },
      { kind: 'page', name: 'home page in Indonesian', path: '/id/', marker: '<h1>Belajar bahasa dan budaya dengan bercakap-cakap' },
      { kind: 'signin', name: 'sign-in page', path: '/sign-in/', marker: '<h1>Sign in' },
      { kind: 'page', name: 'roadmap page', path: '/roadmap', marker: '<h1>The road to launch' },
      { kind: 'ready', name: 'support page’s ShyDesk piece', path: '/support', selector: 'shydesk-support[data-state="ready"]' },
    ]);
  });

  // On DEV alone (shyden-labs/ShyTalk#700): live ShyDesk sets no data-state before its v0.1.0 and has no fixture,
  // and its real Turnstile key is no test key. ShyDesk's DEV fixture ticket and appeal (shyden-labs/shydesk#449)
  // come in by placeholder from the `dev` environment's secrets.
  it('checks on DEV the support form with Turnstile’s token, the ticket page and the appeal page, each drawn in all five languages, and Google’s and Apple’s buttons drawn on the sign-in page', () => {
    expect(plan('smoke-checks.dev.json').checks).toEqual(
      LANGUAGES.flatMap(([language, prefix]) => [
        { kind: 'drawn', name: `support form in ${language}`, path: `${prefix}/support`, selector: READY, filled: TOKEN },
        { kind: 'drawn', name: `ticket page in ${language}`, path: `${prefix}/support/ticket#t=\${SMOKE_SHYDESK_TICKET}`, selector: READY },
        { kind: 'drawn', name: `appeal page in ${language}`, path: `${prefix}/appeal#appeal=\${SMOKE_SHYDESK_APPEAL}`, selector: READY },
      ]).concat([
        // Google draws its button only on an origin its client lists, which CI's https://127.0.0.1 is not, so DEV is
        // where both vendors' drawn buttons are checked (shyden-labs/ShyTalk#712, plan Task 5 Step 2a and Task 7).
        { kind: 'drawn', name: 'Sign in with Google on the sign-in page', path: '/sign-in/', selector: GOOGLE_BUTTON },
        { kind: 'drawn', name: 'Sign in with Apple on the sign-in page', path: '/sign-in/', selector: APPLE_BUTTON },
      ]),
    );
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
