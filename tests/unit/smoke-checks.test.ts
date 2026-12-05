import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parsePlan, type Plan } from '../../scripts/smoke.ts';

/**
 * ShyTalk's after-deploy checks (shyden-labs/ShyTalk#587 AC1): the home page in English and one other language with
 * its heading, the sign-in page, and the roadmap, each read from the page the deploy serves, under one ceiling within
 * the 2 minutes AC4 allows. The checks never follow a redirect, so each path is the one the site answers 200 on
 * (`/roadmap/` answers 307 to `/roadmap`, measured on TEST 2026-12-01).
 */
const plan = (): Plan => {
  const parsed = parsePlan(readFileSync('smoke-checks.json', 'utf8'), 'smoke-checks.json');
  if (Array.isArray(parsed)) throw new Error(`smoke-checks.json is refused: ${parsed.join('; ')}`);
  return parsed;
};

describe("ShyTalk's after-deploy checks", () => {
  // ShyDesk's piece says it is ready in data-state, the same in every language (shyden-labs/repo-template#246).
  it('checks the home page in English and Indonesian, the sign-in page and the roadmap by heading, and ShyDesk’s piece on the support page by its ready state', () => {
    expect(plan().checks).toEqual([
      { kind: 'page', name: 'home page in English', path: '/', marker: '<h1>Learn languages and cultures by talking' },
      { kind: 'page', name: 'home page in Indonesian', path: '/id/', marker: '<h1>Belajar bahasa dan budaya dengan bercakap-cakap' },
      { kind: 'signin', name: 'sign-in page', path: '/sign-in/', marker: '<h1>Sign in' },
      { kind: 'page', name: 'roadmap page', path: '/roadmap', marker: '<h1>The road to launch' },
      { kind: 'ready', name: 'support page’s ShyDesk piece', path: '/support', selector: 'shydesk-support[data-state="ready"]' },
    ]);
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
