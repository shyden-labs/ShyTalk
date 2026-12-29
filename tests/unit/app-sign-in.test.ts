import { afterEach, beforeAll, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth, getAuth, type AuthDatabase, type AuthEnv, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { END_SESSION_SQL, handleSignIn, handleSignOut, type SignInEnv } from '../../workers/web/src/app/sign-in.ts';
import { appSession, signedOut } from '../../workers/web/src/app/session.ts';
import { verifyIdToken } from '../../workers/web/src/auth/id-token.ts';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { APPLE_ID, APPLE_ISSUER, GOOGLE_IDS, GOOGLE_ISSUER, issuer, sha256Hex, type Claims, type Issuer } from '../support/id-tokens.ts';

/**
 * App sign-in (plan 4 Task 3, shyden-labs/ShyTalk#76): Google and Apple ID
 * tokens from the phone become a Better Auth session the app holds as a
 * bearer token. Better Auth runs on its memory adapter here; the provider
 * keys are a local JWKS standing in for Google's and Apple's.
 */

let provider: Issuer;
let jwks: Issuer['keys'];

beforeAll(async () => {
  provider = await issuer(inject('idTokenKeys'));
  jwks = provider.keys;
});

const idToken = (claims?: Claims): Promise<string> => provider.idToken(claims);
const appleToken = (rawNonce: string, claims?: Claims): Promise<string> => provider.appleToken(rawNonce, claims);

interface Bound {
  sql: string;
  values: unknown[];
}

interface World {
  env: SignInEnv;
  auth: ShyTalkAuth;
  store: Record<string, Record<string, unknown>[]>;
  audits: Bound[];
  limited: string[];
  setAuditFails(fails: boolean): void;
  /** Fails, whole, every batch holding an audit row for one of `actions`. */
  setAuditFailsOn(actions: string[]): void;
  setLimited(limited: boolean): void;
  /** Members a blocking ShyDesk punishment holds (shyden-labs/ShyTalk#310). */
  blocked: Set<string>;
  /** The second steps every member holds, as the methods query counts them (shyden-labs/ShyTalk#677). */
  setHeld(held: { passkeys: number; totps: number; codes: number }): void;
  /** Challenges stored, as their INSERT statements. */
  challenges: Bound[];
}

function world(): World {
  const audits: Bound[] = [];
  const limited: string[] = [];
  let auditFails = false;
  let failingActions: string[] = [];
  let overLimit = false;
  let held = { passkeys: 0, totps: 0, codes: 0 };
  const challenges: Bound[] = [];
  const blocked = new Set<string>();
  const store: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [] };
  const env: SignInEnv = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: GOOGLE_IDS.join(','),
    APPLE_AUDIENCES: APPLE_ID,
    SIGNUPS_OPEN: 'true',
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      // Like D1, a batch lands whole or not at all: audit rows are kept, and a
      // session DELETE is applied to the memory store, only when nothing fails.
      batch: (statements: Bound[]) => {
        if (auditFails) return Promise.reject(new Error('D1 is down'));
        if (statements.some((statement) => failingActions.includes(String(statement.values[2]))))
          return Promise.reject(new Error('D1 is down'));
        // The methods query and a challenge are no audit rows: each is answered or kept apart (shyden-labs/ShyTalk#677).
        if (statements.some((statement) => statement.sql.includes('FROM recovery_code')))
          return Promise.resolve([{ results: [held], meta: { changes: 0 } }]);
        if (statements.some((statement) => statement.sql.includes('INTO one_time_token'))) {
          challenges.push(...statements);
          return Promise.resolve([{ results: [], meta: { changes: 1 } }]);
        }
        for (const statement of statements) {
          if (statement.sql === END_SESSION_SQL)
            store['session'] = (store['session'] ?? []).filter((row) => row['id'] !== statement.values[0]);
          else audits.push(statement);
        }
        return Promise.resolve([]);
      },
    },
    // #400: a Google or Apple token cannot be guessed, so it counts only against the address's 60 a minute.
    SIGN_IN_ADDRESS_LIMIT: {
      limit: ({ key }: { key: string }) => {
        limited.push(key);
        return Promise.resolve({ success: !overLimit });
      },
    },
    SIGN_IN_LIMIT: { limit: () => Promise.reject(new Error('a social sign-in has no account to count before it is checked')) },
  };
  const authEnv: AuthEnv = env;
  const auth = createAuth(authEnv, {
    database: memoryAdapter(store),
    googleKeys: jwks,
    appleKeys: jwks,
    blocked: (userId) => Promise.resolve(blocked.has(userId)),
  });
  return {
    env,
    auth,
    blocked,
    store,
    audits,
    limited,
    setAuditFailsOn: (actions) => {
      failingActions = actions;
    },
    setAuditFails: (fails) => {
      auditFails = fails;
    },
    setLimited: (value) => {
      overLimit = value;
    },
    setHeld: (value) => {
      held = value;
    },
    challenges,
  };
}

