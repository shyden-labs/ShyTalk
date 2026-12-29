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

/** A D1 stand-in: no stored reading, and `alertChanges` rows changed by the alert's insert. */
function fakeDb(alertChanges: number) {
  const ran: Statement[] = [];
  const statement = (sql: string, values: unknown[] = []) => ({
    bind: (...bound: unknown[]) => statement(sql, bound),
    first: () => {
      ran.push({ sql, values });
      return Promise.resolve(null);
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
