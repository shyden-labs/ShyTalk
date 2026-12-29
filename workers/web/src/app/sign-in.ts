/**
 * App sign-in and sign-out (plan 4 Task 3, shyden-labs/ShyTalk#76):
 * `POST /api/app/sign-in/google {idToken}`, `POST /api/app/sign-in/apple
 * {idToken, nonce}` and `POST /api/app/sign-out`. Sign-in answers
 * `{token, userId}`; the app sends the token back as a bearer token.
 *
 * Better Auth runs D1 without transactions, so the audit row cannot share a
 * batch with the session (decision 222): sign-in writes it after the session
 * and, if that write fails, deletes the session and answers an error, so no
 * session exists without its row. Sign-out is a chain of rows sharing one
 * `chain` id (Shyden, 2026-11-05): `session.end.attempt` before the session
 * is touched, then `session.end.success`, or `session.end.failure` with the
 * error. No attempt row, no sign-out. The session's DELETE and the success
 * row share one D1 batch, so a chain with no outcome always means the person
 * is still signed in.
 */
import { busyAnswer, SIGN_UPS_CLOSED, signUpsOpen, type SignUpsEnv } from './signups.ts';
import { termsStatements } from './terms.ts';
import { LOCALES, type Locale } from '../../../../apps/web/src/i18n/t.ts';
import { LEGAL_VERSION } from '../../../../apps/web/src/legal/legal.ts';
import { APIError } from 'better-auth/api';
import { serializeCookie } from 'better-call';
import { audit, type AuditDatabase } from '../audit.ts';
import { json } from '../http.ts';
import { isMemberBlocked, listOf, type AuthEnv, type ShyTalkAuth } from '../auth/better-auth.ts';
import { appSession, signedOut } from './session.ts';
import { newToken } from './email-code.ts';
import { issueChallenge, secondStepsOf, type SecondStepMethod } from './second-step.ts';

/** The Workers rate-limiting binding (wrangler.json `ratelimits`). */
export interface RateLimit {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface SignInEnv extends AuthEnv, SignUpsEnv {
  DB: AuditDatabase<unknown> & { batch(statements: unknown[]): Promise<unknown> };
  /** Sign-in tries per account on one address: 10 a minute (shyden-labs/ShyTalk#400). */
  SIGN_IN_LIMIT: RateLimit;
  /** Sign-in tries per address, whatever the account: 60 a minute (shyden-labs/ShyTalk#400). */
  SIGN_IN_ADDRESS_LIMIT: RateLimit;
}

/** The limits a sign-in try counts against. */
export type SignInLimits = Pick<SignInEnv, 'SIGN_IN_LIMIT' | 'SIGN_IN_ADDRESS_LIMIT'>;

const addressOf = (request: Request): string => request.headers.get('cf-connecting-ip') ?? 'unknown';

/**
 * Whether a sign-in try may go ahead (Shyden 2026-11-29, shyden-labs/ShyTalk#400): it counts against the address alone
 * (60 a minute), and, when it names an account (an email, or `member:<id>`), against that account on that address
 * (10 a minute), so a class or a family sharing one connection is not locked out by each other's tries.
 */
export async function signInAllowed(env: SignInLimits, request: Request, account: string | null): Promise<boolean> {
  const address = addressOf(request);
  const [wide, own] = await Promise.all([
    env.SIGN_IN_ADDRESS_LIMIT.limit({ key: address }),
    account === null ? Promise.resolve({ success: true }) : env.SIGN_IN_LIMIT.limit({ key: `${address}|${account.trim().toLowerCase()}` }),
  ]);
  return wide.success && own.success;
}

export type Provider = 'google' | 'apple';

const methodNotAllowed = (): Response => new Response(null, { status: 405, headers: { allow: 'POST' } });

export interface Credentials {
  idToken: string;
  nonce?: string;
  /** The terms a first sign-in accepts (shyden-labs/ShyTalk#142): the current version, or null when none was sent. */
  terms: string | null;
  /** The language the app showed the terms in. */
  locale: Locale;
}

/**
 * The body's credentials; null when it is not what `provider` needs, or names terms or a language that are not
 * well formed; `terms_changed` when it names terms other than the current ones.
 */
async function credentials(request: Request, provider: Provider): Promise<Credentials | null | 'terms_changed'> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return null;
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return null;
  const { idToken, nonce, terms, locale = 'en' } = body as Record<string, unknown>;
  if (typeof idToken !== 'string' || idToken === '') return null;
  if (!LOCALES.includes(locale as Locale)) return null;
  if (terms !== undefined && (typeof terms !== 'string' || terms === '')) return null;
  if (terms !== undefined && terms !== LEGAL_VERSION) return 'terms_changed';
  const accepted = { terms: terms ?? null, locale: locale as Locale };
  if (provider === 'google') return { idToken, ...accepted };
  if (typeof nonce !== 'string' || nonce === '') return null;
  return { idToken, nonce, ...accepted };
}

