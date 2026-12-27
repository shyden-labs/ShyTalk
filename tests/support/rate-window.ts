/**
 * How long to wait so a run of `neededMs` fits in one rate-limit window of `periodMs` (shyden-labs/ShyTalk#720).
 * Cloudflare's local rate limiter aligns its windows to the wall clock (Miniflare's RateLimiterObject:
 * `epoch = Math.floor(Date.now() / (period * 1e3))`), so a run crossing a boundary is counted in two windows. This is a
 * wait on the clock, never a retry: it is under one window, and 0 when the run already fits.
 */
export function waitForOneWindow(now: number, periodMs: number, neededMs: number): number {
  if (neededMs > periodMs) throw new Error(`a run of ${neededMs} ms cannot fit in one ${periodMs} ms window`);
  const left = periodMs - (now % periodMs);
  return left >= neededMs ? 0 : left;
}
