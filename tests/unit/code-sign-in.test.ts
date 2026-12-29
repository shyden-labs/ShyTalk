import { describe, expect, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth } from '../../workers/web/src/auth/better-auth.ts';
import { handleCodeSignIn, sessionCookie, type CodeVerifier } from '../../workers/web/src/app/code-sign-in.ts';
import { secondStepCookie, spentChallengeCookie, SECOND_STEP_COOKIE } from '../../workers/web/src/app/second-step.ts';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import { appSession } from '../../workers/web/src/app/session.ts';
import type { SignInEnv } from '../../workers/web/src/app/sign-in.ts';

/**
 * Signing in with the authenticator app or a recovery code (plan 7 Task 4,
 * shyden-labs/ShyTalk#134 AC2, AC3, AC7): `POST /api/app/sign-in/totp` and
 * `/sign-in/recovery-code {email, code}`. Better Auth runs on its memory
 * adapter; the code check is stood in (it is tests/unit/totp.test.ts and
 * recovery-codes.test.ts); audit rows are recorded.
 */

interface Bound {
  sql: string;
  values: unknown[];
}

/** The challenge every request sends, unless it says otherwise, and its member (shyden-labs/ShyTalk#677). */
const CHALLENGE = 'c-1';

function world(
  options: {
    auditFails?: boolean;
    limited?: boolean;
    addressLimited?: boolean;
    blocked?: string[];
    blockCheckFails?: boolean;
    /** The member and address the live challenge names; null when no challenge is live. */
    challenge?: { user_id: string; email: string } | null;
    /** Another answer spends the challenge between this one's lookup and its spend. */
    spentMeanwhile?: boolean;
  } = {},
) {
  const keys = { account: [] as string[], address: [] as string[] };
  const audits: Bound[] = [];
  const challenge = {
    live: options.challenge === undefined ? { user_id: 'u-1', email: 'm@example.test' } : options.challenge,
    spent: 0,
    /** The hash each lookup and each spend asked for. */
    looked: [] as unknown[],
    spends: [] as unknown[],
  };
  const store: Record<string, Record<string, unknown>[]> = {
    user: [{ id: 'u-1', name: 'Member', email: 'm@example.test', emailVerified: true, createdAt: new Date(), updatedAt: new Date() }],
    session: [],
    account: [],
    verification: [],
  };
  const env = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      batch: (statements: Bound[]) => {
        // The challenge's lookup and spend are no audit rows: answered here, and spent once.
        const [first] = statements;
        if (first?.sql.includes("purpose = 'second-step'")) {
          if (first.sql.startsWith('SELECT')) {
            challenge.looked.push(first.values[0]);
            const row = challenge.live === null || challenge.spent > 0 ? [] : [{ ...challenge.live, expires_at: Number.MAX_SAFE_INTEGER }];
            return Promise.resolve([{ results: row, meta: { changes: 0 } }]);
          }
          challenge.spent += 1;
          challenge.spends.push(first.values[1]);
          return Promise.resolve([{ results: [], meta: { changes: challenge.spent === 1 && options.spentMeanwhile !== true ? 1 : 0 } }]);
        }
        if (options.auditFails === true) return Promise.reject(new Error('D1 is down'));
        audits.push(...statements);
        return Promise.resolve([]);
      },
    },
    SIGN_IN_LIMIT: {
      limit: ({ key }: { key: string }) => (keys.account.push(key), Promise.resolve({ success: options.limited !== true })),
    },
    SIGN_IN_ADDRESS_LIMIT: {
      limit: ({ key }: { key: string }) => (keys.address.push(key), Promise.resolve({ success: options.addressLimited !== true })),
    },
  } as unknown as SignInEnv;
  const auth = createAuth(env, {
    database: memoryAdapter(store),
    googleKeys: () => Promise.reject(new Error('unused')),
    appleKeys: () => Promise.reject(new Error('unused')),
    blocked: (userId) =>
      options.blockCheckFails === true
        ? Promise.reject(new Error('D1 is down'))
        : Promise.resolve(options.blocked?.includes(userId) === true),
  });
  return { env, auth, store, audits, keys, challenge };
}