/** Better Auth's refusal when an unknown identity did not ask to sign up (implicit sign-up is off). */
const isSignUpRefused = (error: APIError): boolean =>
  [error.message, (error.body as { message?: unknown } | undefined)?.message].includes('signup disabled');

const configured = (env: AuthEnv, provider: Provider): boolean =>
  listOf(provider === 'google' ? env.GOOGLE_CLIENT_IDS : env.APPLE_AUDIENCES).length > 0;

/**
 * `busy` is the busy gate (shyden-labs/ShyTalk#428), asked only when the request could make a member: while it says busy,
 * no member is made, but an existing member still signs in.
 */
export async function handleSignIn(
  request: Request,
  env: SignInEnv,
  auth: ShyTalkAuth,
  provider: Provider,
  busy: () => Promise<boolean>,
): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed();
  // A Google or Apple token cannot be guessed, so the try counts against the address alone.
  if (!(await signInAllowed(env, request, null))) return json(429, { error: 'slow_down' });
  if (!configured(env, provider)) return json(503, { error: 'sign_in_unavailable' });
  const given = await credentials(request, provider);
  if (given === null) return json(400, { error: 'bad_request' });
  if (given === 'terms_changed') return json(409, { error: 'terms_changed' });

  // A member is made only by a request naming the current terms while sign-ups are open (shyden-labs/ShyTalk#142, #314).
  // While ShyTalk is busy no member is made (shyden-labs/ShyTalk#428); an existing member still signs in.
  return outcomeAsJson(await decideProviderSignIn(env, auth, provider, given, busy));
}

/** What a Google or Apple sign-in came to (shyden-labs/ShyTalk#712): the app's route and the website's return each answer it their own way. */
export type ProviderOutcome =
  | { kind: 'signedIn'; token: string; userId: string }
  | { kind: 'secondStep'; challenge: string; methods: SecondStepMethod[] }
  | { kind: 'refused'; error: Refusal };

type Refusal = 'no_account' | 'sign_ups_closed' | 'terms_changed' | 'member_blocked' | 'sign_in_refused' | 'busy' | 'failed';

/**
 * The one decision for every Google and Apple sign-in (shyden-labs/ShyTalk#712). A member is made only by a request
 * naming the current terms while sign-ups are open (shyden-labs/ShyTalk#142, #314); while ShyTalk is busy no member is
 * made (shyden-labs/ShyTalk#428), but an existing member still signs in. `given.terms` other than the current ones is
 * refused: the website read them at its start, and a deploy since can have changed them.
 */
export async function decideProviderSignIn(
  env: SignInEnv,
  auth: ShyTalkAuth,
  provider: Provider,
  given: Credentials,
  busy: () => Promise<boolean>,
): Promise<ProviderOutcome> {
  if (given.terms !== null && given.terms !== LEGAL_VERSION) return refused('terms_changed');
  const paused = given.terms !== null && signUpsOpen(env) && (await busy());
  const requestSignUp = given.terms !== null && signUpsOpen(env) && !paused;
  const started = Date.now();
  const signedIn = await signInSocial(auth, provider, given, requestSignUp, paused);
  if ('kind' in signedIn) return signedIn;
  const signUp = given.terms !== null && requestSignUp ? { terms: given.terms, locale: given.locale, started } : null;
  return finishSignIn(env, auth, provider, signedIn, signUp);
}

const refused = (error: Refusal): ProviderOutcome => ({ kind: 'refused', error });

const REFUSAL_STATUS: Record<Exclude<Refusal, 'busy' | 'failed' | 'sign_ups_closed'>, number> = {
  no_account: 401,
  sign_in_refused: 401,
  member_blocked: 403,
  terms_changed: 409,
};

/** The app route's answer to an outcome, the same as before the decision moved (shyden-labs/ShyTalk#712). */
export function outcomeAsJson(outcome: ProviderOutcome): Response {
  if (outcome.kind === 'signedIn') return json(200, { token: outcome.token, userId: outcome.userId });
  if (outcome.kind === 'secondStep') return json(200, { secondStep: { challenge: outcome.challenge, methods: outcome.methods } });
  if (outcome.error === 'busy') return busyAnswer(new Date());
  if (outcome.error === 'failed') return json(500, { error: 'sign_in_failed' });
  if (outcome.error === 'sign_ups_closed') return json(403, SIGN_UPS_CLOSED);
  return json(REFUSAL_STATUS[outcome.error], { error: outcome.error });
}

type SignedIn = { token: string; user: { id: string; email: string; createdAt: Date | string } };