/** The store's rows of `model`: the memory adapter keeps one array per model. */
const rows = (w: World, model: string): Record<string, unknown>[] => w.store[model] ?? [];
/** Item `index` of `items`, failing the test when it is missing. */
function nth<T>(items: T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`expected an item at ${index} of ${items.length}`);
  return item;
}
const first = (items: Record<string, unknown>[] | undefined): Record<string, unknown> => nth(items ?? [], 0);

const post = (path: string, body: unknown, headers: Record<string, string> = {}): Request =>
  new Request(`https://site.example.test/api/app/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

/** A first sign-in makes a member only with the current terms (shyden-labs/ShyTalk#142): sent unless `extra` says otherwise. */
const ACCEPTS = { terms: LEGAL_VERSION };
/** The busy gate stood in (shyden-labs/ShyTalk#428): not busy unless a test says otherwise. */
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);
const google = async (
  w: World,
  token: string,
  extra: Record<string, unknown> = ACCEPTS,
  busy: () => Promise<boolean> = NOT_BUSY,
): Promise<Response> => handleSignIn(post('sign-in/google', { idToken: token, ...extra }), w.env, w.auth, 'google', busy);
const apple = async (w: World, token: string, nonce?: string): Promise<Response> =>
  handleSignIn(post('sign-in/apple', { idToken: token, nonce, ...ACCEPTS }), w.env, w.auth, 'apple', NOT_BUSY);
/** The statements that kept a terms acceptance. */
const acceptances = (w: World): Bound[] => w.audits.filter(({ sql }) => sql.startsWith('INSERT INTO terms_acceptance'));

/**
 * Each account row as provider, account id and the provider tokens it keeps (shyden-labs/ShyTalk#196): ShyTalk verifies the
 * id token once, at sign-in, and never reads it again, so no row keeps one.
 */
const accountsOf = (w: World) =>
  rows(w, 'account').map((row) => ({
    providerId: row['providerId'],
    accountId: row['accountId'],
    kept: [row['idToken'], row['accessToken'], row['refreshToken']].filter((token) => token !== undefined && token !== null),
  }));

describe('verifyIdToken', () => {
  const check = (): Parameters<typeof verifyIdToken>[1] => ({ keys: jwks, issuer: [GOOGLE_ISSUER], audience: GOOGLE_IDS });

  it('accepts a token signed by the provider for one of our audiences', async () => {
    expect(await verifyIdToken(await idToken(), check())).toBe(true);
  });

  it.each(GOOGLE_IDS)('accepts each of our client IDs as the audience: %s', async (aud) => {
    expect(await verifyIdToken(await idToken({ aud }), check())).toBe(true);
  });

  it('refuses a foreign audience, issuer, signer or an expired token', async () => {
    expect(await verifyIdToken(await idToken({ aud: 'someone-else.apps.googleusercontent.com' }), check())).toBe(false);
    expect(await verifyIdToken(await idToken({ iss: 'https://evil.example.test' }), check())).toBe(false);
    expect(await verifyIdToken(await idToken({ foreign: true }), check())).toBe(false);
    expect(await verifyIdToken(await idToken({ expiresIn: -120 }), check())).toBe(false);
  });

  it('refuses everything when no audience is configured', async () => {
    expect(await verifyIdToken(await idToken(), { ...check(), audience: [] })).toBe(false);
  });

  it('refuses a token that is not a JWT', async () => {
    expect(await verifyIdToken('not-a-token', check())).toBe(false);
  });

  it('without a required nonce, a nonce the app sends must match the claim exactly', async () => {
    const token = await idToken({ nonce: 'exact-nonce' });
    expect(await verifyIdToken(token, check(), 'exact-nonce')).toBe(true);
    expect(await verifyIdToken(token, check(), await sha256Hex('exact-nonce'))).toBe(false);
    expect(await verifyIdToken(token, check(), 'other')).toBe(false);
  });

  it('with a required nonce, accepts only the SHA-256 of the raw nonce the app sent', async () => {
    const appleCheck = { keys: jwks, issuer: [APPLE_ISSUER], audience: [APPLE_ID], nonce: 'required' as const };
    const token = await appleToken('raw-nonce-1');
    expect(await verifyIdToken(token, appleCheck, 'raw-nonce-1')).toBe(true);
    expect(await verifyIdToken(token, appleCheck, 'another-nonce')).toBe(false);
    expect(await verifyIdToken(token, appleCheck)).toBe(false);
    const plain = await idToken({ iss: APPLE_ISSUER, aud: APPLE_ID, nonce: 'raw-nonce-1' });
    expect(await verifyIdToken(plain, appleCheck, 'raw-nonce-1')).toBe(false);
    const noNonce = await idToken({ iss: APPLE_ISSUER, aud: APPLE_ID });
    expect(await verifyIdToken(noNonce, appleCheck, 'raw-nonce-1')).toBe(false);
  });
});

describe('POST /api/app/sign-in/google', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('a good token creates one user and one session and answers {token, userId}', async () => {
    const response = await google(w, await idToken());
    expect(response.status).toBe(200);
    const body = (await response.json()) as { token: string; userId: string };
    expect(Object.keys(body).sort()).toEqual(['token', 'userId']);
    expect(w.store['user']).toHaveLength(1);
    expect(w.store['session']).toHaveLength(1);
    expect(first(w.store['user'])['id']).toBe(body.userId);
    expect(first(w.store['session'])['token']).toBe(body.token);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('the same person signing in again reuses the user', async () => {
    const first = (await (await google(w, await idToken())).json()) as { userId: string };
    const second = (await (await google(w, await idToken())).json()) as { userId: string };
    expect(second.userId).toBe(first.userId);
    expect(w.store['user']).toHaveLength(1);
    expect(w.store['session']).toHaveLength(2);
    // Neither the first sign-in's account nor the second's refresh of it keeps the id token (shyden-labs/ShyTalk#196).
    expect(accountsOf(w)).toEqual([{ providerId: 'google', accountId: 'google-sub-1', kept: [] }]);
  });

  it.each([
    ['a foreign audience', { aud: 'someone-else.apps.googleusercontent.com' }],
    ['an expired token', { expiresIn: -120 }],
    ['a foreign signer', { foreign: true }],
    ['an Apple issuer', { iss: APPLE_ISSUER }],
  ] as const)('%s answers 401 and creates nothing', async (_name, claims) => {
    const response = await google(w, await idToken(claims));
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'sign_in_refused' });
    expect(w.store['user']).toHaveLength(0);
    expect(w.store['session']).toHaveLength(0);
    expect(w.audits).toHaveLength(0);
  });

  it('writes one audit row naming the user and provider, never the token', async () => {
    const body = (await (await google(w, await idToken())).json()) as { token: string; userId: string };
    // A first sign-in also keeps the terms the member accepted (#142): one acceptance and its terms.accept row.
    const started = w.audits.filter(({ values }) => values[2] === 'session.start');
    expect(started).toHaveLength(1);
    const row = nth(started, 0);
    expect(row.sql).toMatch(/^INSERT INTO audit /);
    expect(row.values.slice(1)).toEqual([`user:${body.userId}`, 'session.start', `user:${body.userId}`, '{"provider":"google"}', 'dev']);
    expect(JSON.stringify(row.values)).not.toContain(body.token);
  });

  it('a failing audit write leaves no session and answers 500', async () => {
    // The session.start row alone fails: a new member's acceptance failing is its own test (#142).
    w.setAuditFailsOn(['session.start']);
    const response = await google(w, await idToken());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'sign_in_failed' });
    expect(w.store['session']).toHaveLength(0);
  });

  it('links a Google sign-in to an email-code account holding the same verified email', async () => {
    const now = new Date();
    rows(w, 'user').push({
      id: 'email-user',
      email: 'ana@example.test',
      emailVerified: true,
      name: 'Ana',
      createdAt: now,
      updatedAt: now,
    });
    const body = (await (await google(w, await idToken())).json()) as { userId: string };
    expect(body.userId).toBe('email-user');
    expect(w.store['user']).toHaveLength(1);
    expect(rows(w, 'account').filter((row) => row['providerId'] === 'google')).toHaveLength(1);
    expect(accountsOf(w).filter(({ kept }) => kept.length > 0)).toEqual([]);
  });

  it('does not link to an account whose email was never verified', async () => {
    const now = new Date();
    rows(w, 'user').push({
      id: 'email-user',
      email: 'ana@example.test',
      emailVerified: false,
      name: 'Ana',
      createdAt: now,
      updatedAt: now,
    });
    const response = await google(w, await idToken());
    expect(response.status).toBe(401);
    expect(w.store['account']).toHaveLength(0);
    expect(w.store['session']).toHaveLength(0);
  });

  it('does not link when Google says the email is not verified', async () => {
    const now = new Date();
    rows(w, 'user').push({
      id: 'email-user',
      email: 'ana@example.test',
      emailVerified: true,
      name: 'Ana',
      createdAt: now,
      updatedAt: now,
    });
    const response = await google(w, await idToken({ email_verified: false }));
    expect(response.status).toBe(401);
    expect(w.store['account']).toHaveLength(0);
  });

  it.each([
    ['not JSON', '{'],
    ['no idToken', {}],
    ['a non-string idToken', { idToken: 7 }],
    ['an empty idToken', { idToken: '' }],
    ['a JSON array', [1]],
    ['JSON null', 'null'],
  ] as const)('%s answers 400 bad_request', async (_name, body) => {
    const response = await handleSignIn(post('sign-in/google', body), w.env, w.auth, 'google', NOT_BUSY);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'bad_request' });
  });

  it('answers 405 to anything but POST', async () => {
    const response = await handleSignIn(new Request('https://site.example.test/api/app/sign-in/google'), w.env, w.auth, 'google', NOT_BUSY);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('is rate limited per address alone: over the limit answers 429 slow_down before any check', async () => {
    w.setLimited(true);
    const response = await google(w, await idToken());
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error: 'slow_down' });
    expect(w.limited).toEqual(['203.0.113.7']);
    expect(w.store['session']).toHaveLength(0);
  });

  it('keys the limit on the connecting IP, and on "unknown" when there is none', async () => {
    await handleSignIn(
      post('sign-in/google', { idToken: await idToken() }, { 'cf-connecting-ip': '198.51.100.9' }),
      w.env,
      w.auth,
      'google',
      NOT_BUSY,
    );
    const bare = new Request('https://site.example.test/api/app/sign-in/google', { method: 'POST', body: '{}' });
    await handleSignIn(bare, w.env, w.auth, 'google', NOT_BUSY);
    expect(w.limited).toEqual(['198.51.100.9', 'unknown']);
  });

  it('refuses a member a ShyDesk punishment blocks with 403 member_blocked, making no session, and lets them back once it ends', async () => {
    const { userId } = (await (await google(w, await idToken())).json()) as { userId: string };
    w.blocked.add(userId);
    const refused = await google(w, await idToken());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'member_blocked' });
    expect(w.store['session']).toHaveLength(1);
    expect(w.audits.filter((row) => row.values.includes('session.start'))).toHaveLength(1);
    w.blocked.delete(userId);
    expect((await google(w, await idToken())).status).toBe(200);
  });

  // The second step (shyden-labs/ShyTalk#677 AC1, AC2): Better Auth's session is deleted before the challenge is answered.
  it('a member holding an authenticator gets a challenge and no session, and writes no session.start row', async () => {
    const { userId } = (await (await google(w, await idToken())).json()) as { userId: string };
    w.store['session'] = [];
    w.setHeld({ passkeys: 0, totps: 1, codes: 10 });
    const asked = await google(w, await idToken());
    expect(asked.status).toBe(200);
    const body = (await asked.json()) as { secondStep: { challenge: string; methods: string[] } };
    expect(Object.keys(body)).toEqual(['secondStep']);
    expect(body.secondStep.methods).toEqual(['totp', 'recovery-code']);
    expect(body.secondStep.challenge).toMatch(/.{20,}/);
    expect(w.store['session']).toHaveLength(0);
    expect(w.audits.filter((row) => row.values.includes('session.start'))).toHaveLength(1);
    expect(w.challenges.map((statement) => statement.values.slice(1, 4))).toEqual([['second-step', userId, 'ana@example.test']]);
  });

  it('a member holding a second step whom a ShyDesk punishment blocks still gets 403 member_blocked and no challenge', async () => {
    const { userId } = (await (await google(w, await idToken())).json()) as { userId: string };
    w.blocked.add(userId);
    w.setHeld({ passkeys: 1, totps: 0, codes: 10 });
    const refused = await google(w, await idToken());
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'member_blocked' });
    expect(w.challenges).toHaveLength(0);
  });

  it('answers 503 when no Google client IDs are configured, creating nothing', async () => {
    w.env.GOOGLE_CLIENT_IDS = ' , ';
    const response = await google(w, await idToken());
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'sign_in_unavailable' });
    expect(w.store['session']).toHaveLength(0);
  });
});

/**
 * Google and Apple sign-up accept the terms too (shyden-labs/ShyTalk#142 AC1, found by the security review of e0219fa):
 * Better Auth's implicit sign-up is off, so an unknown identity becomes a member only when the request names the
 * current terms while sign-ups are open, and the acceptance is kept with the member, as with an emailed code.
 */
describe('a first Google or Apple sign-in accepts the terms', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('without terms makes no member and answers 401 no_account, so the app can show the notice', async () => {
    const response = await google(w, await idToken(), {});
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'no_account' });
    expect(rows(w, 'user')).toHaveLength(0);
    expect(rows(w, 'session')).toHaveLength(0);
  });

  it('naming other terms answers 409 terms_changed, making no member', async () => {
    const response = await google(w, await idToken(), { terms: '2026-11-23' });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: 'terms_changed' });
    expect(rows(w, 'user')).toHaveLength(0);
  });

  it.each([
    ['a number', { terms: 20261227 }],
    ['an empty string', { terms: '' }],
    ['an unknown language', { terms: LEGAL_VERSION, locale: 'fr' }],
  ])('answers 400 to terms or a language that is %s', async (_name, extra) => {
    expect((await google(w, await idToken(), extra)).status).toBe(400);
    expect(rows(w, 'user')).toHaveLength(0);
  });

  it('with the current terms while sign-ups are closed answers 403 sign_ups_closed, making no member', async () => {
    w.env.SIGNUPS_OPEN = 'false';
    const response = await google(w, await idToken());
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'sign_ups_closed' });
    expect(rows(w, 'user')).toHaveLength(0);
  });

  it("with the current terms makes the member and keeps the acceptance, with the page's language", async () => {
    const before = Date.now();
    const response = await google(w, await idToken(), { terms: LEGAL_VERSION, locale: 'id' });
    expect(response.status).toBe(200);
    const { userId } = (await response.json()) as { userId: string };
    const [kept] = acceptances(w);
    expect(kept?.values.slice(0, 3)).toEqual([userId, LEGAL_VERSION, 'id']);
    expect(Number(kept?.values[3])).toBeGreaterThanOrEqual(before);
    expect(w.audits.some(({ values }) => values.includes('terms.accept'))).toBe(true);
  });

  it('keeps one acceptance when the member signs in again, with terms or without', async () => {
    await google(w, await idToken());
    expect((await google(w, await idToken())).status).toBe(200);
    expect((await google(w, await idToken(), {})).status).toBe(200);
    expect(acceptances(w)).toHaveLength(1);
  });

  it('lets a member in while sign-ups are closed, with terms or without', async () => {
    await google(w, await idToken());
    w.env.SIGNUPS_OPEN = 'false';
    expect((await google(w, await idToken())).status).toBe(200);
    expect((await google(w, await idToken(), {})).status).toBe(200);
  });

  it('with the current terms while ShyTalk is busy answers 503 busy with Retry-After, making no member (#428)', async () => {
    let asked = 0;
    const busy = () => {
      asked += 1;
      return Promise.resolve(true);
    };
    const response = await google(w, await idToken(), ACCEPTS, busy);
    expect(response.status).toBe(503);
    const retry = Number(response.headers.get('retry-after'));
    expect(Number.isInteger(retry) && retry >= 1 && retry <= 86_400).toBe(true);
    expect(await response.json()).toEqual({ error: 'busy' });
    expect(rows(w, 'user')).toHaveLength(0);
    expect(acceptances(w)).toHaveLength(0);
    expect(asked).toBe(1);
  });

  it('lets a member in while ShyTalk is busy, with terms or without, asking the gate only with terms (#428)', async () => {
    await google(w, await idToken());
    let asked = 0;
    const busy = () => {
      asked += 1;
      return Promise.resolve(true);
    };
    expect((await google(w, await idToken(), {}, busy)).status).toBe(200);
    expect(asked).toBe(0);
    expect((await google(w, await idToken(), ACCEPTS, busy)).status).toBe(200);
    expect(asked).toBe(1);
  });

  it('does not ask the gate while sign-ups are closed (#428)', async () => {
    w.env.SIGNUPS_OPEN = 'false';
    let asked = 0;
    const busy = () => {
      asked += 1;
      return Promise.resolve(true);
    };
    expect((await google(w, await idToken(), ACCEPTS, busy)).status).toBe(403);
    expect(asked).toBe(0);
  });

  it('removes the new member and its session when the acceptance cannot be kept, answering 500', async () => {
    w.setAuditFailsOn(['terms.accept']);
    const response = await google(w, await idToken());
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'sign_in_failed' });
    expect(rows(w, 'user')).toHaveLength(0);
    expect(rows(w, 'session')).toHaveLength(0);
  });

  it('turns off Better Auth implicit sign-up for both providers', () => {
    const providers = w.auth.options.socialProviders as Record<string, { disableImplicitSignUp?: boolean } | undefined>;
    expect(providers['google']?.disableImplicitSignUp).toBe(true);
    expect(providers['apple']?.disableImplicitSignUp).toBe(true);
  });
});

describe('POST /api/app/sign-in/apple', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('a good token with the matching raw nonce signs in', async () => {
    const response = await apple(w, await appleToken('n-1'), 'n-1');
    expect(response.status).toBe(200);
    expect(w.store['session']).toHaveLength(1);
    expect(w.audits.find(({ values }) => values[2] === 'session.start')?.values[4]).toBe('{"provider":"apple"}');
  });

  it('a nonce whose hash does not match answers 401', async () => {
    const response = await apple(w, await appleToken('n-1'), 'n-2');
    expect(response.status).toBe(401);
    expect(w.store['session']).toHaveLength(0);
  });

  it('a missing or non-string nonce answers 400', async () => {
    expect((await apple(w, await appleToken('n-1'))).status).toBe(400);
    const numeric = await handleSignIn(
      post('sign-in/apple', { idToken: await appleToken('n-1'), nonce: 5 }),
      w.env,
      w.auth,
      'apple',
      NOT_BUSY,
    );
    expect(numeric.status).toBe(400);
  });

  it('a Google token sent to the Apple route answers 401', async () => {
    const response = await apple(w, await idToken({ nonce: await sha256Hex('n-1') }), 'n-1');
    expect(response.status).toBe(401);
  });

  it('answers 503 when no Apple audience is configured', async () => {
    w.env.APPLE_AUDIENCES = '';
    expect((await apple(w, await appleToken('n-1'), 'n-1')).status).toBe(503);
  });
});

describe('linking Google and Apple by a verified email (shyden-labs/ShyTalk#133)', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  it('pins Better Auth linking: on, with no trusted provider (a trusted one links without email_verified)', () => {
    expect(w.auth.options.account).toEqual({ accountLinking: { enabled: true } });
  });

  it('links an Apple sign-in to the Google member with the same verified email: one user, two accounts', async () => {
    expect((await google(w, await idToken({ sub: 'g-link', email: 'linked@example.test' }))).status).toBe(200);
    expect((await apple(w, await appleToken('n-l', { sub: 'a-link', email: 'linked@example.test' }), 'n-l')).status).toBe(200);
    expect(rows(w, 'user')).toHaveLength(1);
    expect(
      rows(w, 'account')
        .map((row) => row['providerId'])
        .sort(),
    ).toEqual(['apple', 'google']);
    expect(accountsOf(w).filter(({ kept }) => kept.length > 0)).toEqual([]);
  });

  it('does not link a Google sign-in whose email is not verified: 401, still one account', async () => {
    expect((await apple(w, await appleToken('n-u', { sub: 'a-only', email: 'unverified@example.test' }), 'n-u')).status).toBe(200);
    const response = await google(w, await idToken({ sub: 'g-unverified', email: 'unverified@example.test', email_verified: false }));
    expect(response.status).toBe(401);
    expect(rows(w, 'user')).toHaveLength(1);
    expect(rows(w, 'account')).toHaveLength(1);
  });
});

describe('the app session and sign-out', () => {
  let w: World;
  beforeEach(() => {
    w = world();
  });

  const signedIn = async (): Promise<{ token: string; userId: string }> =>
    (await (await google(w, await idToken())).json()) as { token: string; userId: string };
  const bearer = (path: string, token: string, method = 'POST'): Request =>
    new Request(`https://site.example.test/api/app/${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, 'cf-connecting-ip': '203.0.113.7' },
    });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('pins the session cookie at the 400-day Better Auth ceiling, refreshed at most daily (shyden-labs/ShyTalk#134 AC5)', () => {
    expect(w.auth.options.session).toEqual({ expiresIn: 34_560_000, updateAge: 86_400 });
  });

  it('stores every session row to end 100 years after it starts (shyden-labs/ShyTalk#134 AC5)', async () => {
    const before = Date.now();
    await signedIn();
    const expiresAt = new Date(first(w.store['session'])['expiresAt'] as Date).getTime();
    const hundredYears = 100 * 365.25 * 86_400_000;
    expect(expiresAt).toBeGreaterThanOrEqual(before + hundredYears);
    expect(expiresAt).toBeLessThan(Date.now() + hundredYears + 1_000);
  });

  it('keeps an app session left unused for 401 days, past the cookie ceiling (shyden-labs/ShyTalk#134 AC5)', async () => {
    const { token, userId } = await signedIn();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 401 * 86_400_000);
    expect((await appSession(bearer('anything', token, 'GET'), w.auth))?.userId).toBe(userId);
  });

  it('appSession returns the user for a live bearer token', async () => {
    const { token, userId } = await signedIn();
    const session = await appSession(bearer('anything', token, 'GET'), w.auth);
    if (session === null) throw new Error('expected a session');
    expect(session.userId).toBe(userId);
    expect(session.email).toBe('ana@example.test');
    expect(typeof session.createdAt).toBe('number');
  });

  it.each([
    ['no header', undefined],
    ['a wrong token', 'Bearer not-a-session'],
    ['another scheme', 'Basic abc'],
  ])('appSession returns null with %s', async (_name, header) => {
    const headers: Record<string, string> = header === undefined ? {} : { authorization: header };
    const request = new Request('https://site.example.test/api/app/anything', { headers });
    expect(await appSession(request, w.auth)).toBeNull();
  });

  it('signedOut answers 401 signed_out, never cached', async () => {
    const response = signedOut();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'signed_out' });
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  /** The sign-out rows: everything after the sign-in's `session.start`. */
  const signOutRows = (): Bound[] => w.audits.filter((row) => String(row.values[2]).startsWith('session.end'));
  const detail = (row: Bound): Record<string, unknown> => JSON.parse(String(row.values[4])) as Record<string, unknown>;

  it('sign-out logs an attempt, deletes the session, logs its success on the same chain, and the old token then gets 401', async () => {
    const { token, userId } = await signedIn();
    const response = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(w.store['session']).toHaveLength(0);
    const [attempt, outcome, ...more] = signOutRows();
    expect(more).toEqual([]);
    if (attempt === undefined || outcome === undefined) throw new Error('expected two sign-out rows');
    expect(attempt.values.slice(1, 4)).toEqual([`user:${userId}`, 'session.end.attempt', `user:${userId}`]);
    expect(outcome.values.slice(1, 4)).toEqual([`user:${userId}`, 'session.end.success', `user:${userId}`]);
    const chain = detail(attempt)['chain'];
    expect(chain).toMatch(/^[0-9a-f-]{36}$/);
    expect(detail(outcome)).toEqual({ chain });
    expect(JSON.stringify(signOutRows())).not.toContain(token);
    const again = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(again.status).toBe(401);
    expect(await again.json()).toEqual({ error: 'signed_out' });
  });

  /** The website's sign-out clears the session cookie too, so nothing of the ended session stays in the browser (shyden-labs/ShyTalk#287). */
  it("sign-out's answer clears the session cookie, with its own attributes and Max-Age=0", async () => {
    const { token } = await signedIn();
    const { name } = (await w.auth.$context).authCookies.sessionToken;
    const response = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(response.status).toBe(200);
    const [cleared = '', ...more] = response.headers.getSetCookie();
    expect(more).toEqual([]);
    expect(cleared.startsWith(`${name}=;`)).toBe(true);
    expect(cleared).toMatch(/Max-Age=0/);
    expect(cleared).toMatch(/Path=\//);
    expect(cleared).toMatch(/HttpOnly/);
    expect(cleared).toMatch(/Secure/);
    expect(cleared).toMatch(/SameSite=Lax/i);
  });

  it('each sign-out has its own chain', async () => {
    for (let i = 0; i < 2; i += 1) {
      const { token } = await signedIn();
      await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    }
    const chains = new Set(signOutRows().map((row) => detail(row)['chain']));
    expect(chains.size).toBe(2);
  });

  it('sign-out without a session answers 401 and writes nothing', async () => {
    const response = await handleSignOut(bearer('sign-out', 'not-a-session'), w.env, w.auth);
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(w.audits).toHaveLength(0);
  });

  it('when the attempt cannot be logged, sign-out answers 500 and keeps the session, so it can be tried again', async () => {
    const { token } = await signedIn();
    w.setAuditFails(true);
    const response = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'sign_out_failed' });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(w.store['session']).toHaveLength(1);
    expect(signOutRows()).toEqual([]);
  });

  it('the session ends in the same all-or-nothing batch as its success row', async () => {
    const { token } = await signedIn();
    w.setAuditFailsOn(['session.end.success']);
    const response = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'sign_out_failed' });
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(w.store['session']).toHaveLength(1);
    const [attempt, outcome, ...more] = signOutRows();
    expect(more).toEqual([]);
    if (attempt === undefined || outcome === undefined) throw new Error('expected two sign-out rows');
    expect(outcome.values[2]).toBe('session.end.failure');
    expect(detail(outcome)).toEqual({ chain: detail(attempt)['chain'], error: 'Error: D1 is down' });
    expect((await handleSignOut(bearer('sign-out', token), w.env, w.auth)).status).toBe(500);
  });

  it('when the failure cannot be logged either, the session is kept and sign-out answers 500', async () => {
    const { token } = await signedIn();
    w.setAuditFailsOn(['session.end.success', 'session.end.failure']);
    const response = await handleSignOut(bearer('sign-out', token), w.env, w.auth);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'sign_out_failed' });
    expect(w.store['session']).toHaveLength(1);
    expect(signOutRows().map((row) => row.values[2])).toEqual(['session.end.attempt']);
  });

  it('the end step deletes exactly the signed-in session, by its id', async () => {
    const first = await signedIn();
    const second = await signedIn();
    await handleSignOut(bearer('sign-out', first.token), w.env, w.auth);
    expect(rows(w, 'session').map((row) => row['token'])).toEqual([second.token]);
    expect(END_SESSION_SQL).toBe('DELETE FROM session WHERE id = ?');
  });

  it('sign-out answers 405 to anything but POST', async () => {
    const { token } = await signedIn();
    const response = await handleSignOut(bearer('sign-out', token, 'GET'), w.env, w.auth);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });
});

