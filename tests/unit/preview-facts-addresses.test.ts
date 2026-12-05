import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { SHOW_CLOSED_TESTING } from '../../apps/web/src/site.ts';
import { PREVIEW_FACTS, PREVIEW_TAGS, wantedClosedTestingLinks, wantedPreview } from '../support/link-preview.ts';

/**
 * The addresses `PREVIEW_FACTS` reports for a page (shyden-labs/ShyTalk#333). No page offers an email address, and a
 * link preview shows a page's meta tags, so an address held only in a meta tag's content or in any other attribute
 * counts as much as one in the text. Measured 2026-12-02 in Chrome: the check found entity-encoded addresses in the
 * text, but none held only in `<meta content>` or a `title` attribute (shyden-labs/ShyTalk#333 issuecomment-7341666647).
 * The browser is stood in: a parsed page of plain objects, and a fetch answering its HTML.
 */

interface FakeElement {
  attributes: { name: string; value: string }[];
  getAttribute: (name: string) => string | null;
}

const element = (attributes: Record<string, string>): FakeElement => ({
  attributes: Object.entries(attributes).map(([name, value]) => ({ name, value })),
  getAttribute: (name) => attributes[name] ?? null,
});

/** A parsed page holding `elements` (each an element's attributes) and `text` as its body's text. */
function parsedPage(elements: Record<string, string>[], text: string) {
  const all = elements.map(element);
  return {
    title: 'A page',
    documentElement: element({ lang: 'en' }),
    body: { textContent: text },
    querySelector: () => null,
    querySelectorAll: (selector: string) => {
      if (selector === '*') return all;
      if (selector === 'a[href]') return all.filter((each) => each.getAttribute('href') !== null);
      return [];
    },
  };
}

/** What `PREVIEW_FACTS` reports for the page `parsedPage(elements, text)` builds. */
async function factsOf(elements: Record<string, string>[], text: string): Promise<{ addresses: string[]; closedTestingLinks: string[] }> {
  const page = parsedPage(elements, text);
  return (await runInNewContext(`(${PREVIEW_FACTS})('/a-page/', ${JSON.stringify(PREVIEW_TAGS)}, {})`, {
    fetch: () => Promise.resolve({ text: () => Promise.resolve('') }),
    DOMParser: class {
      parseFromString() {
        return page;
      }
    },
    URL,
  })) as { addresses: string[]; closedTestingLinks: string[] };
}

/** The addresses `PREVIEW_FACTS` reports for the page `parsedPage(elements, text)` builds. */
async function addressesOf(elements: Record<string, string>[], text: string): Promise<string[]> {
  return [...(await factsOf(elements, text)).addresses];
}

/** The closed-testing links `PREVIEW_FACTS` reports for a page holding the links `hrefs`. */
async function closedTestingLinksOf(hrefs: string[]): Promise<string[]> {
  return [
    ...(
      await factsOf(
        hrefs.map((href) => ({ href })),
        'Hello',
      )
    ).closedTestingLinks,
  ];
}

describe('the email addresses a page offers, as the link-preview check reads them (shyden-labs/ShyTalk#333)', () => {
  it('finds an address held only in a meta tag’s content', async () => {
    expect(await addressesOf([{ name: 'description', content: 'Write to help@example.org' }], 'Hello')).toEqual(['help@example.org']);
  });

  it('finds an address held only in an attribute such as a tooltip', async () => {
    expect(await addressesOf([{ title: 'help@example.org' }], 'Hello')).toEqual(['help@example.org']);
  });

  it('still finds an address in the text', async () => {
    expect(await addressesOf([], 'Write to help@example.org')).toEqual(['help@example.org']);
  });

  it('still finds a mailto link', async () => {
    expect(await addressesOf([{ href: 'mailto:help@example.org' }], 'Hello')).toContain('mailto:help@example.org');
  });

  it('finds none on a page without one', async () => {
    expect(await addressesOf([{ name: 'description', content: 'Learn languages' }, { href: '/support/' }], 'Hello')).toEqual([]);
  });
});

/**
 * The links to closed testing a page offers (shyden-labs/ShyTalk#411 AC2): while the switch is off, no page outside
 * closed testing's own links to it, so a visitor cannot reach a form that collects no requests yet.
 */
describe('the closed-testing links a page offers, as the link-preview check reads them (shyden-labs/ShyTalk#411)', () => {
  it('finds a link to closed testing in English, in another language, to one of its pages, and by full address', async () => {
    const hrefs = ['/closed-testing', '/id/closed-testing', '/th/closed-testing/confirm', 'https://dev.example.com/zh/closed-testing/'];
    expect(await closedTestingLinksOf(hrefs)).toEqual(hrefs);
  });

  it('finds none among links elsewhere, including an address that only starts the same way', async () => {
    expect(await closedTestingLinksOf(['/', '/vi/roadmap', '/closed-testing-rules', '/support/closed-testing', 'mailto:a@b.c'])).toEqual(
      [],
    );
  });
});

describe('the closed-testing links each page should offer (shyden-labs/ShyTalk#411 AC2)', () => {
  const found = ['/closed-testing'];

  it('wants none on a page outside closed testing while the switch is off', () => {
    expect(wantedClosedTestingLinks('/index.html', found, false)).toEqual([]);
    expect(wantedClosedTestingLinks('/id/roadmap.html', found, false)).toEqual([]);
  });

  it('lets closed testing’s own pages link to it, in every language', () => {
    expect(wantedClosedTestingLinks('/closed-testing/link-expired.html', found, false)).toEqual(found);
    expect(wantedClosedTestingLinks('/th/closed-testing.html', found, false)).toEqual(found);
  });

  it('lets every page link to it once the switch is on', () => {
    expect(wantedClosedTestingLinks('/index.html', found, true)).toEqual(found);
  });

  // The end-to-end journey and its iPhone twin pass what they found; the preview then wants only what this allows.
  it('holds a whole preview to it: the links found on a closed-testing page, none elsewhere', () => {
    const found = ['/closed-testing'];
    const want = (path: string) => wantedPreview('https://dev.example.com', 'en', 'en', path, 'A title', found).closedTestingLinks;
    // The switch is off (site-flags.test.ts pins it), so a page outside closed testing wants none.
    expect([want('/closed-testing/link-expired.html'), want('/index.html')]).toEqual([found, []]);
  });

  it('follows the site’s switch when none is given', () => {
    expect(wantedClosedTestingLinks('/index.html', found)).toEqual(wantedClosedTestingLinks('/index.html', found, SHOW_CLOSED_TESTING));
  });
});
