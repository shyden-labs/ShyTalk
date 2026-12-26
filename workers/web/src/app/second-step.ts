/**
 * The second step at sign-in (shyden-labs/ShyTalk#677,
 * docs/superpowers/specs/2026-12-26-second-step-sign-in-design.md): a member
 * holding a passkey or an authenticator gets a challenge after Google, Apple
 * or an email code, never a session, and answers it with one of them or a
 * recovery code.
 */
import type { ShyTalkAuth } from '../auth/better-auth.ts';
import type { SignInEnv } from './sign-in.ts';

/** How long a challenge lives: Better Auth's two-factor default (`twoFactorCookieMaxAge`, 600 s). */
export const SECOND_STEP_TTL_MS = 600_000;

export type SecondStepMethod = 'passkey' | 'totp' | 'recovery-code';

/** Compile-only stand-ins until the code is built (red-first, shyden-labs/ShyTalk#677). */
const notBuilt = (): never => {
  throw new Error('not built');
};

export const secondStepsOf: (env: SignInEnv, userId: string) => Promise<SecondStepMethod[]> = notBuilt;

export const issueChallenge: (env: SignInEnv, userId: string, email: string, now: number, token: () => string) => Promise<string> =
  notBuilt;

export const takeChallenge: (env: SignInEnv, challenge: unknown, now: number) => Promise<{ userId: string; email: string } | null> =
  notBuilt;

export const spendChallenge: (env: SignInEnv, challenge: string, now: number) => Promise<boolean> = notBuilt;

export const firstStepDone: (
  env: SignInEnv,
  auth: ShyTalkAuth,
  user: { id: string; email: string },
  detail: Record<string, unknown>,
  now: number,
  token: () => string,
) => Promise<Response> = notBuilt;
