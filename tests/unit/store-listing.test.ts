/**
 * The App Store and Google Play listing copy (shyden-labs/ShyTalk#550) fits
 * each console's limits in every language, so neither console refuses it.
 *
 * Limits, from the vendors' pages (read 2026-12-26):
 * - Apple, https://developer.apple.com/app-store/product-page/: name and
 *   subtitle up to 30 characters, promotional text up to 170, keywords
 *   "limited to 100 characters total, with terms separated by commas and no
 *   spaces"; Apple's platform version reference gives the description and
 *   What's New 4,000 and counts keywords in bytes, so bytes are counted here.
 * - Google, https://support.google.com/googleplay/android-developer/answer/9859152:
 *   app name 30, short description 80, full description 4,000;
 *   answer/9859348: release notes "up to 500 Unicode characters per language".
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { LOCALES } from '../../apps/web/src/i18n/t.ts';

/** Each field's limit in characters; keywords' in UTF-8 bytes. */
const LIMITS = {
  name: 30,
  subtitle: 30,
  promotionalText: 170,
  shortDescription: 80,
  description: 4000,
  keywords: 100,
  releaseNotes: 500,
} as const;

type Field = keyof typeof LIMITS;
const FIELDS = Object.keys(LIMITS) as Field[];

function listing(locale: string): Record<string, unknown> {
  const url = new URL(`../../store/listing/${locale}.json`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8')) as Record<string, unknown>;
}

/**
 * A field's length in UTF-16 units: never fewer than the code points or
 * graphemes either console counts, so text that fits here fits there.
 */
function characters(text: string): number {
  return text.length;
}

describe('store listing', () => {
  for (const locale of LOCALES) {
    it(`${locale}: every field is there, within its console's limit`, () => {
      const copy = listing(locale);
      expect(Object.keys(copy).sort()).toEqual([...FIELDS].sort());
      for (const field of FIELDS) {
        const text = copy[field];
        expect(typeof text, field).toBe('string');
        const value = (text as string).trim();
        expect(value.length, `${field} is empty`).toBeGreaterThan(0);
        const size = field === 'keywords' ? Buffer.byteLength(value, 'utf8') : characters(value);
        expect(size, `${field}: ${size} over ${LIMITS[field]}`).toBeLessThanOrEqual(LIMITS[field]);
      }
      expect(copy['name']).toBe('ShyTalk');
      const terms = (copy['keywords'] as string).split(',');
      expect(
        terms.every((term) => term.length > 0 && term === term.trim()),
        'keywords: no empty term, no space by a comma',
      ).toBe(true);
      expect(new Set(terms.map((term) => term.toLowerCase())).size, 'keywords: no term twice').toBe(terms.length);
    });
  }

  it('the English copy speaks for no team (neutral voice)', () => {
    const english = Object.values(listing('en')).join('\n');
    expect(english).not.toMatch(/\b(we|us|our|ours|the team|solo|one-person)\b/i);
    expect(english).not.toMatch(/\b(?:I|[Mm]e|[Mm]y|[Mm]ine)\b/);
  });
});
