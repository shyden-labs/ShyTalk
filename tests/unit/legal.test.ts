import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { LEGAL_DOCS, LEGAL_VERSION, englishOnlyNoteLocale, legalBlocks, legalLines, legalPath } from '../../apps/web/src/legal/legal.ts';
import { LOCALES, t } from '../../apps/web/src/i18n/t.ts';
import { ACCOUNT_PRIVACY_KEYS, SUPPORT_PRIVACY_KEYS } from '../support/account-privacy.ts';

/**
 * The legal pages (plan 3 Task 6, shyden-labs/ShyTalk#56): English and
 * Indonesian only (Shyden 2026-11-08; PP 17/2025 Art. 11, PP 71/2019 Art.
 * 47(1), UU 27/2022 Art. 22). Every other language links to the English page,
 * which says so in one line of the visitor's language.
 */

type Lines = Record<string, unknown>;
const catalogue = (path: string): Lines => JSON.parse(readFileSync(path, 'utf8')) as Lines;

describe('legalPath', () => {
  it.each(LEGAL_DOCS)('gives English the unprefixed %s', (doc) => {
    expect(legalPath('en', doc)).toBe(`/${doc}`);
  });

  it.each(LEGAL_DOCS)('gives Indonesian its own %s', (doc) => {
    expect(legalPath('id', doc)).toBe(`/id/${doc}`);
  });

  it.each(['th', 'vi', 'zh'] as const)('sends %s to the English page, saying where from', (locale) => {
    expect(legalPath(locale, 'privacy')).toBe(`/privacy?from=${locale}`);
  });
});

describe('englishOnlyNoteLocale', () => {
  it.each(['th', 'vi', 'zh'])('shows the note to a visitor from %s', (locale) => {
    expect(englishOnlyNoteLocale(`?from=${locale}`)).toBe(locale);
  });

  it.each(['', '?from=en', '?from=id', '?from=fr', '?from=constructor', '?other=th'])('shows no note for "%s"', (search) => {
    expect(englishOnlyNoteLocale(search)).toBeNull();
  });
});

describe('legalBlocks', () => {
  it('turns a document’s keys into its heading, sections, paragraphs and lists, in order', () => {
    const doc = { title: 'T', aH: 'A', a: 'para', a1: 'one', a2: 'two', b: 'after', cH: 'C', c1: 'three' };
    expect(legalBlocks(doc)).toEqual([
      { kind: 'title', text: 'T' },
      { kind: 'heading', text: 'A' },
      { kind: 'paragraph', text: 'para' },
      { kind: 'list', items: ['one', 'two'] },
      { kind: 'paragraph', text: 'after' },
      { kind: 'heading', text: 'C' },
      { kind: 'list', items: ['three'] },
    ]);
  });
});

describe('the legal text', () => {
  it.each(LEGAL_DOCS)('%s has one title in each language', (doc) => {
    for (const locale of ['en', 'id'] as const) {
      const titles = legalBlocks(legalLines(locale)[doc]).filter(({ kind }) => kind === 'title');
      expect(titles).toHaveLength(1);
    }
  });

  it.each(LEGAL_DOCS)('%s has words under every heading', (doc) => {
    const blocks = legalBlocks(legalLines('en')[doc]);
    const bare = blocks.filter(({ kind }, at) => kind === 'heading' && (at === blocks.length - 1 || blocks[at + 1]?.kind === 'heading'));
    expect(bare).toEqual([]);
  });

  it('holds the same keys, in the same order, in English and Indonesian', () => {
    expect(JSON.stringify(legalLines('id'), (_key, value: unknown) => (typeof value === 'string' ? '' : value))).toBe(
      JSON.stringify(legalLines('en'), (_key, value: unknown) => (typeof value === 'string' ? '' : value)),
    );
  });

  it('says which text governs for whom, in both languages', () => {
    expect(legalLines('en').common.governs).toContain('Indonesia');
    expect(legalLines('id').common.governs).toContain('Indonesia');
  });

  it('exists in English and Indonesian only', () => {
    expect(
      readdirSync('apps/web/src/legal')
        .filter((name) => name.endsWith('.json'))
        .sort(),
    ).toEqual(['en.json', 'id.json']);
  });

  it.each(LOCALES)('is not in the %s site catalogue', (locale) => {
    const lines = catalogue(`apps/web/src/i18n/${locale}.json`);
    for (const doc of LEGAL_DOCS) expect(lines[doc], doc).toBeUndefined();
  });

  it('has no route under the other languages', () => {
    for (const doc of LEGAL_DOCS) {
      expect(existsSync(`apps/web/src/pages/[locale]/${doc}.astro`), doc).toBe(false);
      expect(existsSync(`apps/web/src/pages/${doc}.astro`), doc).toBe(true);
      expect(existsSync(`apps/web/src/pages/id/${doc}.astro`), doc).toBe(true);
    }
  });

  it('has every Indonesian line in the read-back table', () => {
    const table = readFileSync('apps/web/src/legal/read-back-id.md', 'utf8');
    const walk = (node: unknown): string[] => (typeof node === 'string' ? [node] : Object.values(node as Lines).flatMap(walk));
    for (const line of walk(legalLines('id'))) expect(table, line).toContain(line);
  });
});

