import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { GET } from '../../apps/web/src/pages/staff/api-docs/openapi.json.ts';

/**
 * The spec the private API docs page reads (shyden-labs/ShyTalk#100 AC3): written at build time from
 * docs/api/openapi.yaml as JSON, so the page needs no YAML reader, and nothing in it changed on the way.
 */
describe('/staff/api-docs/openapi.json', () => {
  // Parsed once while the file loads, outside the test's 1 s limit: parsing the 62 KB spec is most of this test's
  // time, and GET() already parses it once inside the test (shyden-labs/ShyTalk#731).
  const expected: unknown = parse(readFileSync('docs/api/openapi.yaml', 'utf8'));

  it('is docs/api/openapi.yaml, whole, as JSON', async () => {
    const answer = GET();
    expect(answer.headers.get('content-type')).toBe('application/json');
    expect(await answer.json()).toEqual(expected);
  });
});
