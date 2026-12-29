import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { END_SESSION_SQL, handleSignIn, handleSignOut, type SignInEnv } from '../../workers/web/src/app/sign-in.ts';
import { APPLE_ID, GOOGLE_IDS, issuer, type Issuer } from '../support/id-tokens.ts';
import { appSession } from '../../workers/web/src/app/session.ts';
import { localDev, type LocalDevEnv } from './d1.ts';
import { newNonce, providerBody } from '../../apps/web/src/account/provider-sign-in.ts';
import { SIGN_UPS_CLOSED } from '../../workers/web/src/app/signups.ts';

/**
 * App sign-in on a real D1 (plan 4 Task 3, shyden-labs/ShyTalk#76): Better
 * Auth's tables from migrations/0003_auth.sql, the audit table from 0002, and
 * provider keys stood in by a local JWKS.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let provider: Issuer;
let auth: ShyTalkAuth;
let env: SignInEnv;

const settings = {
  ENVIRONMENT_NAME: 'dev',
  SITE_ORIGIN: 'https://site.example.test',
  BETTER_AUTH_SECRET: 'an-integration-secret-long-enough-for-better-auth',
  GOOGLE_CLIENT_IDS: GOOGLE_IDS.join(','),
  APPLE_AUDIENCES: APPLE_ID,
} as const;

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  provider = await issuer(inject('idTokenKeys'));
  auth = createAuth(settings, { database: local.DB, googleKeys: provider.keys, appleKeys: provider.keys });
  env = {
    ...settings,
    DB: local.DB,
    SIGNUPS_OPEN: 'true',
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  };
});

afterAll(async () => {
  await dispose();
});

const count = async (sql: string, ...values: unknown[]): Promise<number> =>
  (
    await local.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
      .bind(...values)
      .first<{ n: number }>()
  )?.n ?? -1;

/** The provider tokens an account row keeps: none (shyden-labs/ShyTalk#196). */
const tokensKept = async (providerId: string, accountId: string) =>
  local.DB.prepare('SELECT idToken, accessToken, refreshToken FROM account WHERE providerId = ? AND accountId = ?')
    .bind(providerId, accountId)
    .first<Record<string, string | null>>();

const NO_TOKENS = { idToken: null, accessToken: null, refreshToken: null };

