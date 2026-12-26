import { describe, it, expect } from 'vitest';
import { readdirSync } from 'node:fs';
import { SITE_PAGE_FILES } from '../support/site-pages.ts';
import { PAGE_FILES } from '../support/link-preview.ts';

/**
 * The site's pages are a declared list (shyden-labs/ShyTalk#685; the rule since
 * 2026-11-22: a test list declares the pages it expects, never derived from a
 * folder), so a page named here before its file exists fails its end-to-end
 * checks by name first. This test keeps the list and the folder in step.
 */

const onDisk = (): string[] =>
  readdirSync('apps/web/src/pages', { recursive: true, encoding: 'utf8' })
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('.astro'))
    .sort();

describe('the declared list of site pages', () => {
  it('declares every page file', () => {
    expect(onDisk().filter((file) => !SITE_PAGE_FILES.includes(file))).toEqual([]);
  });

  it('names no page without its file', () => {
    const files = onDisk();
    expect(SITE_PAGE_FILES.filter((file) => !files.includes(file))).toEqual([]);
  });

  it('names each page once', () => {
    expect(SITE_PAGE_FILES.filter((file, at) => SITE_PAGE_FILES.indexOf(file) !== at)).toEqual([]);
  });

  it('is the list the end-to-end checks read', () => {
    expect(PAGE_FILES).toBe(SITE_PAGE_FILES);
  });
});
