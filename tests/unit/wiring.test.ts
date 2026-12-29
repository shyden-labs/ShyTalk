import { describe, expect, it, vi } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createOTP } from '@better-auth/utils/otp';
import { createAuth } from '../../workers/web/src/auth/better-auth.ts';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import { encryptSecret } from '../../workers/web/src/app/totp.ts';
import {
  busyGate,
  setupDeps,
  codeVerifier,
  accountLimit,
  ipLimit,
  passkeyHooksFor,
  passkeyRouteDeps,
  sessionReader,
  totpRouteDeps,
  type ReadyEnv,
  emailSignIn,
} from '../../workers/web/src/app/wiring.ts';

// The busy gate (shyden-labs/ShyTalk#428) reads Cloudflare's analytics, so here it answers busy and records its env.
const gate = vi.hoisted(() => ({ envs: [] as unknown[] }));
vi.mock('../../workers/web/src/app/busy-gate.ts', () => ({
  signUpsBusy: (env: unknown) => {
    gate.envs.push(env);
    return Promise.resolve(true);
  },
}));

/**
 * How the router joins the real pieces (plan 7, shyden-labs/ShyTalk#134):
 * each factory's functions are called against Better Auth on its memory
 * adapter and a D1 stand-in answering by statement, so every piece the router
 * hands a route is shown to reach the right code.
 */

const SECRET = 'a-test-secret-that-is-long-enough-for-better-auth';
const TOTP_KEY = 'a-test-totp-key-long-enough-to-derive-from';
const RFC_SECRET = new TextEncoder().encode('12345678901234567890');

interface Bound {
  sql: string;
  values: unknown[];
}

type Answer = { changes?: number; rows?: unknown[] };

function world(answers: Record<string, Answer> = {}) {
  const statements: Bound[] = [];
  const keys: string[] = [];
  const answerFor = (sql: string) => {
    const match = Object.keys(answers).find((prefix) => sql.startsWith(prefix));
    const found = match === undefined ? {} : (answers[match] ?? {});
    return { meta: { changes: found.changes ?? 1 }, results: found.rows ?? [] };
  };
  const store: Record<string, Record<string, unknown>[]> = {
    user: [{ id: 'u-1', name: 'Member', email: 'm@example.test', emailVerified: true, createdAt: new Date(), updatedAt: new Date() }],
    session: [],
    account: [],
    verification: [],
    passkey: [],
  };
  const ready = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: SECRET,
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      batch: (list: Bound[]) => {
        statements.push(...list);
        return Promise.resolve(list.map(({ sql }) => answerFor(sql)));
      },
    },
    // The address-only limit (shyden-labs/ShyTalk#400): TOTP setup and passkeys count only against it.
    SIGN_IN_ADDRESS_LIMIT: {
      limit: ({ key }: { key: string }) => {
        keys.push(key);
        return Promise.resolve({ success: true });
      },
    },
  } as unknown as ReadyEnv;
  const auth = createAuth(ready, {
    database: memoryAdapter(store),
    googleKeys: () => Promise.reject(new Error('unused')),
    appleKeys: () => Promise.reject(new Error('unused')),
  });
  return { ready, auth, store, statements, keys };
}

const bare = (headers: Record<string, string> = {}): Request => new Request('https://site.example.test/api/app/x', { headers });

async function signedIn(w: ReturnType<typeof world>): Promise<Request> {
  const session = await (await w.auth.$context).internalAdapter.createSession('u-1');
  return bare({ authorization: `Bearer ${session.token}` });
}

