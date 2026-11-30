import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { BRAND_LOOK, SITE_LOOK, type SiteLook } from '../support/site-look.ts';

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
