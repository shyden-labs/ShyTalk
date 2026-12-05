/**
 * What the end-to-end suite and its iPhone copy share to check link previews (shyden-labs/ShyTalk#198): the page files the
 * site is built from, the origin the build wrote into each page's addresses, and one check, run inside the browser,
 * that reads a page the way Facebook, WhatsApp and X do (its HTML as served, no scripts run) and loads its picture.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { LOCALES, t, type Locale } from '../../apps/web/src/i18n/t.ts';
import { SHOW_CLOSED_TESTING } from '../../apps/web/src/site.ts';
import { PREVIEW_HEIGHT, PREVIEW_WIDTH, previewImageUrl, sharedUrl, siteOrigin, type WranglerOrigins } from '../../apps/web/src/preview.ts';
import { MENU_STRUCTURE, samePageIn, wantedMenu, type MenuStructure } from './language-menu.ts';

/** Every page file the site is built from, as `readdirSync(…, { recursive: true })` lists them. */
export const PAGE_FILES: string[] = readdirSync(fileURLToPath(new URL('../../apps/web/src/pages', import.meta.url)), {
  recursive: true,
  encoding: 'utf8',
});

/**
 * The origin of the environment the site was built for (`SITE_ENVIRONMENT`), as the build reads it: called when a
 * test runs, so a run naming no environment fails that test, naming why.
 */
export function builtSiteOrigin(): string {
  const wrangler = readFileSync(fileURLToPath(new URL('../../workers/web/wrangler.json', import.meta.url)), 'utf8');
  return siteOrigin(process.env.SITE_ENVIRONMENT, JSON.parse(wrangler) as WranglerOrigins);
}

/** The tags a link preview is read from. */
export const PREVIEW_TAGS = [
  'og:title',
  'og:description',
  'og:image',
  'og:image:width',
  'og:image:height',
  'og:image:alt',
  'og:url',
  'og:type',
  'twitter:card',
] as const;

/** A page as a link preview reads it: its language, its title, each preview tag's content, and its picture. */
export interface PreviewFacts {
  lang: string | null;
  title: string;
  tags: Record<string, string | null>;
  /** Whether the picture loaded, its size, and whether it holds more than one colour. */
  picture: { loaded: boolean; width: number; height: number; manyColours: boolean };
  /**
   * Every email address the page offers: each `mailto:` link, and each address in its text or in any attribute, meta
   * tags' content included, as a link preview shows those. Support requests come only through the support form, so no
   * page shows one (shyden-labs/ShyTalk#333; Shyden 2026-11-23, decisions 226-227).
   */
  addresses: string[];
  /** The page's language menu, from its markup (shyden-labs/ShyTalk#332). */
  menu: MenuStructure;
  /**
   * Each link to closed testing the page offers, in any language and to any of its pages (shyden-labs/ShyTalk#411):
   * while the switch is off, only closed testing's own pages offer one.
   */
  closedTestingLinks: string[];
}

/** A built page's path or a link's path with its language folder taken off: `/th/roadmap` reads `/roadmap`. */
const LANGUAGE_FOLDER = `^/(${LOCALES.filter((locale) => locale !== 'en').join('|')})(?=/|$)`;

/**
 * A function's source, run in the browser with a page's path: it fetches the page's HTML as served, reads it with
 * DOMParser (which runs no scripts, as a preview fetcher runs none), then loads the picture its `og:image` names from
 * this same server, whatever origin the address names, and reads its pixels through a canvas. Text, as Playwright and
 * WebDriver each send a script's text to the browser; written for every browser the suite runs in. It sends no cookie,
 * as a preview fetcher sends none; on DEV, `headers` carries the run's DEV pass for DEV's door (shyden-labs/ShyTalk#314).
 */
export const PREVIEW_FACTS = `async (path, keys, headers) => {
  const answer = await fetch(path, { credentials: 'omit', headers: headers || {} });
  const html = new DOMParser().parseFromString(await answer.text(), 'text/html');
  const tags = {};
  for (const key of keys) {
    const tag = html.querySelector('meta[property="' + key + '"], meta[name="' + key + '"]');
    tags[key] = tag === null ? null : tag.getAttribute('content');
  }
  const picture = { loaded: false, width: 0, height: 0, manyColours: false };
  if (tags['og:image'] !== null) {
    const image = new Image();
    image.src = new URL(tags['og:image'], location.href).pathname;
    try {
      await image.decode();
      const canvas = document.createElement('canvas');
      canvas.width = image.naturalWidth;
      canvas.height = image.naturalHeight;
      const context = canvas.getContext('2d');
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
      picture.loaded = true;
      picture.width = image.naturalWidth;
      picture.height = image.naturalHeight;
      for (let i = 4; i < pixels.length && !picture.manyColours; i += 4) {
        picture.manyColours = pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2];
      }
    } catch (error) {
      picture.loaded = false;
    }
  }
  const addresses = [];
  for (const link of html.querySelectorAll('a[href]')) {
    if (link.getAttribute('href').trim().toLowerCase().startsWith('mailto:')) addresses.push(link.getAttribute('href'));
  }
  const address = /[\\w.+-]+@[\\w-]+(\\.[\\w-]+)+/g;
  for (const found of (html.body ? html.body.textContent : '').match(address) || []) addresses.push(found);
  for (const element of html.querySelectorAll('*')) {
    for (const attribute of element.attributes) {
      for (const found of attribute.value.match(address) || []) addresses.push(found);
    }
  }
  const menu = (${MENU_STRUCTURE})(html);
  const closedTestingLinks = [];
  for (const link of html.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    const linked = new URL(href, 'https://page.invalid/').pathname.replace(new RegExp(${JSON.stringify(LANGUAGE_FOLDER)}), '');
    if (linked === '/closed-testing' || linked.startsWith('/closed-testing/')) closedTestingLinks.push(href);
  }
  return { lang: html.documentElement.getAttribute('lang'), title: html.title, tags, picture, addresses, menu, closedTestingLinks };
}`;

/**
 * What a page's preview should read, for the page at `path` in `locale`, built for `origin`: `title` is the page's
 * own title, which `og:title` repeats, and `closedTestingLinks` the links to closed testing it was found to offer.
 */
export function wantedPreview(
  origin: string,
  locale: Locale,
  lang: string,
  path: string,
  title: string,
  closedTestingLinks: string[] = [],
): PreviewFacts {
  return {
    lang,
    title,
    tags: {
      'og:title': title,
      'og:description': t(locale, 'site.tagline'),
      'og:image': previewImageUrl(origin, path),
      'og:image:width': String(PREVIEW_WIDTH),
      'og:image:height': String(PREVIEW_HEIGHT),
      'og:image:alt': t(locale, 'site.previewAlt'),
      'og:url': sharedUrl(origin, path),
      'og:type': 'website',
      'twitter:card': 'summary_large_image',
    },
    picture: { loaded: true, width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, manyColours: true },
    addresses: [],
    menu: wantedMenu(locale, (other) => samePageIn(path, other)),
    closedTestingLinks: wantedClosedTestingLinks(path, closedTestingLinks),
  };
}

/**
 * The links to closed testing the built page at `path` should offer, given the ones `found` on it
 * (shyden-labs/ShyTalk#411 AC2): none while the switch is off, except on closed testing's own pages, which may link
 * within it; any once it is on.
 */
export function wantedClosedTestingLinks(path: string, found: string[], show: boolean = SHOW_CLOSED_TESTING): string[] {
  const page = path.replace(new RegExp(LANGUAGE_FOLDER), '');
  return show || page === '/closed-testing.html' || page.startsWith('/closed-testing/') ? found : [];
}
