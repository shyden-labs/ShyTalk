/**
 * WCAG 2.2 contrast ratio between two `#RRGGBB` colours
 * (https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio), so a document cannot
 * publish text the eye cannot read.
 */

const HEX = /^#[0-9a-f]{6}$/i;

/** A colour's relative luminance (https://www.w3.org/TR/WCAG22/#dfn-relative-luminance). */
function luminance(colour: string): number {
  if (!HEX.test(colour)) throw new Error(`contrastRatio: ${colour} is not #RRGGBB`);
  const [red, green, blue] = [1, 3, 5].map((at) => {
    const channel = Number.parseInt(colour.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

/** The ratio, from 1 to 21, the same whichever colour comes first. */
export function contrastRatio(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a) as [number, number];
  return (lighter + 0.05) / (darker + 0.05);
}

/** Whether `colour` is written `#RRGGBB`. */
export const isHexColour = (colour: unknown): colour is string => typeof colour === 'string' && HEX.test(colour);
