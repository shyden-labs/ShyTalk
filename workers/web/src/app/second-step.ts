/**
 * The second step at sign-in (shyden-labs/ShyTalk#677,
 * docs/superpowers/specs/2026-12-26-second-step-sign-in-design.md): a member
 * holding a passkey or an authenticator gets a challenge after Google, Apple
 * or an email code, never a session, and answers it with one of them or a
 * recovery code.
 */
import { parseCookies } from 'better-call';
import type { ShyTalkAuth } from '../auth/better-auth.ts';
import { json } from '../http.ts';
import { startSession, withSession } from './code-sign-in.ts';
import { tokenHash } from './email-code.ts';
import type { SignInEnv } from './sign-in.ts';

/** How long a challenge lives: Better Auth's two-factor default (`twoFactorCookieMaxAge`, 600 s). */
export const SECOND_STEP_TTL_MS = 600_000;

export type SecondStepMethod = 'passkey' | 'totp' | 'recovery-code';

/**
 * The cookie that carries the website's challenge (shyden-labs/ShyTalk#712), so
 * it never rides the address bar (RFC 9700). `__Secure-`, not `__Host-`, which
 * needs `Path=/`: this one goes only to the `/api/app` routes that answer a
 * second step, the passkey's `/api/app/passkey/sign-in/*` among them.
 */
export const SECOND_STEP_COOKIE = '__Secure-shytalk-second-step';

const SECOND_STEP_COOKIE_ATTRIBUTES = 'HttpOnly; Secure; Path=/api/app; SameSite=Strict';

/** Sets `challenge` for as long as it lives. */
export function secondStepCookie(challenge: string): string {
  return `${SECOND_STEP_COOKIE}=${challenge}; ${SECOND_STEP_COOKIE_ATTRIBUTES}; Max-Age=${SECOND_STEP_TTL_MS / 1000}`;
}

/** Removes the challenge cookie once its challenge is spent. */
export const spentChallengeCookie = `${SECOND_STEP_COOKIE}=; ${SECOND_STEP_COOKIE_ATTRIBUTES}; Max-Age=0`;

/**
 * The challenge an answer sends: the body's, as the app sends it, when it is a
 * non-empty string; else the website's cookie; else undefined.
 */
export function challengeOf(request: Request, body: Record<string, unknown> | null): unknown {
  const sent = body?.['challenge'];
  if (typeof sent === 'string' && sent !== '') return sent;
  const carried = parseCookies(request.headers.get('cookie') ?? '').get(SECOND_STEP_COOKIE);
  return carried === undefined || carried === '' ? undefined : carried;
}

interface D1Answer {
  results?: unknown[];
  meta: { changes: number };
}

const METHODS_SQL =
  'SELECT (SELECT COUNT(*) FROM passkey WHERE "userId" = ?) AS passkeys, (SELECT COUNT(*) FROM sign_in_method WHERE user_id = ?) AS totps, (SELECT COUNT(*) FROM recovery_code WHERE user_id = ? AND used_at IS NULL) AS codes';
const STORE_SQL = 'INSERT INTO one_time_token (token_hash, purpose, user_id, email, expires_at) VALUES (?, ?, ?, ?, ?)';
const FIND_SQL =
  "SELECT user_id, email, expires_at FROM one_time_token WHERE token_hash = ? AND purpose = 'second-step' AND used_at IS NULL";
const SPEND_SQL = "UPDATE one_time_token SET used_at = ? WHERE token_hash = ? AND purpose = 'second-step' AND used_at IS NULL";

/** Runs one statement and answers its D1 result. */
async function one(env: SignInEnv, sql: string, ...values: unknown[]): Promise<D1Answer> {
  const { DB } = env;
  const [answer] = (await DB.batch([DB.prepare(sql).bind(...values)])) as D1Answer[];
  return answer ?? { results: [], meta: { changes: 0 } };
}

/**
 * The second steps `userId` holds: a passkey, an authenticator, then recovery
 * codes. Recovery codes come with a method and never ask on their own.
 */
export async function secondStepsOf(env: SignInEnv, userId: string): Promise<SecondStepMethod[]> {
  const row = (await one(env, METHODS_SQL, userId, userId, userId)).results?.[0] as
    { passkeys: number; totps: number; codes: number } | undefined;
  if (row === undefined || (row.passkeys === 0 && row.totps === 0)) return [];
  const held: [SecondStepMethod, number][] = [
    ['passkey', row.passkeys],
    ['totp', row.totps],
    ['recovery-code', row.codes],
  ];
  return held.filter(([, count]) => count > 0).map(([method]) => method);
}

/** Stores a new challenge for `userId` and `email`, only as its hash, for 10 minutes; answers the challenge. */
export async function issueChallenge(env: SignInEnv, userId: string, email: string, now: number, token: () => string): Promise<string> {
  const challenge = token();
  await one(env, STORE_SQL, await tokenHash(challenge), 'second-step', userId, email, now + SECOND_STEP_TTL_MS);
  return challenge;
}

/** The member and address a live, unused challenge names, or null. */
export async function takeChallenge(env: SignInEnv, challenge: unknown, now: number): Promise<{ userId: string; email: string } | null> {
  if (typeof challenge !== 'string' || challenge === '') return null;
  const row = (await one(env, FIND_SQL, await tokenHash(challenge))).results?.[0] as
    { user_id: string; email: string; expires_at: number } | undefined;
  if (row === undefined || row.expires_at < now) return null;
  return { userId: row.user_id, email: row.email };
}

/** Marks the challenge used; true only for the one call that did, so two answers at one moment start one session. */
export async function spendChallenge(env: SignInEnv, challenge: string, now: number): Promise<boolean> {
  return (await one(env, SPEND_SQL, now, await tokenHash(challenge))).meta.changes === 1;
}

/** The first step's answer when a second step is due: a new challenge and the methods it may be answered with. */
export async function challengeAnswer(
  env: SignInEnv,
  user: { id: string; email: string },
  methods: SecondStepMethod[],
  now: number,
  token: () => string,
): Promise<Response> {
  const challenge = await issueChallenge(env, user.id, user.email, now, token);
  return json(200, { secondStep: { challenge, methods } });
}

/**
 * The end of every first step (Google, Apple, an email code): a challenge when
 * the member holds a second step, and no session; otherwise a session.
 */
export async function firstStepDone(
  env: SignInEnv,
  auth: ShyTalkAuth,
  user: { id: string; email: string },
  detail: Record<string, unknown>,
  now: number,
  token: () => string,
): Promise<Response> {
  const methods = await secondStepsOf(env, user.id);
  if (methods.length > 0) return challengeAnswer(env, user, methods, now, token);
  const started = await startSession(env, auth, user.id, detail);
  if (started instanceof Response) return started;
  return withSession(auth, started.token, { token: started.token, userId: user.id });
}
