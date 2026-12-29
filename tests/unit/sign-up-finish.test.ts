import { describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth } from '../../workers/web/src/auth/better-auth.ts';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import { handleSignUpFinish } from '../../workers/web/src/app/sign-up-finish.ts';
import type { ReadyEnv } from '../../workers/web/src/app/wiring.ts';

/** The busy gate (shyden-labs/ShyTalk#428) saying sign-ups are open. */
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);

/**
 * Finishing a sign-up with no second step (shyden-labs/ShyTalk#677 AC7; Shyden 2026-12-26: offered at sign-up, never
 * required): `POST /api/app/sign-up/finish {signUpToken}` spends the token, makes the member and starts a session.
 * D1 is stood in by recorded statements and scripted rows; Better Auth runs on its memory adapter.
 */

const NOW = 1_800_000_000_000;
const EMAIL = 'new@example.test';

interface Bound {
  sql: string;
  values: unknown[];
}

interface Rows {
  token?: { purpose: string; user_id: string | null; email: string | null; expires_at: number; used_at: number | null } | null;
  /** Rows the token's spend changes: 0 when another request spent it first. */
  spent?: number;
  signUpsOpen?: boolean;
  /** The batch making the member fails. */
  insertFails?: boolean;
  /** A ShyDesk punishment blocks the new member. */
  blocked?: boolean;
}

const LIVE = {
  purpose: 'sign-up',
  user_id: null,
  email: EMAIL,
  expires_at: NOW + 60_000,
  used_at: null,
  // The terms its code carried (shyden-labs/ShyTalk#142).
  terms_version: LEGAL_VERSION,
  terms_locale: 'zh',
  terms_at: NOW - 9_000,
};

function world(rows: Rows = {}) {
  const statements: Bound[] = [];
  const store: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [] };
  const answer = ({ sql }: Bound) => {
    if (sql.startsWith('SELECT purpose')) return { meta: { changes: 0 }, results: rows.token === null ? [] : [rows.token ?? LIVE] };
    if (sql.startsWith('SELECT user_id FROM one_time_token')) return { meta: { changes: 0 }, results: [{ user_id: 'u-new' }] };
    if (sql.startsWith('SELECT id FROM "user"')) return { meta: { changes: 0 }, results: [] };
    if (sql.startsWith('UPDATE one_time_token SET used_at')) return { meta: { changes: rows.spent ?? 1 }, results: [] };
    if (sql.startsWith('INSERT INTO "user"')) {
      store['user']?.push({ id: 'u-new', name: '', email: EMAIL, emailVerified: true, createdAt: new Date(), updatedAt: new Date() });
    }
    return { meta: { changes: 1 }, results: [] };
  };
  const env = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
    SIGNUPS_OPEN: rows.signUpsOpen === false ? 'false' : 'true',
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      batch: (given: Bound[]) => {
        if (rows.insertFails === true && given.some(({ sql }) => sql.startsWith('INSERT INTO "user"')))
          return Promise.reject(new Error('D1 is down'));
        statements.push(...given);
        return Promise.resolve(given.map(answer));
      },
    },
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  } as unknown as ReadyEnv;
  const auth = createAuth(env, {
    database: memoryAdapter(store),
    googleKeys: () => Promise.reject(new Error('unused')),
    appleKeys: () => Promise.reject(new Error('unused')),
    blocked: () => Promise.resolve(rows.blocked === true),
  });
  return { env, auth, store, statements };
}

const DEPS = { now: () => NOW, newId: () => 'u-new', busy: NOT_BUSY };

const finish = (body: unknown, headers: Record<string, string> = {}): Request =>
  new Request('https://site.example.test/api/app/sign-up/finish', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', ...headers },
    body: JSON.stringify(body),
  });

