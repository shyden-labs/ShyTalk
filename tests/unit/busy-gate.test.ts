import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MailMessage, MailResult } from '../../packages/mail/index.ts';
import { FREE_DAILY_LIMITS, type Usage } from '../../workers/web/src/app/busy.ts';
import { signUpsBusy, type BusyDeps, type BusyEnv } from '../../workers/web/src/app/busy-gate.ts';

/**
 * The busy gate's alert email (shyden-labs/ShyTalk#428, plan Task 3 Steps 3-4). D1 and mail are stood in; the gate's
 * reads and caching are proven on a real D1 in tests/integration/busy-gate.test.ts.
 */

const NOW = new Date('2026-12-29T12:00:00.000Z');

interface Statement {
  sql: string;
  values: unknown[];
}

interface StoredRow {
  read_at: number;
  workers_requests: number;
  d1_rows_read: number;
  d1_rows_written: number;
  do_requests: number;
}

/** A D1 stand-in: today's `stored` reading (none by default), and `alertChanges` rows changed by the alert's insert. */
function fakeDb(alertChanges: number, stored: StoredRow | null = null) {
  const ran: Statement[] = [];
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    first: () => {
      ran.push({ sql, values });
      return Promise.resolve(stored);
    },
    run: () => {
      ran.push({ sql, values });
      return Promise.resolve({ meta: { changes: sql.startsWith('INSERT INTO busy_alert') ? alertChanges : 1 } });
    },
  });
  return { db: { prepare: (sql: string) => statement(sql) }, ran };
}

function gate(reading: Usage, result: MailResult, alertChanges = 1, address: string | null = 'operator@example.test') {
  const { db, ran } = fakeDb(alertChanges);
  const mails: MailMessage[] = [];
  const env = { DB: db, ...(address === null ? {} : { OPERATOR_ALERT_EMAIL: address }) } as unknown as BusyEnv;
  const deps: BusyDeps = {
    now: () => NOW,
    read: () => Promise.resolve(reading),
    send: (_env, message) => {
      mails.push(message);
      return Promise.resolve(result);
    },
  };
  return { ask: () => signUpsBusy(env, deps), mails, ran };
}

const SENT: MailResult = { ok: true, messageId: 'm-1' };

/** Wraps a D1 stand-in so that running any statement starting with `prefix` rejects. */
function failingAt(db: ReturnType<typeof fakeDb>['db'], prefix: string) {
  return {
    prepare: (sql: string) => {
      const statement = db.prepare(sql);
      if (!sql.startsWith(prefix)) return statement;
      return { ...statement, bind: () => ({ ...statement.bind(), run: () => Promise.reject(new Error('disk full')) }) };
    },
  };
}

const nearlyFull: Usage = { workersRequests: 0, d1RowsRead: 0, d1RowsWritten: FREE_DAILY_LIMITS.d1RowsWritten * 0.95, doRequests: 0 };
const FAILED: MailResult = { ok: false, reason: 'unavailable' };
const none: Usage = { workersRequests: 0, d1RowsRead: 0, d1RowsWritten: 0, doRequests: 0 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the busy alert email', () => {
  it('goes to the operator, naming the level, the percentage and the limit', async () => {
    const run = gate({ ...none, d1RowsWritten: FREE_DAILY_LIMITS.d1RowsWritten * 0.93 }, SENT);
    expect(await run.ask()).toBe(true);
    expect(run.mails).toHaveLength(1);
    expect(run.mails[0]?.to).toBe('operator@example.test');
    expect(run.mails[0]?.subject).toBe('ShyTalk: pause at 93% of D1 rows written');
    expect(run.ran.find((statement) => statement.sql.startsWith('UPDATE busy_alert SET sent = 1'))?.values).toEqual([
      '2026-12-29',
      'pause',
    ]);
  });

  it('names the warn level below 90%', async () => {
    const run = gate({ ...none, workersRequests: FREE_DAILY_LIMITS.workersRequests * 0.85 }, SENT);
    expect(await run.ask()).toBe(false);
    expect(run.mails[0]?.subject).toBe('ShyTalk: warn at 85% of Workers requests');
  });

  it('is not sent when the day already has that alert', async () => {
    const run = gate({ ...none, doRequests: FREE_DAILY_LIMITS.doRequests * 0.95 }, SENT, 0);
    expect(await run.ask()).toBe(true);
    expect(run.mails).toHaveLength(0);
  });

  it('is not sent, and says so, when no operator address is set', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const run = gate({ ...none, d1RowsRead: FREE_DAILY_LIMITS.d1RowsRead * 0.95 }, SENT, 1, null);
    expect(await run.ask()).toBe(true);
    expect(run.mails).toHaveLength(0);
    expect(warn).toHaveBeenCalledWith('busy: no OPERATOR_ALERT_EMAIL');
    expect(run.ran.some((statement) => statement.sql.startsWith('INSERT INTO busy_alert'))).toBe(false);
  });

  it('that fails keeps its day row, so it is tried again only after 5 minutes, and is logged by name', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const run = gate({ ...none, workersRequests: FREE_DAILY_LIMITS.workersRequests * 0.9 }, FAILED);
    expect(await run.ask()).toBe(true);
    expect(run.ran.some((statement) => statement.sql.includes('busy_alert') && !statement.sql.startsWith('INSERT'))).toBe(false);
    expect(error).toHaveBeenCalledWith('busy: alert not sent', 'pause', 'unavailable');
  });

  it('is not sent below 80%', async () => {
    const run = gate({ ...none, workersRequests: FREE_DAILY_LIMITS.workersRequests * 0.79 }, SENT);
    expect(await run.ask()).toBe(false);
    expect(run.mails).toHaveLength(0);
    expect(run.ran.some((statement) => statement.sql.startsWith('INSERT INTO busy_alert'))).toBe(false);
  });
});