describe('setupDeps, sessionReader and ipLimit', () => {
  it("are the real clock, member ids and busy gate, Better Auth's session, and the IP limit (keyed 'unknown' without an address)", async () => {
    const w = world();
    const deps = setupDeps(w.ready);
    expect(deps.now).toBe(Date.now);
    expect(deps.newId()).toMatch(/^[0-9a-f-]{36}$/);
    expect(await deps.busy()).toBe(true);
    expect(await busyGate(w.ready)()).toBe(true);
    expect(gate.envs).toEqual([w.ready, w.ready]);
    expect((await sessionReader(w.auth)(await signedIn(w)))?.userId).toBe('u-1');
    expect(await ipLimit(bare({ 'cf-connecting-ip': '203.0.113.7' }), w.ready)()).toBe(true);
    expect(await ipLimit(bare(), w.ready)()).toBe(true);
    expect(w.keys).toEqual(['203.0.113.7', 'unknown']);
  });
});

describe('codeVerifier', () => {
  it("checks a recovery code with the address's tries", async () => {
    const w = world({ 'UPDATE sign_in_lock SET wrong_tries = wrong_tries + 1': { changes: 0 } });
    expect(await codeVerifier('recovery-code', w.ready, TOTP_KEY)('m@example.test', 'ABCD-EFGH-JKMN-PQRS', Date.now())).toBeNull();
    expect(w.statements.some(({ sql }) => sql.includes("kind = 'recovery-code'"))).toBe(true);
  });

  it('checks an authenticator code under TOTP_KEY, answering its member', async () => {
    const now = 1_800_000_000_000;
    const w = world({
      'SELECT id FROM "user"': { rows: [{ id: 'u-1' }] },
      'SELECT id, secret_enc': { rows: [{ id: 4, secret_enc: await encryptSecret(TOTP_KEY, RFC_SECRET), last_step: 0 }] },
    });
    const code = await createOTP(RFC_SECRET, { digits: 6, period: 30 }).hotp(Math.floor(now / 30_000));
    expect(await codeVerifier('totp', w.ready, TOTP_KEY)('m@example.test', code, now)).toEqual({ userId: 'u-1' });
  });

  it('answers null for an authenticator code that is refused', async () => {
    const w = world({ 'UPDATE sign_in_lock SET wrong_tries = wrong_tries + 1': { changes: 0 } });
    expect(await codeVerifier('totp', w.ready, TOTP_KEY)('m@example.test', '000000', Date.now())).toBeNull();
  });
});

describe('totpRouteDeps', () => {
  it('limits by IP, refuses no session and no token, and reads a signed-in member as a session flow', async () => {
    const w = world({ 'SELECT id FROM sign_in_method': { rows: [] } });
    expect(await totpRouteDeps(bare(), w.ready, TOTP_KEY, w.auth).limit()).toBe(true);
    const refused = await totpRouteDeps(bare(), w.ready, TOTP_KEY, w.auth).identity(null);
    expect(refused instanceof Response && refused.status).toBe(401);
    const deps = totpRouteDeps(await signedIn(w), w.ready, TOTP_KEY, w.auth);
    expect(await deps.identity(null)).toEqual({ kind: 'session', userId: 'u-1' });
    await deps.setup('u-1', 'm@example.test');
    const pending = w.statements.find(({ sql }) => sql.startsWith('INSERT INTO totp_pending'));
    expect(pending?.values[2]).toBe('session');
  });

  it("ties a recovery's authenticator to its token and lets it replace a live one", async () => {
    const hash = await tokenHash('recovery-token');
    const w = world({
      'SELECT purpose': { rows: [{ purpose: 'recovery', user_id: 'u-1', email: null, expires_at: Date.now() + 60_000, used_at: null }] },
      'SELECT id, completes_at': { rows: [{ id: 3, completes_at: Date.now() - 1 }] },
    });
    const deps = totpRouteDeps(bare(), w.ready, TOTP_KEY, w.auth);
    expect(await deps.identity('recovery-token')).toMatchObject({ kind: 'recovery', tokenHash: hash });
    await deps.setup('u-1', 'm@example.test');
    expect(w.statements.some(({ sql }) => sql.startsWith('SELECT id FROM sign_in_method'))).toBe(false);
    expect(w.statements.find(({ sql }) => sql.startsWith('INSERT INTO totp_pending'))?.values[2]).toBe(hash);
  });

  it("reads a member's address, empty when there is none, confirms against the pending one, finishes, and makes the cookie", async () => {
    const w = world({ 'SELECT email FROM "user"': { rows: [{ email: 'm@example.test' }] }, 'SELECT secret_enc': { rows: [] } });
    const deps = totpRouteDeps(bare(), w.ready, TOTP_KEY, w.auth);
    expect(await deps.emailOf('u-1')).toBe('m@example.test');
    expect(await totpRouteDeps(bare(), world().ready, TOTP_KEY, w.auth).emailOf('u-none')).toBe('');
    expect(await deps.confirm('u-1', '123456')).toBeNull();
    const finished = await deps.finish({ kind: 'session', userId: 'u-1' }, { secretEnc: 'sealed', step: 7 });
    expect(finished).toMatchObject({ userId: 'u-1' });
    expect(w.statements.some(({ sql }) => sql.startsWith('INSERT INTO sign_in_method'))).toBe(true);
    expect(await deps.sessionCookie('t-1')).toMatch(/session_token=/);
  });
});

