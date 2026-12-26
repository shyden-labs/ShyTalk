/**
 * The brand look every page wears (shyden-labs/ShyTalk#410; Shyden 2026-11-29: the navy brand look on every page,
 * whatever the visitor's light or dark setting). Read inside the page by the same script on every browser and phone,
 * so the end-to-end suite and its iPhone twin judge the same thing.
 */
export interface SiteLook {
  /** The page's computed background colour, as `rgb(r, g, b)`. */
  background: string;
  /** The first family the page's text asks for, unquoted. */
  font: string;
}

/** Run inside the page; returns its `SiteLook`. */
export const SITE_LOOK = `() => {
  const style = getComputedStyle(document.body);
  return { background: style.backgroundColor, font: (style.fontFamily.split(',')[0] ?? '').trim().replaceAll('"', '') };
}`;

/** The holding home's navy (#16123a) and its brand font. */
export const BRAND_LOOK: SiteLook = { background: 'rgb(22, 18, 58)', font: 'Outfit' };

/**
 * The pages whose own journey checks the brand look in light and dark mode (shyden-labs/ShyTalk#586: one journey, all
 * its assertions), each as the English path: the one-page look tests leave them out, and every other page keeps one.
 */
export const LOOKED_IN_THEIR_JOURNEY: readonly string[] = [
  '/',
  '/404',
  '/holding',
  '/closed-testing',
  '/closed-testing/confirm',
  '/closed-testing/link-expired',
  '/support',
  '/roadmap',
  '/sign-in/',
];

/** Whether the page at `path`, built in `locale`, has its look checked by its own journey. */
export function lookedInItsJourney(path: string, locale: string): boolean {
  return LOOKED_IN_THEIR_JOURNEY.some((page) => (locale === 'en' ? page : `/${locale}${page}`) === path);
}