// #171: the privacy policy says what an account keeps, why and for how long, in both languages,
// placed after what the form collects and before why it is used.
describe('the privacy policy on accounts', () => {
  it.each(['en', 'id'] as const)('has every account line in %s', (locale) => {
    const privacy = legalLines(locale).privacy as Record<string, string | undefined>;
    expect(ACCOUNT_PRIVACY_KEYS.filter((key) => !privacy[key]?.trim())).toEqual([]);
  });

  it('puts what an account keeps, and what is kept briefly, after what the form collects', () => {
    const keys = Object.keys(legalLines('en').privacy);
    expect(keys.slice(keys.indexOf('whatAddress') + 1, keys.indexOf('whyH'))).toEqual(ACCOUNT_PRIVACY_KEYS.slice(0, 20));
    expect(keys[keys.indexOf('kept3') + 1]).toBe('keptAccount');
    expect(keys[keys.indexOf('others') + 1]).toBe('othersSignIn');
    expect(keys[keys.indexOf('staff') + 1]).toBe('staffAccount');
  });

  it('says that an account, not only the form, has the rights', () => {
    expect(legalLines('en').privacy.rights).toBe('Anyone who has used the form, or has an account, can, free of charge:');
  });
});

// #717: the privacy policy says what a support request keeps, for how long, and what stays after its text goes,
// in both languages, in its own section just before Contact, and the pages carry the date of that change.
describe('the privacy policy on support requests', () => {
  it.each(['en', 'id'] as const)('has every support line in %s', (locale) => {
    const privacy = legalLines(locale).privacy as Record<string, string | undefined>;
    expect(SUPPORT_PRIVACY_KEYS.filter((key) => !privacy[key]?.trim())).toEqual([]);
  });

  it('puts what a support request keeps just before Contact', () => {
    const keys = Object.keys(legalLines('en').privacy);
    expect(keys.slice(keys.indexOf('rightsLaw') + 1, keys.indexOf('contactH'))).toEqual([...SUPPORT_PRIVACY_KEYS]);
  });

  it('quotes the help desk’s keep times and what stays after the text goes', () => {
    const privacy = legalLines('en').privacy as Record<string, string | undefined>;
    expect(privacy.supportKept).toBe(
      'Messages are kept for 365 days, and photos and videos for 30 days, after the request is closed. They may be kept longer when the law requires it.',
    );
    expect(privacy.supportAfter).toBe(
      'After that, only a record without the text stays: the request’s number, the product, the kind of request, its status and its dates.',
    );
  });

  it('is dated the day of the change', () => {
    expect(LEGAL_VERSION).toBe('2026-12-29');
  });
});

describe('the note line', () => {
  it.each(['th', 'vi', 'zh'] as const)('exists in %s, in that language', (locale) => {
    expect(t(locale, 'footer.englishOnly')).not.toBe(t('en', 'footer.englishOnly'));
  });
});