describe('passkeyHooksFor and passkeyRouteDeps', () => {
  it("reads who a token's hash names, and prepares a setup for the passkey", async () => {
    const w = world({ 'SELECT COUNT(*) AS n FROM recovery_code': { rows: [{ n: 3 }] } });
    const hooks = passkeyHooksFor(w.ready, new Map());
    expect(await hooks.resolveUser('unknown-hash')).toBeNull();
    await hooks.afterRegistration(null, 'u-1');
    expect(w.statements.some(({ values }) => values[2] === 'method.add')).toBe(true);
  });

  it('limits, reads the session, refuses an unknown setup, starts and audits sessions, makes the cookie and undoes a sign-up', async () => {
    const w = world();
    const deps = passkeyRouteDeps(bare(), w.ready, w.auth, new Map());
    expect(await deps.limit()).toBe(true);
    expect(await deps.session()).toBeNull();
    const refused = await deps.identity(null, null);
    expect(refused instanceof Response && refused.status).toBe(401);
    const started = await deps.startSession('u-1', { method: 'passkey' });
    if (started instanceof Response) throw new Error('refused');
    expect(await deps.signedIn('u-1', started.token)).toBeNull();
    expect(await deps.sessionCookie(started.token)).toMatch(/session_token=/);
    await deps.undoSignUp('u-new');
    expect(w.statements.some(({ sql, values }) => sql.startsWith('DELETE FROM "user"') && values[0] === 'u-new')).toBe(true);
  });
});

// The second step (shyden-labs/ShyTalk#677): the passkey routes take and spend the first step's challenge on D1, and
// an email code's sign-in ends as every first step does.
describe('the second step in the wiring', () => {
  it('takes and spends a challenge by its hash, and ends a session the plugin made', async () => {
    const live = {
      'SELECT user_id, email, expires_at FROM one_time_token': {
        rows: [{ user_id: 'u-1', email: 'm@example.test', expires_at: Number.MAX_SAFE_INTEGER }],
      },
    };
    const w = world(live);
    const deps = passkeyRouteDeps(bare(), w.ready, w.auth, new Map());
    expect(await deps.secondStep.take('a-challenge')).toEqual({ userId: 'u-1', email: 'm@example.test' });
    expect(await deps.secondStep.spend('a-challenge')).toBe(true);
    expect(w.statements.at(-1)?.sql).toMatch(/^UPDATE one_time_token SET used_at/u);
    const made = await (await w.auth.$context).internalAdapter.createSession('u-1');
    await deps.endSession(made.token);
    expect(w.store['session']).toHaveLength(0);
  });

  it('emailSignIn asks a member holding an authenticator for the second step, and starts a session for one holding none', async () => {
    const asked = world({ 'SELECT (SELECT COUNT(*) FROM passkey': { rows: [{ passkeys: 0, totps: 1, codes: 10 }] } });
    const challenged = await emailSignIn(asked.ready, asked.auth)({ id: 'u-1', email: 'm@example.test' });
    expect(((await challenged.json()) as { secondStep?: { methods: string[] } }).secondStep?.methods).toEqual(['totp', 'recovery-code']);
    expect(asked.store['session']).toHaveLength(0);
    const plain = world({ 'SELECT (SELECT COUNT(*) FROM passkey': { rows: [{ passkeys: 0, totps: 0, codes: 0 }] } });
    const signedIn = await emailSignIn(plain.ready, plain.auth)({ id: 'u-1', email: 'm@example.test' });
    expect(((await signedIn.json()) as { userId?: string }).userId).toBe('u-1');
    expect(plain.store['session']).toHaveLength(1);
    expect(
      plain.statements.some(({ values }) => values.some((value) => typeof value === 'string' && value.includes('"method":"email"'))),
    ).toBe(true);
  });
});

