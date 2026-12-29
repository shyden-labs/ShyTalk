import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import { handleSignUpFinish } from '../../workers/web/src/app/sign-up-finish.ts';
import { handleMethods } from '../../workers/web/src/app/methods.ts';
import { setupDeps, sessionReader, type ReadyEnv } from '../../workers/web/src/app/wiring.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * Skipping the second step at sign-up, on a real D1 (shyden-labs/ShyTalk#677 AC6): the mailed code's sign-up token
 * finishes the account with no second step, starting one session; the spent token finishes nothing again.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let auth: ShyTalkAuth;
let env: ReadyEnv;

const settings = {
  ENVIRONMENT_NAME: 'dev',
  SITE_ORIGIN: 'https://site.example.test',
  BETTER_AUTH_SECRET: 'an-integration-secret-long-enough-for-better-auth',
  GOOGLE_CLIENT_IDS: 'g',
  APPLE_AUDIENCES: 'a',
} as const;

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  auth = createAuth(settings, {
    database: local.DB,
    googleKeys: () => Promise.reject(new Error('unused')),
    appleKeys: () => Promise.reject(new Error('unused')),
  });
  env = {
    ...settings,
    SIGNUPS_OPEN: 'true',
    DB: local.DB,
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  };
});

afterAll(async () => {
  await dispose();
});

const finish = (body: unknown): Request =>
  new Request('https://site.example.test/api/app/sign-up/finish', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.6' },
    body: JSON.stringify(body),
  });

const count = async (sql: string, ...values: unknown[]): Promise<number> =>
  (
    await local.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
      .bind(...values)
      .first<{ n: number }>()
  )?.n ?? -1;

describe('skipping the second step at sign-up, on D1', () => {
  it('finishes the account with the sign-up token alone, starting one session, and refuses the spent token', async () => {
    const email = 'skips@example.test';
    const acceptedAt = Date.now() - 3_000;
    await local.DB.prepare(
      "INSERT INTO one_time_token (token_hash, purpose, user_id, email, expires_at, terms_version, terms_locale, terms_at) VALUES (?, 'sign-up', NULL, ?, ?, ?, 'id', ?)",
    )
      .bind(await tokenHash('d1-skip-token'), email, Date.now() + 600_000, LEGAL_VERSION, acceptedAt)
      .run();

    const finished = await handleSignUpFinish(finish({ signUpToken: 'd1-skip-token' }), env, auth, setupDeps(env));
    expect.soft(finished.status, 'the first finish').toBe(200);
    const { userId, token } = (await finished.json()) as { userId?: string; token?: string };
    expect.soft(await count('user WHERE email = ?', email), 'one member').toBe(1);
    expect.soft(await count('session WHERE userId = ?', userId ?? ''), 'one session').toBe(1);
    expect.soft(await count('sign_in_method WHERE user_id = ?', userId ?? ''), 'no second step').toBe(0);
    expect.soft(await count('one_time_token WHERE email = ? AND used_at IS NOT NULL', email), 'the token spent').toBe(1);
    // The member's acceptance is kept with them (shyden-labs/ShyTalk#142 AC3).
    const accepted = await local.DB.prepare('SELECT version, locale, accepted_at FROM terms_acceptance WHERE user_id = ?')
      .bind(userId ?? '')
      .all();
    expect.soft(accepted.results, 'the acceptance kept').toEqual([{ version: LEGAL_VERSION, locale: 'id', accepted_at: acceptedAt }]);
    // The member reads it back through their new session (#142 AC3).
    const readBack = await handleMethods(
      new Request('https://site.example.test/api/app/terms-acceptances', { headers: { authorization: `Bearer ${token ?? ''}` } }),
      env,
      sessionReader(auth),
    );
    expect.soft(readBack.status, 'the read-back').toBe(200);
    expect.soft(await readBack.json(), 'the read-back').toEqual({
      acceptances: [{ acceptedAt: new Date(acceptedAt).toISOString(), version: LEGAL_VERSION, locale: 'id' }],
    });

    const again = await handleSignUpFinish(finish({ signUpToken: 'd1-skip-token' }), env, auth, setupDeps(env));
    expect.soft(again.status, 'the spent token').toBe(401);
    expect(await count('session WHERE userId = ?', userId ?? ''), 'still one session').toBe(1);
  });
});
