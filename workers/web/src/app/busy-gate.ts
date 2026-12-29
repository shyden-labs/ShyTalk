/**
 * The busy gate on sign-ups (shyden-labs/ShyTalk#428): today's Cloudflare usage, cached in D1 for `CACHE_MS`, decides
 * whether new sign-ups pause (90% of any one free daily limit). Shyden is emailed once per level per UTC day.
 */
import type { MailMessage, MailResult } from '../../../../packages/mail/index.ts';
import { sendMail, type MailEnv } from '../mail.ts';
import type { Usage } from './busy.ts';
import { readUsage, type UsageEnv } from './cloudflare-usage.ts';

export interface BusyEnv extends UsageEnv, MailEnv {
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

/** Whether new sign-ups pause now. Not built yet: its integration tests are read red on CI first. */
export function signUpsBusy(env: BusyEnv, deps: BusyDeps = DEFAULT_DEPS): Promise<boolean> {
  return Promise.reject(new Error(`busy gate not built yet (${typeof env}, ${typeof deps})`));
}
