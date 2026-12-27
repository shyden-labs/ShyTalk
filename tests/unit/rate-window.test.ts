import { describe, expect, it } from 'vitest';
import { waitForOneWindow } from '../support/rate-window.ts';

/**
 * Cloudflare's local rate limiter counts in windows aligned to the wall clock (Miniflare's RateLimiterObject:
 * `epoch = Math.floor(Date.now() / (period * 1e3))`), so a run of starts crossing a minute boundary is counted in two
 * windows (shyden-labs/ShyTalk#720). The helper says how long to wait so the whole run fits in one window.
 */
describe('waitForOneWindow', () => {
  const MINUTE = 60_000;

  it('waits for nothing when the run fits in what is left of the window', () => {
    expect(waitForOneWindow(10 * MINUTE + 1_000, MINUTE, 5_000)).toBe(0);
  });

  it('waits for nothing when exactly the run is left', () => {
    expect(waitForOneWindow(10 * MINUTE + 55_000, MINUTE, 5_000)).toBe(0);
  });

  it('waits until the next window begins when less than the run is left', () => {
    expect(waitForOneWindow(10 * MINUTE + 55_001, MINUTE, 5_000)).toBe(4_999);
  });

  it('never waits a whole window or more', () => {
    expect(waitForOneWindow(10 * MINUTE + 59_999, MINUTE, 5_000)).toBe(1);
  });

  it('refuses a run longer than one window, which no wait can fit', () => {
    expect(() => waitForOneWindow(0, MINUTE, MINUTE + 1)).toThrow('a run of 60001 ms cannot fit in one 60000 ms window');
  });
});
