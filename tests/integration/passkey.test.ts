import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { handleCodeSignIn, sessionCookie, startSession } from '../../workers/web/src/app/code-sign-in.ts';
import { newToken, tokenHash } from '../../workers/web/src/app/email-code.ts';
import { prepareSetup } from '../../workers/web/src/app/finish-setup.ts';
import {
  auditPasskeySignIn,
  handlePasskey,
  undoSignUp,
  type PasskeyOperation,
  type PasskeyRouteDeps,
} from '../../workers/web/src/app/passkey.ts';
import { passkeyHooks, type PreparedPasskeys } from '../../workers/web/src/app/passkey-hooks.ts';
import { appSession } from '../../workers/web/src/app/session.ts';
import { setupIdentity, setupIdentityByHash, type SetupEnv } from '../../workers/web/src/app/setup-identity.ts';
import type { SignInEnv } from '../../workers/web/src/app/sign-in.ts';
import { codeVerifier, type ReadyEnv } from '../../workers/web/src/app/wiring.ts';
import { issuer } from '../support/id-tokens.ts';
import { assert, register } from '../support/webauthn.ts';
import { localDev, type LocalDevEnv } from './d1.ts';
import { issueChallenge, spendChallenge, takeChallenge } from '../../workers/web/src/app/second-step.ts';

/** The busy gate (shyden-labs/ShyTalk#428) saying sign-ups are open. */
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);

/**
 * A passkey on a real D1, through the real pieces as the router joins them
 * (plan 7 Task 5, shyden-labs/ShyTalk#134 AC1, with #133's sign-up token):
 * Better Auth's D1 adapter, the passkey table's foreign key on the user, the
 * hooks and prepareSetup. The software authenticator stands in for the phone.
 */

const ORIGIN = 'https://site.example.test';
const RP = 'site.example.test';

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let auth: ShyTalkAuth;
let env: SignInEnv & SetupEnv;
const prepared: PreparedPasskeys = new Map();
const REAL = { now: Date.now, newId: () => crypto.randomUUID(), busy: NOT_BUSY };

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  const settings = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: ORIGIN,
    BETTER_AUTH_SECRET: 'an-integration-secret-long-enough-for-better-auth',
    SIGNUPS_OPEN: 'true',
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
  } as const;
  env = {
    ...settings,
    DB: local.DB,
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  };
  const keys = (await issuer(inject('idTokenKeys'))).keys;
  auth = createAuth(settings, {
    database: local.DB,
    googleKeys: keys,
    appleKeys: keys,
    passkeys: passkeyHooks(
      {
        identityByHash: (hash) => setupIdentityByHash(env, hash, REAL),
        prepare: (identity) => prepareSetup(env, identity, 'passkey', Date.now()),
      },
      prepared,
    ),
  });
});

afterAll(async () => {
  await dispose();
});

function deps(request: Request): PasskeyRouteDeps {
  return {
    auth,
    prepared,
    limit: () => Promise.resolve(true),
    session: () => appSession(request, auth),
    identity: (session, token) => setupIdentity(env, session, token, REAL),
    startSession: (userId, detail) => startSession(env, auth, userId, detail),
    signedIn: (userId, sessionToken) => auditPasskeySignIn(env, auth, userId, sessionToken),
    sessionCookie: (token) => sessionCookie(auth, token),
    undoSignUp: (userId) => undoSignUp(env, userId),
    secondStep: {
      take: (challenge) => takeChallenge(env, challenge, Date.now()),
      spend: (challenge) => spendChallenge(env, challenge, Date.now()),
    },
    endSession: async (token) => {
      await (await auth.$context).internalAdapter.deleteSession(token);
    },
  };
}

/** A second step's challenge for the member, as Google, Apple or an email code would give (shyden-labs/ShyTalk#677). */
const secondStepFor = (userId: string): Promise<string> => issueChallenge(env, userId, 'passkey-person@example.test', Date.now(), newToken);

