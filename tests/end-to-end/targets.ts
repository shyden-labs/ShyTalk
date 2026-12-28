import { createHash } from 'node:crypto';

/**
 * The desktop browsers the site supports, each run in CI on every pull request
 * (Shyden's ruling 2026-11-05, shyden-labs/ShyTalk#109; Edge from shyden-labs/ShyTalk#239).
 * Each is a Playwright project of the same name from the shared package's
 * `desktopProjects`; the phones are shyden-labs/ShyTalk#112.
 */
export const E2E_TARGETS = ['chromium', 'firefox', 'webkit', 'msedge'] as const;

/** Where the CI end-to-end suite's stand-in for Oracle listens (tests/end-to-end/mail-stand-in.ts). */
export const MAIL_STAND_IN_PORT = 8788;

/** Where the CI end-to-end suite's stand-in for GitHub's API listens (tests/end-to-end/github-stand-in.ts; shyden-labs/ShyTalk#321). */
export const GITHUB_STAND_IN_PORT = 8790;

/**
 * The roadmap webhook's secret for one CI end-to-end run (shyden-labs/ShyTalk#321): the run's door secret hashed under its
 * own label, so the Worker and every Playwright process, each of which reads this file afresh, agree on it with
 * nothing more to pass.
 */
export function roadmapWebhookSecret(doorSecret: string): string {
  return createHash('sha256').update(`shytalk-e2e-roadmap-webhook:${doorSecret}`).digest('hex');
}

/**
 * The secret the live roadmap test signs its delivery with: the phone run's (DEV's own, as E2E_ROADMAP_WEBHOOK_SECRET),
 * else the CI run's, made from its door secret; failing by name when neither is set.
 */
export function e2eWebhookSecret(env: Record<string, string | undefined> = process.env): string {
  const given = env.E2E_ROADMAP_WEBHOOK_SECRET ?? '';
  if (given !== '') return given;
  const door = env.E2E_DOOR_SECRET ?? '';
  if (door !== '') return roadmapWebhookSecret(door);
  throw new Error('neither E2E_ROADMAP_WEBHOOK_SECRET nor E2E_DOOR_SECRET is set: the live roadmap test cannot sign a delivery');
}

/**
 * ShyDesk's callback secret for one CI end-to-end run (shyden-labs/ShyTalk#343): the run's door secret hashed under its own
 * label, as the roadmap webhook's is, so the Worker and every Playwright process agree on it.
 */
export function shydeskCallbackSecret(doorSecret: string): string {
  return createHash('sha256').update(`shytalk-e2e-shydesk-callback:${doorSecret}`).digest('hex');
}

/**
 * The secret the sign-in journeys sign their suspension with: the phone run's (DEV's own, as
 * E2E_SHYDESK_CALLBACK_SECRET), else the CI run's, made from its door secret; failing by name when neither is set.
 */
export function e2eShydeskSecret(env: Record<string, string | undefined> = process.env): string {
  const given = env.E2E_SHYDESK_CALLBACK_SECRET ?? '';
  if (given !== '') return given;
  const door = env.E2E_DOOR_SECRET ?? '';
  if (door !== '') return shydeskCallbackSecret(door);
  throw new Error('neither E2E_SHYDESK_CALLBACK_SECRET nor E2E_DOOR_SECRET is set: the sign-in journey cannot sign a suspension');
}

/** The two kinds of account the staff pages' tests sign in as (shyden-labs/ShyTalk#692): staff, and a member who is not. */
export type E2eRole = 'staff' | 'member';

/** An account the CI end-to-end run seeds into its local database before the Worker starts (shyden-labs/ShyTalk#692). */
export interface E2eAccount {
  id: string;
  email: string;
}

/**
 * The seeded account of `role` for one browser (shyden-labs/ShyTalk#692 AC1). Each browser has its own: the four run at
 * once against one Worker, and an authenticator code is taken once, at a step above the last (RFC 6238 section 5.2),
 * so a shared account would refuse the browsers that sign in after the first within the same 30 seconds.
 */
export function e2eAccount(role: E2eRole, browser: string): E2eAccount {
  return { id: `e2e-${role}-${browser}`, email: `e2e-${role}-${browser}@example.com` };
}

/**
 * The authenticator key of a seeded account for one CI end-to-end run (shyden-labs/ShyTalk#692): 20 bytes (RFC 4226's
 * recommended length) of the run's door secret hashed under the account's id, so the seeding config and every Playwright
 * process agree on it with nothing more to pass.
 */
export function e2eAuthenticatorKey(doorSecret: string, accountId: string): Uint8Array<ArrayBuffer> {
  const digest = createHash('sha256').update(`shytalk-e2e-authenticator:${accountId}:${doorSecret}`).digest();
  return new Uint8Array(digest.subarray(0, 20));
}
