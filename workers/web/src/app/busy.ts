/**
 * How close today is to one of Cloudflare's free daily limits (shyden-labs/ShyTalk#428). Shyden is warned at 80% of
 * any one limit and new sign-ups pause at 90%; every limit resets at 00:00 UTC.
 */

/** A day's usage, or a day's limits, of what ShyTalk spends on Cloudflare's free plan. */
export interface Usage {
  workersRequests: number;
  d1RowsRead: number;
  d1RowsWritten: number;
  doRequests: number;
}

/**
 * Cloudflare's free daily limits, read 29 Dec 2026: developers.cloudflare.com/workers/platform/limits/,
 * developers.cloudflare.com/d1/platform/pricing/ and developers.cloudflare.com/durable-objects/platform/pricing/.
 */
export const FREE_DAILY_LIMITS: Readonly<Usage> = Object.freeze({
  workersRequests: 100_000,
  d1RowsRead: 5_000_000,
  d1RowsWritten: 100_000,
  doRequests: 100_000,
});

export type BusyLevel = 'ok' | 'warn' | 'pause';

const WARN_AT = 0.8;
const PAUSE_AT = 0.9;
const MEASURES = Object.keys(FREE_DAILY_LIMITS) as (keyof Usage)[];

/** Only a number above 0 and at most 1 scales the limits; anything else is no scale at all. */
function scaleOf(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null;
  const scale = Number(value);
  return scale > 0 && scale <= 1 ? scale : null;
}

/**
 * The limits to judge by: the free limits times BUSY_LIMITS_SCALE, which lets DEV prove the pause without spending
 * a real day's allowance. Unset or out of range means the real limits, never "pause everything".
 */
export function limitsFor(env: { BUSY_LIMITS_SCALE?: string | undefined }): Usage {
  const scale = scaleOf(env.BUSY_LIMITS_SCALE);
  if (scale === null) return { ...FREE_DAILY_LIMITS };
  const scaled = { ...FREE_DAILY_LIMITS };
  for (const measure of MEASURES) scaled[measure] = Math.max(1, Math.floor(FREE_DAILY_LIMITS[measure] * scale));
  return scaled;
}

/** The highest level that any one limit has reached. */
export function levelOf(usage: Usage, limits: Usage): BusyLevel {
  const highest = Math.max(...MEASURES.map((measure) => usage[measure] / limits[measure]));
  if (highest >= PAUSE_AT) return 'pause';
  return highest >= WARN_AT ? 'warn' : 'ok';
}

/** The UTC day of `now`, as `YYYY-MM-DD`. */
export const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** Whole seconds until the next 00:00 UTC, at least 1, for a `Retry-After` header (RFC 9110 section 10.2.3). */
export function secondsToReset(now: Date): number {
  const nextMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((nextMidnight - now.getTime()) / 1000));
}
