/**
 * The paths `docs/api/openapi.yaml` documents (shyden-labs/ShyTalk#100), sorted: the list the private API docs page must
 * show, read by the end-to-end suite and its iPhone copy alike (shyden-labs/ShyTalk#692 AC2, AC5).
 */
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

export const SPEC_PATHS: readonly string[] = Object.keys(
  (parse(readFileSync(new URL('../../docs/api/openapi.yaml', import.meta.url), 'utf8')) as { paths: Record<string, unknown> }).paths,
).sort((a, b) => a.localeCompare(b));