const post = (path: string, body: unknown, token?: string): Request =>
  new Request(`https://site.example.test/api/app/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '203.0.113.7',
      ...(token === undefined ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body),
  });

describe('app sign-in on D1', () => {
  it('a Google sign-in makes one user, one session and one audit row; again reuses the user; sign-out deletes the session row on one chain, and the old token then gets 401', async () => {
    const email = 'google-person@example.test';
    // Without the terms, an unknown identity becomes no member (shyden-labs/ShyTalk#142): the app shows the notice first.
    const unaccepted = await handleSignIn(
      post('sign-in/google', { idToken: await provider.idToken({ email, sub: 'g-1' }) }),
      env,
      auth,
      'google',
    );
    expect.soft(unaccepted.status, 'a first sign-in without terms').toBe(401);
    expect.soft(await unaccepted.json()).toEqual({ error: 'no_account' });
    expect.soft(await count('user WHERE email = ?', email), 'no member without terms').toBe(0);
    const first = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email, sub: 'g-1' }) }),
      env,
      auth,
      'google',
    );
    expect(first.status).toBe(200);
    const { token, userId } = (await first.json()) as { token: string; userId: string };
    expect.soft(await count('user WHERE email = ?', email)).toBe(1);
    expect.soft(await count('session WHERE token = ? AND userId = ?', token, userId)).toBe(1);
    expect.soft(await count("audit WHERE action = 'session.start' AND actor = ?", `user:${userId}`)).toBe(1);
    // The acceptance is kept with the new member, in English when the app names no language (#142 AC3).
    expect.soft(await count("terms_acceptance WHERE user_id = ? AND version = ? AND locale = 'en'", userId, LEGAL_VERSION)).toBe(1);

    const again = (await (
      await handleSignIn(
        post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email, sub: 'g-1' }) }),
        env,
        auth,
        'google',
      )
    ).json()) as {
      userId: string;
    };
    expect.soft(again.userId).toBe(userId);
    expect.soft(await count('user WHERE email = ?', email)).toBe(1);
    // Neither the sign-in that made the account row nor the one that refreshed it left a provider token there.
    expect.soft(await tokensKept('google', 'g-1')).toEqual(NO_TOKENS);

    // Signing out the first session (shyden-labs/ShyTalk#180: was its own journey, signing in again first).
    expect.soft((await handleSignOut(post('sign-out', {}, token), env, auth)).status).toBe(200);
    expect.soft(await count('session WHERE token = ?', token)).toBe(0);
    expect.soft(await count("audit WHERE action = 'session.end.attempt' AND actor = ?", `user:${userId}`)).toBe(1);
    const chains = await local.DB.prepare(
      "SELECT action, json_extract(detail, '$.chain') AS chain FROM audit WHERE actor = ? AND action LIKE 'session.end.%' ORDER BY id",
    )
      .bind(`user:${userId}`)
      .all<{ action: string; chain: string }>();
    expect.soft(chains.results.map((row) => row.action)).toEqual(['session.end.attempt', 'session.end.success']);
    expect.soft(new Set(chains.results.map((row) => row.chain)).size).toBe(1);
    expect.soft((await handleSignOut(post('sign-out', {}, token), env, auth)).status).toBe(401);
  });

  it("a Google sign-in's cookie, sent back on the account page's next request, is that member's session (shyden-labs/ShyTalk#712)", async () => {
    const response = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email: 'web-cookie@example.test', sub: 'g-web' }) }),
      env,
      auth,
      'google',
    );
    expect(response.status).toBe(200);
    const { userId } = (await response.json()) as { userId: string };
    const setCookie = response.headers.get('set-cookie');
    expect(setCookie).not.toBeNull();
    const cookie = (setCookie ?? '').split(';')[0] ?? '';
    const session = await appSession(new Request('https://site.example.test/api/app/recovery', { headers: { cookie } }), auth);
    expect(session?.userId).toBe(userId);
  });

  // The website's join, through the exact body its sign-in page sends (shyden-labs/ShyTalk#712; Review Focus 3).
  it("the website's Google body for an unknown identity: without the terms 401 no_account and no member; with them, while sign-ups are open, 200 with a cookie, one member and their terms row", async () => {
    const email = 'web-join@example.test';
    const idToken = await provider.idToken({ email, sub: 'g-web-join' });
    const asked = await handleSignIn(post('sign-in/google', providerBody('google', idToken, null, null, 'th')), env, auth, 'google');
    expect.soft(asked.status).toBe(401);
    expect.soft(await asked.json()).toEqual({ error: 'no_account' });
    expect.soft(await count('user WHERE email = ?', email)).toBe(0);
    const joined = await handleSignIn(
      post('sign-in/google', providerBody('google', idToken, null, LEGAL_VERSION, 'th')),
      env,
      auth,
      'google',
    );
    expect.soft(joined.status).toBe(200);
    expect.soft(joined.headers.get('set-cookie')).not.toBeNull();
    const { userId } = (await joined.json()) as { userId: string };
    expect.soft(await count('user WHERE email = ?', email)).toBe(1);
    expect.soft(await count("terms_acceptance WHERE user_id = ? AND version = ? AND locale = 'th'", userId, LEGAL_VERSION)).toBe(1);
  });

  it("the website's Google body with the terms while sign-ups are closed is refused 403 and makes no member", async () => {
    const email = 'web-closed@example.test';
    const idToken = await provider.idToken({ email, sub: 'g-web-closed' });
    const refused = await handleSignIn(
      post('sign-in/google', providerBody('google', idToken, null, LEGAL_VERSION, 'en')),
      { ...env, SIGNUPS_OPEN: 'false' },
      auth,
      'google',
    );
    expect.soft(refused.status).toBe(403);
    expect.soft(await refused.json()).toEqual(SIGN_UPS_CLOSED);
    expect.soft(refused.headers.get('set-cookie')).toBeNull();
    expect.soft(await count('user WHERE email = ?', email)).toBe(0);
  });

  it("the website's Apple body with the page's own raw nonce signs in", async () => {
    const nonce = newNonce();
    const idToken = await provider.appleToken(nonce, { email: 'web-apple@example.test', sub: 'a-web' });
    const response = await handleSignIn(
      post('sign-in/apple', providerBody('apple', idToken, nonce, LEGAL_VERSION, 'vi')),
      env,
      auth,
      'apple',
    );
    expect.soft(response.status).toBe(200);
    expect.soft(response.headers.get('set-cookie')).not.toBeNull();
  });

  it('an Apple sign-in signs in and keeps no provider token on its account row', async () => {
    const email = 'apple-person@example.test';
    const response = await handleSignIn(
      post('sign-in/apple', { terms: LEGAL_VERSION, idToken: await provider.appleToken('n-a', { email, sub: 'a-1' }), nonce: 'n-a' }),
      env,
      auth,
      'apple',
    );
    expect.soft(response.status).toBe(200);
    expect.soft(await count("account WHERE providerId = 'apple' AND accountId = 'a-1'")).toBe(1);
    expect.soft(await tokensKept('apple', 'a-1')).toEqual(NO_TOKENS);
  });

  it('an Apple sign-in with a wrong nonce is refused and writes nothing', async () => {
    const email = 'apple-wrong@example.test';
    const response = await handleSignIn(
      post('sign-in/apple', { terms: LEGAL_VERSION, idToken: await provider.appleToken('n-1', { email }), nonce: 'n-2' }),
      env,
      auth,
      'apple',
    );
    expect(response.status).toBe(401);
    expect(await count('user WHERE email = ?', email)).toBe(0);
  });

  it('a verified email-code account is linked; an unverified one is not', async () => {
    const now = Date.now();
    await local.DB.batch([
      local.DB.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').bind(
        'verified-1',
        'V',
        'verified@example.test',
        1,
        now,
        now,
      ),
      local.DB.prepare('INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?)').bind(
        'unverified-1',
        'U',
        'unverified@example.test',
        0,
        now,
        now,
      ),
    ]);
    const linked = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email: 'verified@example.test', sub: 'g-v' }) }),
      env,
      auth,
      'google',
    );
    expect(((await linked.json()) as { userId: string }).userId).toBe('verified-1');
    const refused = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email: 'unverified@example.test', sub: 'g-u' }) }),
      env,
      auth,
      'google',
    );
    expect(refused.status).toBe(401);
    expect(await count("account WHERE userId = 'unverified-1'")).toBe(0);
  });

  it('a failing audit write leaves no session behind', async () => {
    const email = 'audit-fails@example.test';
    const failing: SignInEnv = {
      ...env,
      DB: { prepare: (sql) => local.DB.prepare(sql), batch: () => Promise.reject(new Error('audit write failed')) },
    };
    const response = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email, sub: 'g-f' }) }),
      failing,
      auth,
      'google',
    );
    expect(response.status).toBe(500);
    expect(await count('session WHERE userId IN (SELECT id FROM user WHERE email = ?)', email)).toBe(0);
  });

  it('a sign-out whose end batch fails on D1 keeps the session row and logs the failure on the chain', async () => {
    const signedIn = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email: 'stayer@example.test', sub: 'g-s' }) }),
      env,
      auth,
      'google',
    );
    const { token, userId } = (await signedIn.json()) as { token: string; userId: string };
    // The end batch gets one more statement that D1 refuses (audit.actor is NOT NULL),
    // so D1 itself must roll back the session DELETE beside it.
    const refusing: SignInEnv = {
      ...env,
      DB: {
        prepare: (sql) => local.DB.prepare(sql),
        batch: (statements) => {
          const ends = statements.length === 2;
          const all = statements as Parameters<typeof local.DB.batch>[0];
          return local.DB.batch(ends ? [...all, local.DB.prepare('INSERT INTO audit (at) VALUES (1)')] : all);
        },
      },
    };
    const response = await handleSignOut(post('sign-out', {}, token), refusing, auth);
    expect(response.status).toBe(500);
    expect(await count('session WHERE token = ?', token)).toBe(1);
    const chain = await local.DB.prepare(
      "SELECT action, json_extract(detail, '$.chain') AS chain FROM audit WHERE actor = ? AND action LIKE 'session.end.%' ORDER BY id",
    )
      .bind(`user:${userId}`)
      .all<{ action: string; chain: string }>();
    expect(chain.results.map((row) => row.action)).toEqual(['session.end.attempt', 'session.end.failure']);
    expect(new Set(chain.results.map((row) => row.chain)).size).toBe(1);
    expect(END_SESSION_SQL).toContain('DELETE FROM session');
  });
});
