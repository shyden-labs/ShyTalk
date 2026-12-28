import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Every line of the app's UI document is read back into English by Google
 * Cloud Translation before it is published (plan 6.1 Task 2 step 6,
 * shyden-labs/ShyTalk#432 AC4). Each locale's table in manifests/read-back
 * holds the line exactly as it stands in manifests/ui.json, beside the English
 * it came from, so a line changed after its read-back fails here by key.
 */

type Copy = Record<string, Record<string, string>>;
const copy = (): Copy => (JSON.parse(readFileSync('manifests/ui.json', 'utf8')) as { copy: Copy }).copy;

interface Row {
  key: string;
  english: string;
  mine: string;
  google: string;
}

/** The rows of a read-back table, `\|` read as a pipe inside a cell. */
function rows(locale: string): Map<string, Row> {
  const table = readFileSync(`manifests/read-back/${locale}.md`, 'utf8');
  const found = new Map<string, Row>();
  for (const line of table.split('\n')) {
    if (!line.startsWith('| ') || line.startsWith('| Key ') || line.startsWith('| ---')) continue;
    const cells = line
      .slice(2, -2)
      .split(/(?<!\\) \| /)
      .map((cell) => cell.replaceAll('\\|', '|'));
    const [key = '', english = '', mine = '', google = ''] = cells;
    found.set(key, { key, english, mine, google });
  }
  return found;
}

/** The public voice (every project, 2026-11-02): no "we", "I", "the team" or "solo". */
const FIRST_PERSON = /\b(we|we're|we've|we'll|us|our|ours|I|I'm|I've|me|my|the team|solo|just me|one-person|small team)\b/i;

describe.each(['id', 'th', 'vi', 'zh'])('the UI document read-back: %s', (locale) => {
  it('has a row for every line, holding the line and its English exactly', () => {
    const lines = copy();
    const table = rows(locale);
    const stale = Object.entries(lines[locale] ?? {}).flatMap(([key, line]) => {
      const row = table.get(key);
      if (row === undefined) return [`${key}: no read-back row`];
      if (row.mine !== line) return [`${key}: the line changed after its read-back`];
      if (row.english !== lines.en?.[key]) return [`${key}: the English changed after its read-back`];
      return row.google === '' ? [`${key}: no Google reading`] : [];
    });
    expect(stale).toEqual([]);
  });
});

describe('the UI document English', () => {
  it('speaks in the public voice', () => {
    for (const line of Object.values(copy().en ?? {})) expect(line, line).not.toMatch(FIRST_PERSON);
  });
});