const post = (path: string, body: unknown, cookie?: string): Request =>
  new Request(`https://site.example.test/api/app/${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'cf-connecting-ip': '203.0.113.7',
      ...(cookie === undefined ? {} : { cookie }),
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });

const accepts =
  (answer: { userId: string; left?: number } | null): CodeVerifier =>
  () =>
    Promise.resolve(answer);

describe('POST /api/app/sign-in/totp and /sign-in/recovery-code', () => {
  it('lets a session that fails for any other reason through as the Worker error, writing no audit row (#343)', async () => {
    const w = world({ blockCheckFails: true });
    const signingIn = handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    await expect(signingIn).rejects.toThrow('D1 is down');
    expect(w.store['session']).toHaveLength(0);
    expect(w.audits).toHaveLength(0);
  });

  it.each(['totp', 'recovery-code'] as const)(
    'refuses a member a ShyDesk punishment blocks with 403 member_blocked on %s, writing no session and no audit row (#343)',
    async (kind) => {
      const w = world({ blocked: ['u-1'] });
      const response = await handleCodeSignIn(
        post(`sign-in/${kind}`, { challenge: CHALLENGE, code: '123456' }),
        w.env,
        w.auth,
        kind,
        accepts({ userId: 'u-1', left: 9 }),
      );
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: 'member_blocked' });
      expect(response.headers.get('set-cookie')).toBeNull();
      expect(w.store['session']).toHaveLength(0);
      expect(w.audits).toHaveLength(0);
    },
  );

  it('starts a session the bearer token reaches, and audits it with the method, never the code', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(200);
    const { token, userId } = (await response.json()) as { token: string; userId: string };
    expect(userId).toBe('u-1');
    const signedIn = new Request('https://site.example.test/api/app/anything', { headers: { authorization: `Bearer ${token}` } });
    expect((await appSession(signedIn, w.auth))?.userId).toBe('u-1');
    const started = w.audits.find(({ values }) => values[2] === 'session.start');
    expect(started?.values.slice(1, 5)).toEqual(['user:u-1', 'session.start', 'user:u-1', JSON.stringify({ method: 'totp' })]);
    const used = w.audits.find(({ values }) => values[2] === 'method.use');
    expect(used?.values.slice(1, 5)).toEqual(['user:u-1', 'method.use', 'user:u-1', JSON.stringify({ kind: 'totp' })]);
    expect(JSON.stringify(w.audits)).not.toContain('123456');
  });

  it('answers a recovery-code sign-in with the codes left, and audits the code used', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/recovery-code', { challenge: CHALLENGE, code: 'ABCD-EFGH-JKMN-PQRS' }),
      w.env,
      w.auth,
      'recovery-code',
      accepts({ userId: 'u-1', left: 4 }),
    );
    expect(response.status).toBe(200);
    expect(((await response.json()) as { left: number }).left).toBe(4);
    const used = w.audits.find(({ values }) => values[2] === 'recovery_code.use');
    expect(used?.values[4]).toBe(JSON.stringify({ left: 4 }));
    expect(JSON.stringify(w.audits)).not.toContain('ABCD');
  });

  it('answers 401 sign_in_refused when the code is refused, making no session', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '000000' }),
      w.env,
      w.auth,
      'totp',
      accepts(null),
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'sign_in_refused' });
    expect(w.store['session']).toHaveLength(0);
  });

  it('deletes the session and answers 500 when its audit row cannot be written', async () => {
    const w = world({ auditFails: true });
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(500);
    expect(w.store['session']).toHaveLength(0);
  });

  // #400: the try counts against the account on its address, and the address alone (Shyden 2026-11-29).
  it("counts the try against the challenge's address on its connection and against the connection", async () => {
    const w = world({ challenge: { user_id: 'u-1', email: 'M@Example.test' } });
    await handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', () =>
      Promise.resolve(null),
    );
    expect(w.keys).toEqual({ account: ['203.0.113.7|m@example.test'], address: ['203.0.113.7'] });
  });

  it('counts a try with an unknown challenge against the connection alone', async () => {
    const w = world({ challenge: null });
    await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(w.keys).toEqual({ account: [], address: ['203.0.113.7'] });
  });

  it('answers 429 when the address has spent its tries, though the account has room', async () => {
    const w = world({ addressLimited: true });
    const response = await handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', () =>
      Promise.resolve(null),
    );
    expect(response.status).toBe(429);
  });

  it('answers 429 over the IP limit, before checking the code', async () => {
    const w = world({ limited: true });
    let asked = false;
    const response = await handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', () => {
      asked = true;
      return Promise.resolve(null);
    });
    expect(response.status).toBe(429);
    expect(asked).toBe(false);
  });

  it.each([
    ['not JSON', 'nope'],
    ['no code', { challenge: CHALLENGE }],
    ['a number for a code', { challenge: CHALLENGE, code: 123456 }],
  ])('answers 400 to %s', async (_name, body) => {
    const w = world();
    expect((await handleCodeSignIn(post('sign-in/totp', body), w.env, w.auth, 'totp', accepts({ userId: 'u-1' }))).status).toBe(400);
  });

  // The second step (shyden-labs/ShyTalk#677 AC1, AC2): no live challenge, no session, whatever the code.
  it.each(['totp', 'recovery-code'] as const)('answers 401 with no challenge to %s, asking no code and making no session', async (kind) => {
    const w = world();
    let asked = false;
    const response = await handleCodeSignIn(post(`sign-in/${kind}`, { code: '123456' }), w.env, w.auth, kind, () => {
      asked = true;
      return Promise.resolve({ userId: 'u-1' });
    });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'sign_in_refused' });
    expect(asked).toBe(false);
    expect(w.store['session']).toHaveLength(0);
  });

  it.each(['totp', 'recovery-code'] as const)('answers 401 to %s sent an address and a code, as before the second step', async (kind) => {
    const w = world();
    const response = await handleCodeSignIn(
      post(`sign-in/${kind}`, { email: 'm@example.test', code: '123456' }),
      w.env,
      w.auth,
      kind,
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(401);
    expect(w.store['session']).toHaveLength(0);
  });

  it('answers 401 to an unknown or spent challenge, making no session', async () => {
    const w = world({ challenge: null });
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(401);
    expect(w.store['session']).toHaveLength(0);
  });

  it("checks the code against the challenge's address", async () => {
    const w = world();
    const asked: string[] = [];
    await handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', (email) => {
      asked.push(email);
      return Promise.resolve({ userId: 'u-1' });
    });
    expect(asked).toEqual(['m@example.test']);
  });

  it("answers 401 to another member's code, making no session and spending no challenge", async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-other' }),
    );
    expect(response.status).toBe(401);
    expect(w.store['session']).toHaveLength(0);
    expect(w.challenge.spent).toBe(0);
  });

  it('spends the challenge with the right code; the same answer again is refused', async () => {
    const w = world();
    const send = () =>
      handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', accepts({ userId: 'u-1' }));
    expect((await send()).status).toBe(200);
    expect(w.challenge.spent).toBe(1);
    expect((await send()).status).toBe(401);
    expect(w.store['session']).toHaveLength(1);
  });

  it('answers 401 when another answer spent the challenge between lookup and spend, making no session', async () => {
    const w = world({ spentMeanwhile: true });
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(401);
    expect(w.store['session']).toHaveLength(0);
  });

  it('answers 401 to a challenge whose address is no address, asking no code', async () => {
    const w = world({ challenge: { user_id: 'u-1', email: 'nobody' } });
    let asked = false;
    const response = await handleCodeSignIn(post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }), w.env, w.auth, 'totp', () => {
      asked = true;
      return Promise.resolve({ userId: 'u-1' });
    });
    expect(response.status).toBe(401);
    expect(asked).toBe(false);
  });

  it('answers 405 to anything but POST', async () => {
    const w = world();
    const request = new Request('https://site.example.test/api/app/sign-in/totp', { method: 'GET' });
    expect((await handleCodeSignIn(request, w.env, w.auth, 'totp', accepts({ userId: 'u-1' }))).status).toBe(405);
  });
});

describe('sessionCookie (the website keeps a cookie session, shyden-labs/ShyTalk#134)', () => {
  it("is Better Auth's own signed session cookie, which its getSession accepts", async () => {
    const w = world();
    const session = await (await w.auth.$context).internalAdapter.createSession('u-1');
    const cookie = await sessionCookie(w.auth, session.token);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/Secure/);
    expect(cookie).toMatch(/SameSite=Lax/i);
    const found = await w.auth.api.getSession({ headers: new Headers({ cookie: cookie.split(';')[0] ?? '' }) });
    expect(found?.user.id).toBe('u-1');
  });

  it('is refused by getSession when its value is not the signed token', async () => {
    const w = world();
    const session = await (await w.auth.$context).internalAdapter.createSession('u-1');
    const [pair = ''] = (await sessionCookie(w.auth, session.token)).split(';');
    const [name = ''] = pair.split('=');
    expect(await w.auth.api.getSession({ headers: new Headers({ cookie: `${name}=${session.token}.forged` }) })).toBeNull();
  });

  it('comes with a code sign-in, beside the token the app keeps', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.headers.getSetCookie().some((cookie) => cookie.includes('session_token='))).toBe(true);
  });
});

// The website's second step (shyden-labs/ShyTalk#712 Task 2b): the challenge rides a cookie, never the address bar.
describe('a code second step from the challenge cookie', () => {
  it.each(['totp', 'recovery-code'] as const)('signs in from the challenge cookie alone on %s, and spends that cookie', async (kind) => {
    const w = world();
    const response = await handleCodeSignIn(
      post(`sign-in/${kind}`, { code: '123456' }, `${SECOND_STEP_COOKIE}=${CHALLENGE}`),
      w.env,
      w.auth,
      kind,
      accepts({ userId: 'u-1', left: 9 }),
    );
    expect(response.status).toBe(200);
    expect(w.challenge.looked).toEqual([await tokenHash(CHALLENGE)]);
    expect(w.challenge.spends).toEqual([await tokenHash(CHALLENGE)]);
    expect(response.headers.getSetCookie()).toContain(spentChallengeCookie);
    expect(w.store['session']).toHaveLength(1);
  });

  it('takes the cookie when the body sends an empty challenge, among other cookies', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { challenge: '', code: '123456' }, `other=1 ;  ${SECOND_STEP_COOKIE}=${CHALLENGE} ; last=2`),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(response.status).toBe(200);
    expect(w.challenge.spends).toEqual([await tokenHash(CHALLENGE)]);
  });

  it("takes the body's challenge over the cookie's, as the app sends it", async () => {
    const w = world();
    await handleCodeSignIn(
      post('sign-in/totp', { challenge: CHALLENGE, code: '123456' }, `${SECOND_STEP_COOKIE}=other`),
      w.env,
      w.auth,
      'totp',
      accepts({ userId: 'u-1' }),
    );
    expect(w.challenge.looked).toEqual([await tokenHash(CHALLENGE)]);
  });

  it('leaves the cookie on a refused code, so it can be tried again within the 600 s', async () => {
    const w = world();
    const response = await handleCodeSignIn(
      post('sign-in/totp', { code: '000000' }, secondStepCookie(CHALLENGE).split(';')[0]),
      w.env,
      w.auth,
      'totp',
      accepts(null),
    );
    expect(response.status).toBe(401);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(w.challenge.spent).toBe(0);
  });
});
