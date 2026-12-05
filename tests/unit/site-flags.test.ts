import { describe, it, expect } from 'vitest';
import { t } from '../../apps/web/src/i18n/t.ts';
import { SHOW_CLOSED_TESTING, SHOW_ROADMAP, SHOW_SIGN_IN, SITE_FLAGS, homeLinks, menuLinks } from '../../apps/web/src/site.ts';

/**
 * The menu's hidden items and the footer's address (shyden-labs/ShyTalk#51 AC3):
 * the roadmap (shyden-labs/ShyTalk#38) and sign-in (release 3b) stay hidden
 * until their releases turn them on.
 */
describe('the site flags', () => {
  // Shyden 2026-11-29 (shyden-labs/ShyTalk#407): the live roadmap is promoted, so the menu and home show it.
  it('shows the roadmap', () => {
    expect(SHOW_ROADMAP).toBe(true);
  });

  it('hides sign-in', () => {
    expect(SHOW_SIGN_IN).toBe(false);
  });

  // Shyden 2026-11-29 (shyden-labs/ShyTalk#411): no link to closed testing until it collects requests.
  it('hides the closed-testing links', () => {
    expect(SHOW_CLOSED_TESTING).toBe(false);
  });
});

/**
 * The closed-testing switch (shyden-labs/ShyTalk#411 AC1): one switch hides the menu's and the home page's
 * closed-testing links, and turning it on brings both back. Each state is checked here, as the built site only shows
 * the state the switch is in.
 */
describe('the closed-testing switch', () => {
  const off = { closedTesting: false, roadmap: true, signIn: false };
  const on = { ...off, closedTesting: true };

  it('leaves the menu without a closed-testing link while it is off', () => {
    expect(menuLinks('id', off).map((link) => link.href)).toEqual(['/id/', '/id/roadmap']);
  });

  it('puts the closed-testing link back in the menu, after home, once it is on', () => {
    expect(menuLinks('id', on).map((link) => link.href)).toEqual(['/id/', '/id/closed-testing', '/id/roadmap']);
  });

  it('leaves the home page without its apply link while it is off', () => {
    expect(homeLinks('th', off).map((link) => link.href)).toEqual(['/th/roadmap']);
  });

  it('puts the home page’s apply link back, before the roadmap link, once it is on', () => {
    expect(homeLinks('th', on).map((link) => link.href)).toEqual(['/th/closed-testing', '/th/roadmap']);
  });

  it('leaves the roadmap link out of the menu and the home page while its switch is off', () => {
    const noRoadmap = { ...on, roadmap: false };
    expect(menuLinks('zh', noRoadmap).map((link) => link.href)).toEqual(['/zh/', '/zh/closed-testing']);
    expect(homeLinks('zh', noRoadmap).map((link) => link.href)).toEqual(['/zh/closed-testing']);
  });

  it('labels each link in the page’s language', () => {
    expect(menuLinks('vi', { ...on, signIn: true })).toEqual([
      { href: '/vi/', label: t('vi', 'menu.home') },
      { href: '/vi/closed-testing', label: t('vi', 'menu.closedTesting') },
      { href: '/vi/roadmap', label: t('vi', 'menu.roadmap') },
      { href: '/vi/sign-in', label: t('vi', 'menu.signIn') },
    ]);
    expect(homeLinks('vi', on)).toEqual([
      { href: '/vi/closed-testing', label: t('vi', 'home.apply'), roadmap: false },
      { href: '/vi/roadmap', label: t('vi', 'home.roadmap'), roadmap: true },
    ]);
  });

  it('builds the site with the switches as they are set', () => {
    expect(SITE_FLAGS).toEqual({ closedTesting: SHOW_CLOSED_TESTING, roadmap: SHOW_ROADMAP, signIn: SHOW_SIGN_IN });
    expect(menuLinks('en')).toEqual(menuLinks('en', SITE_FLAGS));
    expect(homeLinks('en')).toEqual(homeLinks('en', SITE_FLAGS));
  });
});