const CACHE_MS = 300_000;

function storedRow(readAt: number, d1RowsWritten: number): StoredRow {
  return { read_at: readAt, workers_requests: 0, d1_rows_read: 0, d1_rows_written: d1RowsWritten, do_requests: 0 };
}

function gateWithStored(stored: StoredRow | null, reading: Usage | null) {
  const { db, ran } = fakeDb(1, stored);
  const env = { DB: db, OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
  const read = vi.fn<BusyDeps['read']>(() => Promise.resolve(reading));
  const deps: BusyDeps = { now: () => NOW, read, send: () => Promise.resolve(SENT) };
  return { ask: () => signUpsBusy(env, deps), read, ran };
}

describe("the busy gate's reading", () => {
  it('uses a stored reading under 5 minutes old without asking the analytics', async () => {
    const run = gateWithStored(storedRow(NOW.getTime() - CACHE_MS + 1, FREE_DAILY_LIMITS.d1RowsWritten * 0.95), none);
    expect(await run.ask()).toBe(true);
    expect(run.read).not.toHaveBeenCalled();
  });

  it('asks the analytics again once the stored reading is 5 minutes old', async () => {
    const run = gateWithStored(storedRow(NOW.getTime() - CACHE_MS, FREE_DAILY_LIMITS.d1RowsWritten * 0.95), none);
    expect(await run.ask()).toBe(false);
    expect(run.read).toHaveBeenCalledTimes(1);
  });

  it("uses today's stale reading when the analytics cannot be read, and keeps it another 5 minutes", async () => {
    const run = gateWithStored(storedRow(NOW.getTime() - CACHE_MS * 3, FREE_DAILY_LIMITS.d1RowsWritten * 0.95), null);
    expect(await run.ask()).toBe(true);
    expect(run.ran.find((statement) => statement.sql.startsWith('UPDATE usage_reading'))?.values).toEqual([NOW.getTime(), '2026-12-29']);
  });

  it('never pauses when the usage is unknown, storing nothing', async () => {
    const run = gateWithStored(null, null);
    expect(await run.ask()).toBe(false);
    expect(run.ran.some((statement) => !statement.sql.startsWith('SELECT'))).toBe(false);
  });

  it('fails open, naming why, when the analytics read throws (shyden-labs/ShyTalk#746)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db } = fakeDb(1, null);
    const env = { DB: db, OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
    const read = vi.fn<BusyDeps['read']>(() => Promise.reject(new TypeError('boom')));
    expect(await signUpsBusy(env, { now: () => NOW, read, send: () => Promise.resolve(SENT) })).toBe(false);
    expect(logged).toHaveBeenCalledWith('busy: gate failed open', 'TypeError: boom');
  });

  it('fails open, naming why, when the database throws', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const db = {
      prepare: () => {
        throw new Error('no database');
      },
    };
    const env = { DB: db, OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
    expect(await signUpsBusy(env, { now: () => NOW, read: () => Promise.resolve(none), send: () => Promise.resolve(SENT) })).toBe(false);
    expect(logged).toHaveBeenCalledWith('busy: gate failed open', 'Error: no database');
  });

  it.each([
    ['the alert claim', 'INSERT INTO busy_alert'],
    ['the alert sent mark', 'UPDATE busy_alert'],
    ['storing the fresh reading', 'INSERT INTO usage_reading'],
  ])('still pauses at 95 percent when %s fails, naming why', async (_what, failing) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db } = fakeDb(1);
    const env = { DB: failingAt(db, failing), OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
    const deps: BusyDeps = { now: () => NOW, read: () => Promise.resolve(nearlyFull), send: () => Promise.resolve(SENT) };
    expect(await signUpsBusy(env, deps)).toBe(true);
    expect(logged).toHaveBeenCalledWith(expect.stringMatching(/^busy: .+ failed$/), 'Error: disk full');
  });

  it('still pauses at 95% when the mail send throws, naming why', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db } = fakeDb(1);
    const env = { DB: db, OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
    const deps: BusyDeps = { now: () => NOW, read: () => Promise.resolve(nearlyFull), send: () => Promise.reject(new Error('disk full')) };
    expect(await signUpsBusy(env, deps)).toBe(true);
    expect(logged).toHaveBeenCalledWith('busy: alert failed', 'Error: disk full');
  });

  it("still pauses on today's stale reading when keeping it fails, naming why", async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db } = fakeDb(0, storedRow(NOW.getTime() - CACHE_MS * 3, FREE_DAILY_LIMITS.d1RowsWritten * 0.95));
    const env = { DB: failingAt(db, 'UPDATE usage_reading'), OPERATOR_ALERT_EMAIL: 'operator@example.test' } as unknown as BusyEnv;
    const deps: BusyDeps = { now: () => NOW, read: () => Promise.resolve(null), send: () => Promise.resolve(SENT) };
    expect(await signUpsBusy(env, deps)).toBe(true);
    expect(logged).toHaveBeenCalledWith('busy: storing the reading failed', 'Error: disk full');
  });

  it('uses the real clock when no stand-ins are given', async () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { db, ran } = fakeDb(1, storedRow(NOW.getTime(), 0));
      expect(await signUpsBusy({ DB: db } as unknown as BusyEnv)).toBe(false);
      expect(ran[0]?.values).toEqual(['2026-12-29']);
    } finally {
      vi.useRealTimers();
    }
  });
});
