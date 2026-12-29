import { describe, expect, it } from 'vitest';
import { FREE_DAILY_LIMITS, levelOf, limitsFor, secondsToReset, utcDay, type Usage } from '../../workers/web/src/app/busy.ts';

/**
 * The busy levels (shyden-labs/ShyTalk#428): new sign-ups pause at 90% of any one of Cloudflare's free daily
 * limits, and Shyden is warned at 80%. Each limit has its own test, so a field the code forgets fails by name.
 */

const LIMITS: Usage = { workersRequests: 1000, d1RowsRead: 2000, d1RowsWritten: 4000, doRequests: 5000 };
const JUST_UNDER: Usage = { workersRequests: 799, d1RowsRead: 1599, d1RowsWritten: 3199, doRequests: 3999 };

describe('levelOf', () => {
  it('is ok just under 80% of every limit', () => {
    expect(levelOf(JUST_UNDER, LIMITS)).toBe('ok');
  });

  it('warns at exactly 80% of Workers requests', () => {
    expect(levelOf({ ...JUST_UNDER, workersRequests: 800 }, LIMITS)).toBe('warn');
  });

  it('warns at exactly 80% of D1 rows read', () => {
    expect(levelOf({ ...JUST_UNDER, d1RowsRead: 1600 }, LIMITS)).toBe('warn');
  });

  it('warns at exactly 80% of D1 rows written', () => {
    expect(levelOf({ ...JUST_UNDER, d1RowsWritten: 3200 }, LIMITS)).toBe('warn');
  });

  it('warns at exactly 80% of Durable Object requests', () => {
    expect(levelOf({ ...JUST_UNDER, doRequests: 4000 }, LIMITS)).toBe('warn');
  });

  it('pauses at exactly 90% of Workers requests', () => {
    expect(levelOf({ ...JUST_UNDER, workersRequests: 900 }, LIMITS)).toBe('pause');
  });

  it('pauses at exactly 90% of D1 rows read', () => {
    expect(levelOf({ ...JUST_UNDER, d1RowsRead: 1800 }, LIMITS)).toBe('pause');
  });

  it('pauses at exactly 90% of D1 rows written', () => {
    expect(levelOf({ ...JUST_UNDER, d1RowsWritten: 3600 }, LIMITS)).toBe('pause');
  });

  it('pauses at exactly 90% of Durable Object requests', () => {
    expect(levelOf({ ...JUST_UNDER, doRequests: 4500 }, LIMITS)).toBe('pause');
  });
});

describe('limitsFor', () => {
  it("is Cloudflare's free daily limits", () => {
    expect(FREE_DAILY_LIMITS).toEqual({
      workersRequests: 100_000,
      d1RowsRead: 5_000_000,
      d1RowsWritten: 100_000,
      doRequests: 100_000,
    });
  });

  it('scales every limit by BUSY_LIMITS_SCALE', () => {
    expect(limitsFor({ BUSY_LIMITS_SCALE: '0.0001' })).toEqual({
      workersRequests: 10,
      d1RowsRead: 500,
      d1RowsWritten: 10,
      doRequests: 10,
    });
  });

  it('never scales a limit below 1', () => {
    expect(limitsFor({ BUSY_LIMITS_SCALE: '0.000001' }).workersRequests).toBe(1);
  });

  it.each([undefined, '', '0', '-1', '2', 'abc'])('uses the real limits when BUSY_LIMITS_SCALE is %j', (scale) => {
    expect(limitsFor({ BUSY_LIMITS_SCALE: scale })).toEqual(FREE_DAILY_LIMITS);
  });
});

describe('the UTC day', () => {
  it('still names the 29th at 23:59:59Z', () => {
    expect(utcDay(new Date('2026-12-29T23:59:59Z'))).toBe('2026-12-29');
  });

  it('names the 30th from 00:00:00Z', () => {
    expect(utcDay(new Date('2026-12-30T00:00:00Z'))).toBe('2026-12-30');
  });

  it('resets 60 s after 23:59:00Z', () => {
    expect(secondsToReset(new Date('2026-12-29T23:59:00Z'))).toBe(60);
  });

  it('answers at least 1 s a moment before midnight', () => {
    expect(secondsToReset(new Date('2026-12-29T23:59:59.900Z'))).toBe(1);
  });
});