/** Asks Better Auth to sign the member in; a refusal comes back as its outcome. */
async function signInSocial(
  auth: ShyTalkAuth,
  provider: Provider,
  given: Credentials,
  requestSignUp: boolean,
  paused: boolean,
): Promise<SignedIn | ProviderOutcome> {
  try {
    const answer = await auth.api.signInSocial({
      body: {
        provider,
        idToken: { token: given.idToken, ...(given.nonce === undefined ? {} : { nonce: given.nonce }) },
        requestSignUp,
      },
    });
    if (!('token' in answer)) throw new Error('Better Auth answered an ID-token sign-in without a session');
    return answer;
  } catch (error) {
    return refusalOf(error, given, paused);
  }
}

/** The outcome of Better Auth's refusal of a sign-in; anything that is not a refusal is thrown on. */
function refusalOf(error: unknown, given: Credentials, paused: boolean): ProviderOutcome {
  if (isMemberBlocked(error)) return refused('member_blocked');
  if (!(error instanceof APIError)) throw error;
  if (!isSignUpRefused(error)) return refused('sign_in_refused');
  // No member holds this identity: the app shows the notice and asks again with the terms, unless sign-ups are closed.
  if (given.terms === null) return refused('no_account');
  return refused(paused ? 'busy' : 'sign_ups_closed');
}

/**
 * After Better Auth signed the member in: keeps the terms a new member accepted (`signUp`, when the request could make
 * one), then a member holding a second step gets a challenge, and the session Better Auth made goes first
 * (shyden-labs/ShyTalk#677). Whatever fails here, that session is deleted: none survives a refused or broken sign-in.
 */
async function finishSignIn(
  env: SignInEnv,
  auth: ShyTalkAuth,
  provider: Provider,
  signedIn: SignedIn,
  signUp: { terms: string; locale: Locale; started: number } | null,
): Promise<ProviderOutcome> {
  const context = await auth.$context;
  const actor = `user:${signedIn.user.id}`;
  // A member this call made keeps the terms they accepted; if that cannot be written, the member and session go.
  if (signUp !== null && new Date(signedIn.user.createdAt).getTime() >= signUp.started) {
    try {
      await env.DB.batch(termsStatements(env, signedIn.user.id, { version: signUp.terms, locale: signUp.locale, at: signUp.started }));
    } catch {
      await context.internalAdapter.deleteSession(signedIn.token);
      await context.internalAdapter.deleteUser(signedIn.user.id);
      return refused('failed');
    }
  }
  try {
    const methods = await secondStepsOf(env, signedIn.user.id);
    if (methods.length > 0) {
      await context.internalAdapter.deleteSession(signedIn.token);
      const challenge = await issueChallenge(env, signedIn.user.id, signedIn.user.email, Date.now(), newToken);
      return { kind: 'secondStep', challenge, methods };
    }
    await env.DB.batch([audit(env, { actor, action: 'session.start', subject: actor, detail: { provider } })]);
  } catch {
    await context.internalAdapter.deleteSession(signedIn.token);
    return refused('failed');
  }
  return { kind: 'signedIn', token: signedIn.token, userId: signedIn.user.id };
}

/**
 * Ends one session by its id. Written by ShyTalk rather than through Better
 * Auth's sign-out, so it can share a D1 batch with the success row: the
 * session ends and its row lands together, or neither (Shyden, 2026-11-05).
 * No session cache is configured, so the row is the whole session.
 */
export const END_SESSION_SQL = 'DELETE FROM session WHERE id = ?';

export async function handleSignOut(request: Request, env: SignInEnv, auth: ShyTalkAuth): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed();
  const session = await appSession(request, auth);
  if (session === null) return signedOut();
  const actor = `user:${session.userId}`;
  const chain = crypto.randomUUID();
  const row = (action: string, detail: Record<string, unknown> = {}): unknown =>
    audit(env, { actor, action: `session.end.${action}`, subject: actor, detail: { chain, ...detail } });

  try {
    await env.DB.batch([row('attempt')]);
  } catch {
    return json(500, { error: 'sign_out_failed' });
  }
  try {
    await env.DB.batch([env.DB.prepare(END_SESSION_SQL).bind(session.sessionId), row('success')]);
  } catch (error) {
    await env.DB.batch([row('failure', { error: String(error) })]).catch(() => undefined);
    return json(500, { error: 'sign_out_failed' });
  }
  // The website's browser drops the ended session's cookie too (shyden-labs/ShyTalk#287); the app keeps no cookie.
  const { name, attributes } = (await auth.$context).authCookies.sessionToken;
  const answer = json(200, { ok: true });
  answer.headers.append('set-cookie', serializeCookie(name, '', { ...attributes, maxAge: 0 }));
  return answer;
}
