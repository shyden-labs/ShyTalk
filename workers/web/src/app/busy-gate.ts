/**
 * The busy gate on sign-ups (shyden-labs/ShyTalk#428): today's Cloudflare usage, cached in D1 for `CACHE_MS`, decides
 * whether new sign-ups pause (90% of any one free daily limit). Shyden is emailed once per level per UTC day.
 */
import type { MailMessage, MailResult } from '../../../../packages/mail/index.ts';
import { sendMail, type MailEnv } from '../mail.ts';
import { levelOf, limitsFor, utcDay, type BusyLevel, type Usage } from './busy.ts';
import { readUsage, type UsageEnv } from './cloudflare-usage.ts';

interface BusyStatement {
  first<T>(): Promise<T | null>;
  run(): Promise<{ meta: { changes: number } }>;
}

/** The part of D1 the gate uses; also the mail sender's audit database. */
export interface BusyDatabase {
  prepare(sql: string): { bind(...values: unknown[]): BusyStatement };
  batch(statements: unknown[]): Promise<unknown>;
}

export interface BusyEnv extends UsageEnv, MailEnv {
  DB: BusyDatabase;
  BUSY_LIMITS_SCALE?: string | undefined;
  OPERATOR_ALERT_EMAIL?: string | undefined;
}

export interface BusyDeps {
  now: () => Date;
  read: (env: UsageEnv, now: Date) => Promise<Usage | null>;
  send: (env: MailEnv, message: MailMessage) => Promise<MailResult>;
}

/** How long a stored reading is used before the analytics are read again. */
export const CACHE_MS = 300_000;

const DEFAULT_DEPS: BusyDeps = { now: () => new Date(), read: readUsage, send: sendMail };

const LIMIT_NAMES: Readonly<Record<keyof Usage, string>> = {
  workersRequests: 'Workers requests',
  d1RowsRead: 'D1 rows read',
  d1RowsWritten: 'D1 rows written',
  doRequests: 'Durable Objects requests',
};

interface StoredReading {
  read_at: number;
  workers_requests: number;
  d1_rows_read: number;
  d1_rows_written: number;
  do_requests: number;
}

/** Today's usage: the stored reading while it is under `CACHE_MS` old, otherwise a fresh read, stored. */
async function todaysUsage(env: BusyEnv, deps: BusyDeps, now: Date, day: string): Promise<Usage | null> {
  const stored = await env.DB.prepare(
    'SELECT read_at, workers_requests, d1_rows_read, d1_rows_written, do_requests FROM usage_reading WHERE day = ?',
  )
    .bind(day)
    .first<StoredReading>();
  if (stored !== null && now.getTime() - stored.read_at < CACHE_MS)
    return {
      workersRequests: stored.workers_requests,
      d1RowsRead: stored.d1_rows_read,
      d1RowsWritten: stored.d1_rows_written,
      doRequests: stored.do_requests,
    };

  const usage = await deps.read(env, now);
  if (usage === null) return null;
  await env.DB.prepare(
    `INSERT INTO usage_reading (day, read_at, workers_requests, d1_rows_read, d1_rows_written, do_requests)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT (day) DO UPDATE SET read_at = excluded.read_at, workers_requests = excluded.workers_requests,
       d1_rows_read = excluded.d1_rows_read, d1_rows_written = excluded.d1_rows_written, do_requests = excluded.do_requests`,
  )
    .bind(day, now.getTime(), usage.workersRequests, usage.d1RowsRead, usage.d1RowsWritten, usage.doRequests)
    .run();
  return usage;
}

/** The limit closest to running out, and how much of it is spent, in whole percent. */
function tightest(usage: Usage, limits: Usage): { name: string; percent: number } {
  const measures = Object.keys(LIMIT_NAMES) as (keyof Usage)[];
  const measure = measures.reduce((best, next) => (usage[next] / limits[next] > usage[best] / limits[best] ? next : best));
  return { name: LIMIT_NAMES[measure], percent: Math.floor((usage[measure] * 100) / limits[measure]) };
}

/** Emails the operator once per level per UTC day; a failed send gives the day's row back so a later sign-up sends it. */
async function alert(env: BusyEnv, deps: BusyDeps, level: Exclude<BusyLevel, 'ok'>, usage: Usage, limits: Usage, now: Date, day: string) {
  const to = env.OPERATOR_ALERT_EMAIL;
  if (!to) {
    console.warn('busy: no OPERATOR_ALERT_EMAIL');
    return;
  }
  const claimed = await env.DB.prepare('INSERT INTO busy_alert (day, level, sent_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING')
    .bind(day, level, now.getTime())
    .run();
  if (claimed.meta.changes !== 1) return;

  const { name, percent } = tightest(usage, limits);
  const action = level === 'pause' ? 'New sign-ups are paused until 00:00 UTC.' : 'New sign-ups pause at 90%.';
  const result = await deps.send(env, {
    to,
    subject: `ShyTalk: ${level} at ${String(percent)}% of ${name}`,
    text: `Today (${day}, UTC) has used ${String(percent)}% of Cloudflare's free daily ${name}. ${action}`,
  });
  if (result.ok) return;
  await env.DB.prepare('DELETE FROM busy_alert WHERE day = ? AND level = ?').bind(day, level).run();
  console.error('busy: alert not sent', level, result.reason);
}

/**
 * Whether new sign-ups pause now: at 90% of any one free daily limit. Unknown usage never pauses. The answer does not
 * depend on the alert email's outcome.
 */
export async function signUpsBusy(env: BusyEnv, deps: BusyDeps = DEFAULT_DEPS): Promise<boolean> {
  const now = deps.now();
  const day = utcDay(now);
  const usage = await todaysUsage(env, deps, now, day);
  if (usage === null) return false;
  const limits = limitsFor(env);
  const level = levelOf(usage, limits);
  if (level === 'ok') return false;
  await alert(env, deps, level, usage, limits, now, day);
  return level === 'pause';
}
