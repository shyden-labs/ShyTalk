import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { MailMessage, MailResult } from '../../packages/mail/index.ts';
import { FREE_DAILY_LIMITS, type Usage } from '../../workers/web/src/app/busy.ts';
import { signUpsBusy, type BusyDeps, type BusyEnv } from '../../workers/web/src/app/busy-gate.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * The busy gate on a real D1 (shyden-labs/ShyTalk#428, plan Task 3): the tables migrations/0016_busy_usage.sql makes,
 * with the analytics read and the operator's email counted at the gate's own seams.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let env: BusyEnv;

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  env = { ...local, OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await local.DB.prepare('DELETE FROM usage_reading').run();
  await local.DB.prepare('DELETE FROM busy_alert').run();
});

afterAll(async () => {
  await dispose();
});

const NOW = new Date('2026-12-29T12:00:00.000Z');
const MINUTE = 60_000;

/** A day's usage at `fraction` of the Workers request limit, the other limits untouched. */
const at = (fraction: number): Usage => ({
  workersRequests: Math.round(FREE_DAILY_LIMITS.workersRequests * fraction),
  d1RowsRead: 0,
  d1RowsWritten: 0,
  doRequests: 0,
});

interface Counted {
  deps: BusyDeps;
  reads: () => number;
  mails: MailMessage[];
}

function counted(now: Date, reading: Usage | null): Counted {
  let reads = 0;
  const mails: MailMessage[] = [];
  return {
    deps: {
      now: () => now,
      read: () => {
        reads += 1;
        return Promise.resolve(reading);
      },
      send: (_env, message): Promise<MailResult> => {
        mails.push(message);
        return Promise.resolve({ ok: true, messageId: `m-${String(mails.length)}` });
      },
    },
    reads: () => reads,
    mails,
  };
}

const store = (day: string, readAt: number, usage: Usage) =>
  local.DB.prepare(
    'INSERT INTO usage_reading (day, read_at, workers_requests, d1_rows_read, d1_rows_written, do_requests) VALUES (?, ?, ?, ?, ?, ?)',
  )
    .bind(day, readAt, usage.workersRequests, usage.d1RowsRead, usage.d1RowsWritten, usage.doRequests)
    .run();

const count = async (table: string, where = '1 = 1', ...values: unknown[]): Promise<number> =>
  (
    await local.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`)
      .bind(...values)
      .first<{ n: number }>()
  )?.n ?? -1;

const reading = (day: string) =>
  local.DB.prepare('SELECT read_at, workers_requests FROM usage_reading WHERE day = ?')
    .bind(day)
    .first<{ read_at: number; workers_requests: number }>();

describe('the busy gate on D1', () => {
  it('uses a reading stored a minute ago without reading the analytics', async () => {
    await store('2026-12-29', NOW.getTime() - MINUTE, at(0.95));
    const gate = counted(NOW, at(0.1));
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(true);
    expect.soft(gate.reads()).toBe(0);
  });

  it('reads the analytics once and replaces a reading six minutes old', async () => {
    await store('2026-12-29', NOW.getTime() - 6 * MINUTE, at(0.1));
    const gate = counted(NOW, at(0.2));
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(false);
    expect.soft(gate.reads()).toBe(1);
    expect.soft(await reading('2026-12-29')).toEqual({ read_at: NOW.getTime(), workers_requests: 20_000 });
    expect.soft(await count('usage_reading')).toBe(1);
  });

  it('pauses sign-ups at 90% of a limit and records the pause alert', async () => {
    const gate = counted(NOW, at(0.9));
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(true);
    expect.soft(await count('busy_alert', 'day = ? AND level = ?', '2026-12-29', 'pause')).toBe(1);
    expect.soft(gate.mails).toHaveLength(1);
  });

  it('keeps sign-ups open at 80% of a limit, with one warn alert', async () => {
    const gate = counted(NOW, at(0.8));
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(false);
    expect.soft(await count('busy_alert', 'day = ? AND level = ?', '2026-12-29', 'warn')).toBe(1);
    expect.soft(await count('busy_alert')).toBe(1);
    expect.soft(gate.mails).toHaveLength(1);
  });

  it('sends one pause email when two sign-ups ask at once at 90%', async () => {
    const gate = counted(NOW, at(0.9));
    const answers = await Promise.all([signUpsBusy(env, gate.deps), signUpsBusy(env, gate.deps)]);
    expect.soft(answers).toEqual([true, true]);
    expect.soft(await count('busy_alert', 'level = ?', 'pause')).toBe(1);
    expect.soft(gate.mails).toHaveLength(1);
  });

  it("does not let yesterday's pause pause today (AC3)", async () => {
    await store('2026-12-29', Date.parse('2026-12-29T23:59:00.000Z'), at(0.95));
    const gate = counted(new Date('2026-12-30T00:00:01.000Z'), at(0.1));
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(false);
    expect.soft(gate.reads()).toBe(1);
    expect.soft((await reading('2026-12-30'))?.workers_requests).toBe(10_000);
  });

  it('keeps sign-ups open and stores nothing when the analytics cannot be read', async () => {
    const gate = counted(NOW, null);
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(false);
    expect.soft(await count('usage_reading')).toBe(0);
    expect.soft(await count('busy_alert')).toBe(0);
    expect.soft(gate.mails).toHaveLength(0);
  });

  it('falls back to a stale reading from today when the analytics cannot be read, and keeps it for another 5 minutes', async () => {
    await store('2026-12-29', NOW.getTime() - 6 * MINUTE, at(0.95));
    const gate = counted(NOW, null);
    expect.soft(await signUpsBusy(env, gate.deps)).toBe(true);
    expect.soft(gate.reads()).toBe(1);
    expect.soft(await reading('2026-12-29')).toEqual({ read_at: NOW.getTime(), workers_requests: 95_000 });
  });

  it('tries a failed alert email again only after 5 minutes', async () => {
    let now = NOW;
    let sends = 0;
    const deps: BusyDeps = {
      now: () => now,
      read: () => Promise.resolve(at(0.9)),
      send: (): Promise<MailResult> => {
        sends += 1;
        return Promise.resolve({ ok: false, reason: 'unavailable' });
      },
    };
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect.soft(await signUpsBusy(env, deps)).toBe(true);
    now = new Date(NOW.getTime() + MINUTE);
    expect.soft(await signUpsBusy(env, deps)).toBe(true);
    expect.soft(sends).toBe(1);
    now = new Date(NOW.getTime() + 5 * MINUTE);
    expect.soft(await signUpsBusy(env, deps)).toBe(true);
    expect.soft(sends).toBe(2);
    expect.soft(await count('busy_alert', 'level = ?', 'pause')).toBe(1);
    expect.soft(error).toHaveBeenCalledWith('busy: alert not sent', 'pause', 'unavailable');
  });
});
