import { describe, it, expect } from 'vitest';
import { SHOW_CLOSED_TESTING, SHOW_ROADMAP, SHOW_SIGN_IN } from '../../apps/web/src/site.ts';

/**
 * The menu's hidden items and the footer's address (shyden-labs/ShyTalk#51 AC3):
 * the roadmap (shyden-labs/ShyTalk#38) and sign-in (release 3b) stay hidden
 * until their releases turn them on.
 */
describe('the site flags', () => {
  // Shyden 2026-11-29 (shyden-labs/ShyTalk#407): the live roadmap is promoted, so the menu and home show it.
  it('shows the roadmap', () => {
    expect(SHOW_ROADMAP).toBe(true);
  });

  it('hides sign-in', () => {
    expect(SHOW_SIGN_IN).toBe(false);
  });

  // Shyden 2026-11-29 (shyden-labs/ShyTalk#411): no link to closed testing until it collects requests.
  it('hides the closed-testing links', () => {
    expect(SHOW_CLOSED_TESTING).toBe(false);
  });
});