describe('getAuth and Better Auth failures', () => {
  const d1 = (): AuthDatabase => ({
    prepare: () => ({ bind: () => d1().prepare(''), all: () => Promise.resolve({ results: [], meta: { changes: 0, last_row_id: 0 } }) }),
    batch: () => Promise.resolve([]),
    exec: () => Promise.resolve({}),
  });

  it('makes one Better Auth per database binding and keeps it', () => {
    const settings = world().env;
    const db = d1();
    const first = getAuth({ ...settings, DB: db });
    expect(getAuth({ ...settings, DB: db })).toBe(first);
    expect(getAuth({ ...settings, DB: d1() })).not.toBe(first);
  });

  /** A Better Auth whose sign-in answers `answer`, or fails with it. */
  const stubbed = (signInSocial: () => Promise<unknown>): ShyTalkAuth => ({ api: { signInSocial } }) as unknown as ShyTalkAuth;

  it('an error that is not a refusal is not hidden as one: it propagates', async () => {
    const w = world();
    const broken = stubbed(() => Promise.reject(new Error('D1 is down')));
    await expect(handleSignIn(post('sign-in/google', { idToken: 'x' }), w.env, broken, 'google', NOT_BUSY)).rejects.toThrow('D1 is down');
    expect(w.audits).toHaveLength(0);
  });

  it('a sign-in answer without a session token fails rather than answering one', async () => {
    const w = world();
    const redirecting = stubbed(() => Promise.resolve({ redirect: true, url: 'https://accounts.google.com/' }));
    await expect(handleSignIn(post('sign-in/google', { idToken: 'x' }), w.env, redirecting, 'google', NOT_BUSY)).rejects.toThrow(
      'without a session',
    );
    expect(w.audits).toHaveLength(0);
  });
});