// Shyden 2026-11-29 (shyden-labs/ShyTalk#400): a sign-in counts against the account on its address (10 a minute) and
// against the address alone (60 a minute), so one connection shared by a class or a family is not locked out.
describe('accountLimit', () => {
  const limits = (account: boolean, address: boolean) => {
    const keys = { account: [] as string[], address: [] as string[] };
    const ready = {
      SIGN_IN_LIMIT: { limit: ({ key }: { key: string }) => (keys.account.push(key), Promise.resolve({ success: account })) },
      SIGN_IN_ADDRESS_LIMIT: { limit: ({ key }: { key: string }) => (keys.address.push(key), Promise.resolve({ success: address })) },
    } as unknown as ReadyEnv;
    return { ready, keys };
  };

  it('counts the account on its address and the address alone, the account trimmed and lower-cased', async () => {
    const { ready, keys } = limits(true, true);
    expect(await accountLimit(bare({ 'cf-connecting-ip': '203.0.113.7' }), ready, '  Ana@Example.TEST ')()).toBe(true);
    expect(keys).toEqual({ account: ['203.0.113.7|ana@example.test'], address: ['203.0.113.7'] });
  });

  it("keys an unknown address as 'unknown'", async () => {
    const { ready, keys } = limits(true, true);
    await accountLimit(bare(), ready, 'member:u-1')();
    expect(keys).toEqual({ account: ['unknown|member:u-1'], address: ['unknown'] });
  });

  it('refuses when the account has spent its tries, though the address has room', async () => {
    expect(await accountLimit(bare(), limits(false, true).ready, 'a@b.test')()).toBe(false);
  });

  it('refuses when the address has spent its tries, though the account has room', async () => {
    expect(await accountLimit(bare(), limits(true, false).ready, 'a@b.test')()).toBe(false);
  });
});

// #400: an authenticator setup needs a session or a setup token, and a passkey a signed answer, so neither can be
// guessed: each try counts only against the address's 60 a minute.
describe('the setup and passkey limits', () => {
  it('count only against the address', async () => {
    const w = world();
    const keys = { account: [] as string[], address: [] as string[] };
    const ready = {
      ...w.ready,
      SIGN_IN_LIMIT: { limit: ({ key }: { key: string }) => (keys.account.push(key), Promise.resolve({ success: true })) },
      SIGN_IN_ADDRESS_LIMIT: { limit: ({ key }: { key: string }) => (keys.address.push(key), Promise.resolve({ success: true })) },
    } as unknown as ReadyEnv;
    const request = bare({ 'cf-connecting-ip': '203.0.113.7' });
    expect(await totpRouteDeps(request, ready, 'a-totp-key', w.auth).limit()).toBe(true);
    expect(await passkeyRouteDeps(request, ready, w.auth, {} as never).limit()).toBe(true);
    expect(keys).toEqual({ account: [], address: ['203.0.113.7', '203.0.113.7'] });
  });
});
