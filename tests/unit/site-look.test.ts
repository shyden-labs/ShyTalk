import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { LOCALES } from '../../apps/web/src/i18n/t.ts';
import { pagePath, pageUrl, sitePages } from '../../apps/web/src/preview.ts';
import { PAGE_FILES } from '../support/link-preview.ts';
import { BRAND_LOOK, LOOKED_IN_THEIR_JOURNEY, SITE_LOOK, lookedInItsJourney, type SiteLook } from '../support/site-look.ts';

/**
 * The in-page reader of the brand look (shyden-labs/ShyTalk#410), run here against a stood-in page: the body's
 * computed background, and the first family its text asks for, unquoted.
 */
const lookOf = (backgroundColor: string, fontFamily: string): SiteLook =>
  runInNewContext(`(${SITE_LOOK})()`, { document: { body: {} }, getComputedStyle: () => ({ backgroundColor, fontFamily }) }) as SiteLook;

describe('the site look reader', () => {
  it('reads the body background and the first font family, unquoted', () => {
    expect(lookOf('rgb(22, 18, 58)', '"Outfit", system-ui, sans-serif')).toEqual({ background: 'rgb(22, 18, 58)', font: 'Outfit' });
  });

  it('reads a page in the system font as not the brand', () => {
    expect(lookOf('rgb(255, 255, 255)', 'system-ui, sans-serif')).not.toEqual(BRAND_LOOK);
  });

  it('wants the holding home navy and its brand font', () => {
    expect(BRAND_LOOK).toEqual({ background: 'rgb(22, 18, 58)', font: 'Outfit' });
  });
});

/**
 * The pages whose own journey checks the brand look in both modes (shyden-labs/ShyTalk#586: one journey, all its
 * assertions), so the one-page look tests leave them out; every other page keeps its own look test.
 */
describe('the pages whose journey checks the look', () => {
  it('names the home, 404, holding, closed-testing, confirm, link-expired, support, roadmap and sign-in pages', () => {
    expect(LOOKED_IN_THEIR_JOURNEY).toEqual([
      '/',
      '/404',
      '/holding',
      '/closed-testing',
      '/closed-testing/confirm',
      '/closed-testing/link-expired',
      '/support',
      '/roadmap',
      '/sign-in/',
    ]);
  });

  it.each(LOCALES)('finds each of them among the pages built in %s', (locale) => {
    const built = sitePages(PAGE_FILES, locale).map((file) => pageUrl('', pagePath(file)));
    expect(built.filter((path) => lookedInItsJourney(path, locale))).toHaveLength(LOOKED_IN_THEIR_JOURNEY.length);
  });

  it('reads a page in another language by its language prefix', () => {
    expect(lookedInItsJourney('/zh/holding', 'zh')).toBe(true);
    expect(lookedInItsJourney('/zh/', 'zh')).toBe(true);
    expect(lookedInItsJourney('/holding', 'zh')).toBe(false);
  });

  it('leaves every other page to its own look test', () => {
    expect(lookedInItsJourney('/privacy', 'en')).toBe(false);
    expect(lookedInItsJourney('/recover/', 'en')).toBe(false);
    expect(lookedInItsJourney('/closed-testing/confirmed', 'en')).toBe(false);
  });
});
