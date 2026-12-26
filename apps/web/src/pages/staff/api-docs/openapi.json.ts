import { parse } from 'yaml';
import text from '../../../../../../docs/api/openapi.yaml?raw';

/**
 * The spec the private API docs page reads (shyden-labs/ShyTalk#100 AC3), written at build time from
 * docs/api/openapi.yaml as JSON, so the page needs no YAML reader. The Worker serves it only to staff.
 */
export const GET = (): Response => new Response(JSON.stringify(parse(text)), { headers: { 'content-type': 'application/json' } });