describe('POST /api/app/sign-up/finish', () => {
  it('spends a live sign-up token, makes the member and starts their session, answering {token, userId}', async () => {
    const w = world();
    const answer = await handleSignUpFinish(finish({ signUpToken: 'sign-up-token' }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { token: string; userId: string };
    expect(body.userId).toBe('u-new');
    expect(w.store['session']?.[0]?.['token']).toBe(body.token);
    const spend = w.statements.findIndex(({ sql }) => sql.startsWith('UPDATE one_time_token SET used_at'));
    const made = w.statements.findIndex(({ sql }) => sql.startsWith('INSERT INTO "user"'));
    expect(spend).toBeGreaterThanOrEqual(0);
    expect(made).toBeGreaterThan(spend);
    expect(w.statements[spend]?.values).toEqual([NOW, await tokenHash('sign-up-token')]);
    expect(w.statements[made]?.values.slice(0, 3)).toEqual(['u-new', '', EMAIL]);
    expect(w.statements.some(({ values }) => values.includes('user.create'))).toBe(true);
    // The acceptance is kept with the member made (#142 AC3).
    expect(w.statements.find(({ sql }) => sql.startsWith('INSERT INTO terms_acceptance'))?.values).toEqual([
      'u-new',
      LEGAL_VERSION,
      'zh',
      NOW - 9_000,
    ]);
    expect(w.statements.some(({ values }) => values.includes('terms.accept'))).toBe(true);
    // No method is added: none was chosen.
    expect(w.statements.some(({ values }) => values.includes('method.add'))).toBe(false);
  });

  it('answers 401 when another request spent the token first, making no member', async () => {
    const w = world({ spent: 0 });
    const answer = await handleSignUpFinish(finish({ signUpToken: 'sign-up-token' }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(401);
    expect(w.statements.some(({ sql }) => sql.startsWith('INSERT INTO "user"'))).toBe(false);
    expect(w.store['session']).toHaveLength(0);
  });

  it('answers 401 to an unknown or expired token', async () => {
    expect((await handleSignUpFinish(finish({ signUpToken: 'gone' }), world({ token: null }).env, world().auth, DEPS)).status).toBe(401);
    const expired = world({ token: { ...LIVE, expires_at: NOW - 1 } });
    expect((await handleSignUpFinish(finish({ signUpToken: 'old' }), expired.env, expired.auth, DEPS)).status).toBe(401);
  });

  it('answers 401 to a recovery token, which finishes no sign-up', async () => {
    const w = world({ token: { purpose: 'recovery', user_id: 'u-1', email: null, expires_at: NOW + 60_000, used_at: null } });
    expect((await handleSignUpFinish(finish({ signUpToken: 'recovery-token' }), w.env, w.auth, DEPS)).status).toBe(401);
    expect(w.statements.some(({ sql }) => sql.startsWith('UPDATE one_time_token SET used_at'))).toBe(false);
  });

  it('answers 401 with no token', async () => {
    const w = world();
    expect((await handleSignUpFinish(finish({}), w.env, w.auth, DEPS)).status).toBe(401);
  });

  it('answers 403 while sign-ups are closed', async () => {
    const w = world({ signUpsOpen: false });
    const answer = await handleSignUpFinish(finish({ signUpToken: 'sign-up-token' }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(403);
    expect(w.statements.some(({ sql }) => sql.startsWith('INSERT INTO "user"'))).toBe(false);
  });

  it('answers 409 signed_in to a signed-in caller sending a token, making no member (#213)', async () => {
    const w = world();
    w.store['user']?.push({
      id: 'u-in',
      name: 'In',
      email: 'in@example.test',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { token } = await (await w.auth.$context).internalAdapter.createSession('u-in');
    const answer = await handleSignUpFinish(
      finish({ signUpToken: 'sign-up-token' }, { authorization: `Bearer ${token}` }),
      w.env,
      w.auth,
      DEPS,
    );
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: 'signed_in' });
    expect(w.statements.some(({ sql }) => sql.startsWith('INSERT INTO "user"'))).toBe(false);
  });

  it('answers 401 to a signed-in caller sending no token: there is no sign-up to finish', async () => {
    const w = world();
    w.store['user']?.push({
      id: 'u-in',
      name: 'In',
      email: 'in@example.test',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const { token } = await (await w.auth.$context).internalAdapter.createSession('u-in');
    const answer = await handleSignUpFinish(finish({}, { authorization: `Bearer ${token}` }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(401);
    expect(w.statements.some(({ sql }) => sql.startsWith('UPDATE one_time_token SET used_at'))).toBe(false);
  });

  it('answers 500 setup_failed when the member cannot be written, starting no session', async () => {
    const w = world({ insertFails: true });
    const answer = await handleSignUpFinish(finish({ signUpToken: 'sign-up-token' }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(500);
    expect(await answer.json()).toEqual({ error: 'setup_failed' });
    expect(w.store['session']).toHaveLength(0);
  });

  it('answers 403 member_blocked when a ShyDesk punishment blocks the new member, starting no session', async () => {
    const w = world({ blocked: true });
    const answer = await handleSignUpFinish(finish({ signUpToken: 'sign-up-token' }), w.env, w.auth, DEPS);
    expect(answer.status).toBe(403);
    expect(w.store['session']).toHaveLength(0);
  });

  it('answers 405 to anything but POST', async () => {
    const w = world();
    const answer = await handleSignUpFinish(new Request('https://site.example.test/api/app/sign-up/finish'), w.env, w.auth, DEPS);
    expect(answer.status).toBe(405);
  });
});