const call = (operation: PasskeyOperation, body: unknown, cookie = ''): Promise<Response> => {
  const request = new Request(`${ORIGIN}/api/app/passkey/${operation}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN, ...(cookie === '' ? {} : { cookie }) },
    body: JSON.stringify(body),
  });
  return handlePasskey(request, operation, deps(request));
};

const cookiesFrom = (response: Response): string =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ');

describe('a passkey on D1', () => {
  it('signs up with #133 token and a passkey, refuses a second registration with the spent token, then signs in with the passkey, and refuses the passkey and a recovery code once a suspension blocks the member', async () => {
    // A sign-up token carries the terms its code held (shyden-labs/ShyTalk#142).
    await local.DB.prepare(
      "INSERT INTO one_time_token (token_hash, purpose, user_id, email, expires_at, terms_version, terms_locale, terms_at) VALUES (?, 'sign-up', NULL, ?, ?, '2026-12-27', 'en', ?)",
    )
      .bind(await tokenHash('d1-sign-up'), 'passkey-person@example.test', Date.now() + 600_000, Date.now())
      .run();

    const options = await call('register/options', { token: 'd1-sign-up' });
    expect(options.status).toBe(200);
    const { challenge } = (await options.json()) as { challenge: string };
    const { credential, response } = await register({ rpId: RP, origin: ORIGIN, challenge });
    const registered = await call('register/verify', { response, token: 'd1-sign-up' }, cookiesFrom(options));
    expect(registered.status).toBe(200);
    const made = (await registered.json()) as { userId: string; token: string; recoveryCodes: string[] };
    expect(made.recoveryCodes).toHaveLength(10);
    // The spent sign-up token starts no second registration (shyden-labs/ShyTalk#180: was its own journey).
    expect((await call('register/options', { token: 'd1-sign-up' })).status).toBe(401);
    const signedUp = new Request(`${ORIGIN}/x`, { headers: { authorization: `Bearer ${made.token}` } });
    expect((await appSession(signedUp, auth))?.email).toBe('passkey-person@example.test');
    const stored = await local.DB.prepare('SELECT "userId", "publicKey" FROM passkey WHERE "userId" = ?')
      .bind(made.userId)
      .first<{ publicKey: string }>();
    expect(stored?.publicKey.length).toBeGreaterThan(0);

    const secondStep = await secondStepFor(made.userId);
    const signInOptions = await call('sign-in/options', { challenge: secondStep });
    const signIn = (await signInOptions.json()) as { challenge: string };
    const signedIn = await call(
      'sign-in/verify',
      { response: await assert(credential, { rpId: RP, origin: ORIGIN, challenge: signIn.challenge }), challenge: secondStep },
      cookiesFrom(signInOptions),
    );
    expect(signedIn.status).toBe(200);
    expect(((await signedIn.json()) as { userId: string }).userId).toBe(made.userId);
    const audited = await local.DB.prepare(
      "SELECT COUNT(*) AS n FROM audit WHERE subject = ? AND action IN ('user.create', 'method.add', 'method.use')",
    )
      .bind(`user:${made.userId}`)
      .first<{ n: number }>();
    expect(audited?.n).toBe(3);

    // A ShyDesk suspension blocks the member (shyden-labs/ShyTalk#343 AC1): the passkey and a recovery code are each
    // refused with 403 member_blocked, and no session row is written.
    await local.DB.prepare(
      "INSERT INTO punishment (id, user_id, key, label, blocks, starts_at, ends_at, report_ticket_id, appeal_url, issued_at) VALUES ('p-343', ?, 'suspend-7d', 'Suspended', 1, 0, NULL, 'tkt-343', 'https://site.example.test/appeal', '2026-11-26T00:00:00Z')",
    )
      .bind(made.userId)
      .run();
    const sessions = async (): Promise<number> =>
      (await local.DB.prepare('SELECT COUNT(*) AS n FROM "session" WHERE "userId" = ?').bind(made.userId).first<{ n: number }>())?.n ?? -1;
    const before = await sessions();
    const blockedStep = await secondStepFor(made.userId);
    const blockedOptions = await call('sign-in/options', { challenge: blockedStep });
    const blockedChallenge = (await blockedOptions.json()) as { challenge: string };
    const blockedPasskey = await call(
      'sign-in/verify',
      { response: await assert(credential, { rpId: RP, origin: ORIGIN, challenge: blockedChallenge.challenge }), challenge: blockedStep },
      cookiesFrom(blockedOptions),
    );
    expect.soft(blockedPasskey.status).toBe(403);
    expect.soft(await blockedPasskey.json()).toEqual({ error: 'member_blocked' });
    const blockedCode = await handleCodeSignIn(
      new Request(`${ORIGIN}/api/app/sign-in/recovery-code`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
        body: JSON.stringify({ challenge: await secondStepFor(made.userId), code: made.recoveryCodes[0] }),
      }),
      env,
      auth,
      'recovery-code',
      codeVerifier('recovery-code', env as ReadyEnv, undefined),
    );
    expect.soft(blockedCode.status).toBe(403);
    expect.soft(await blockedCode.json()).toEqual({ error: 'member_blocked' });
    expect.soft(await sessions()).toBe(before);
  });
});
