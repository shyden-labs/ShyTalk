/**
 * One look on every page (shyden-labs/ShyTalk#410): Shyden ruled on 2026-11-29 that every page wears the holding
 * home's navy brand look, whatever the visitor's light or dark setting. So the site's tokens are the brand's night
 * colours in both schemes, no colour-scheme query swaps them, every page takes the brand font, and each text token
 * reads at 4.5:1 or more on the navy.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** site.css with its comments taken out, so a comment never hides a rule. */
const CSS = readFileSync(new URL('../../apps/web/public/styles/site.css', import.meta.url), 'utf8').replaceAll(/\/\*[\s\S]*?\*\//g, '');
const BASE = readFileSync(new URL('../../apps/web/src/layouts/Base.astro', import.meta.url), 'utf8');

const NAVY = '#16123a';

/** The custom properties set in a block of declarations, by name. */
function tokens(block: string): Map<string, string> {
  return new Map(
    [...block.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6})\s*;/gi)].map(([, name, value]) => [name ?? '', (value ?? '').toLowerCase()]),
  );
}

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  for (const [, selectors, body] of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if ((selectors ?? '').trim() === selector) return body ?? '';
  }
  return '';
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.039_28 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function ratio(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

const ROOT = tokens(/:root\s*\{([^}]*)\}/.exec(CSS)?.[1] ?? '');

describe('the site theme', () => {
  it('sets the page to the brand navy', () => {
    expect(ROOT.get('--paper')).toBe(NAVY);
  });

  it('never swaps the page colours for a colour scheme', () => {
    const swapped = [...CSS.matchAll(/prefers-color-scheme:\s*(?:light|dark)\)\s*\{\s*:root\s*\{([^}]*)\}/g)].flatMap(([, block]) =>
      [...tokens(block ?? '').keys()].filter((name) => ['--paper', '--ink', '--accent', '--muted', '--error'].includes(name)),
    );
    expect(swapped).toEqual([]);
  });

  it('tells the browser the page is dark, so its own controls draw dark', () => {
    expect(/:root\s*\{[^}]*color-scheme:\s*dark\s*;/.exec(CSS)).not.toBeNull();
  });

  it.each(['--ink', '--muted', '--accent', '--error'])('reads %s at 4.5:1 or more on the navy', (name) => {
    const value = ROOT.get(name);
    expect(value, `${name} is set`).toBeDefined();
    expect(ratio(value ?? '#16123a', NAVY)).toBeGreaterThanOrEqual(4.5);
  });

  it('sets every page in the brand font', () => {
    expect(rule('body')).toMatch(/font-family:\s*Outfit,/);
    expect(BASE).toContain("import '@fontsource/outfit/500.css';");
    expect(BASE).toContain("import '@fontsource/outfit/800.css';");
  });
});
