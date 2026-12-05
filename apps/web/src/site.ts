import { localePath, t, type Locale } from './i18n/t.ts';

/** Menu items hidden until their release (plan 3 Task 1): the roadmap (#38) and sign-in (release 3b). */
export const SHOW_ROADMAP = true;
export const SHOW_SIGN_IN = false;
/** The closed-testing links (shyden-labs/ShyTalk#411): off until closed testing collects requests. */
export const SHOW_CLOSED_TESTING = false;

/** The site's switches, as one value (shyden-labs/ShyTalk#411). */
export interface SiteFlags {
  closedTesting: boolean;
  roadmap: boolean;
  signIn: boolean;
}

/** The switches the site is built with. */
export const SITE_FLAGS: SiteFlags = { closedTesting: SHOW_CLOSED_TESTING, roadmap: SHOW_ROADMAP, signIn: SHOW_SIGN_IN };

/** A link the site draws: where it goes and its words in the page's language. */
export interface SiteLink {
  href: string;
  label: string;
}

/** The menu's links in `locale`: home, then closed testing, the roadmap and sign-in, each while its switch is on. */
export function menuLinks(locale: Locale, flags: SiteFlags = SITE_FLAGS): SiteLink[] {
  return [
    { href: localePath(locale, '/'), label: t(locale, 'menu.home') },
    ...(flags.closedTesting ? [{ href: localePath(locale, '/closed-testing'), label: t(locale, 'menu.closedTesting') }] : []),
    ...(flags.roadmap ? [{ href: localePath(locale, '/roadmap'), label: t(locale, 'menu.roadmap') }] : []),
    ...(flags.signIn ? [{ href: localePath(locale, '/sign-in'), label: t(locale, 'menu.signIn') }] : []),
  ];
}

/**
 * The full home page's links in `locale`: the apply link, then the roadmap link (marked `roadmap`, as the page and its
 * tests find it by `data-roadmap`), each while its switch is on.
 */
export function homeLinks(locale: Locale, flags: SiteFlags = SITE_FLAGS): (SiteLink & { roadmap: boolean })[] {
  return [
    ...(flags.closedTesting ? [{ href: localePath(locale, '/closed-testing'), label: t(locale, 'home.apply'), roadmap: false }] : []),
    ...(flags.roadmap ? [{ href: localePath(locale, '/roadmap'), label: t(locale, 'home.roadmap'), roadmap: true }] : []),
  ];
}
