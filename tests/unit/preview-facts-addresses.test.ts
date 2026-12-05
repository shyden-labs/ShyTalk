import { runInNewContext } from 'node:vm';
import { describe, it, expect } from 'vitest';
import { PREVIEW_FACTS, PREVIEW_TAGS } from '../support/link-preview.ts';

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

/** The addresses `PREVIEW_FACTS` reports for the page `parsedPage(elements, text)` builds. */
async function addressesOf(elements: Record<string, string>[], text: string): Promise<string[]> {
  const page = parsedPage(elements, text);
  const facts = (await runInNewContext(`(${PREVIEW_FACTS})('/a-page/', ${JSON.stringify(PREVIEW_TAGS)}, {})`, {
    fetch: () => Promise.resolve({ text: () => Promise.resolve('') }),
    DOMParser: class {
      parseFromString() {
        return page;
      }
    },
  })) as { addresses: string[] };
  return [...facts.addresses];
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
