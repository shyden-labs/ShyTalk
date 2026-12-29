/**
 * Sign in with Apple as the sign-in page draws it (shyden-labs/ShyTalk#712). Apple's script draws its own button with
 * inline styles, which the page's style policy refuses (DEV, 29 Dec 2026), so the page draws a custom button by Apple's
 * rules (Human Interface Guidelines, Sign in with Apple, "Creating a custom Sign in with Apple button"): only Apple's
 * title, Apple's logo, logo and title both black or both white, the white style on a dark background, at least 140 by
 * 30 px. Read inside the page by the same script on every browser and phone, so the end-to-end suite and its iPhone twin
 * judge the same thing.
 */
export interface AppleButtonLook {
  /** The button's text, trimmed. */
  title: string;
  /** Whether the button holds Apple's logo as an SVG. */
  logo: boolean;
  /** How many containers Apple's script could draw its own button into (`#appleid-signin`). */
  appleDrawn: number;
  /** The button's computed background colour, as `rgb(r, g, b)`. */
  background: string;
  /** The title's computed colour. */
  color: string;
  /** The logo's computed fill. */
  fill: string;
  /** Whether the button is at least 140 px wide. */
  wide: boolean;
  /** Whether the button is at least 30 px high. */
  high: boolean;
}

/** The page's own Sign in with Apple button. */
export const APPLE_BUTTON = '#apple-sign-in';

/** Run inside the page; returns its `AppleButtonLook`, or `null` when the page has no Apple button. */
export const APPLE_BUTTON_LOOK = `() => {
  const button = document.querySelector('${APPLE_BUTTON}');
  if (button === null) return null;
  const style = getComputedStyle(button);
  const path = button.querySelector('svg path');
  const box = button.getBoundingClientRect();
  return {
    title: (button.textContent ?? '').trim(),
    logo: button.querySelector('svg') !== null,
    appleDrawn: document.querySelectorAll('#appleid-signin').length,
    background: style.backgroundColor,
    color: style.color,
    fill: path === null ? '' : getComputedStyle(path).fill,
    wide: box.width >= 140,
    high: box.height >= 30,
  };
}`;

/** The look Apple's rules ask for on the page's navy, with `title` as Apple's title in the page's language. */
export function appleButtonLook(title: string): AppleButtonLook {
  return {
    title,
    logo: true,
    appleDrawn: 0,
    background: 'rgb(255, 255, 255)',
    color: 'rgb(0, 0, 0)',
    fill: 'rgb(0, 0, 0)',
    wide: true,
    high: true,
  };
}
