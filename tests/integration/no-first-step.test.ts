import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOTP } from '@better-auth/utils/otp';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { handleCodeSignIn } from '../../workers/web/src/app/code-sign-in.ts';
import { handlePasskey } from '../../workers/web/src/app/passkey.ts';
import { replaceRecoveryCodes } from '../../workers/web/src/app/recovery-codes.ts';
import { confirmTotp, decryptSecret, setupTotp, totpGoesLive, type TotpEnv } from '../../workers/web/src/app/totp.ts';
import { codeVerifier, passkeyRouteDeps, type ReadyEnv } from '../../workers/web/src/app/wiring.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * No second step signs in on its own, on a real D1 (shyden-labs/ShyTalk#677 AC1): a member holding an authenticator
 * and recovery codes sends the authenticator's right code, a right recovery code and a passkey sign-in with no first
 * step (Google, Apple or a mailed code) before them, and each route answers 401 and makes no session.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let auth: ShyTalkAuth;
let env: ReadyEnv & TotpEnv;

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
    TOTP_KEY: 'an-integration-totp-key-long-enough',
    DB: local.DB,
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  };
});

afterAll(async () => {
  await dispose();
});

const post = (path: string, body: unknown): Request =>
  new Request(`https://site.example.test/api/app/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.8' },
    body: JSON.stringify(body),
  });

const sessionsOf = async (userId: string): Promise<number> =>
  (await local.DB.prepare('SELECT COUNT(*) AS n FROM session WHERE userId = ?').bind(userId).first<{ n: number }>())?.n ?? -1;

describe('no second step on its own, on D1', () => {
  it('refuses the authenticator, a recovery code and a passkey with 401 when no first step came before, making no session', async () => {
    const [id, email] = ['u-alone', 'alone@example.test'];
    const at = new Date().toISOString();
    await local.DB.prepare('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)')
      .bind(id, 'Member', email, at, at)
      .run();

    // A live authenticator, as the setup routes make one, and a set of recovery codes.
    expect(await setupTotp(env, id, email, Date.now(), { flow: 'session' })).not.toBeNull();
    const pending = await local.DB.prepare('SELECT secret_enc FROM totp_pending WHERE user_id = ?')
      .bind(id)
      .first<{ secret_enc: string }>();
    const secret = await decryptSecret(env.TOTP_KEY, pending?.secret_enc ?? '');
    if (secret === null) throw new Error('the stored secret did not open');
    const otp = createOTP(secret, { digits: 6, period: 30 });
    const step = Math.floor(Date.now() / 30_000);
    const confirmed = await confirmTotp(env, id, await otp.hotp(step - 1), Date.now(), 'session');
    if (confirmed === null) throw new Error('the code was not confirmed');
    await local.DB.batch(totpGoesLive(env, id, confirmed, Date.now()) as Parameters<LocalDevEnv['DB']['batch']>[0]);
    const { statements, codes } = await replaceRecoveryCodes(env, id, `user:${id}`);
    await local.DB.batch(statements as Parameters<LocalDevEnv['DB']['batch']>[0]);

    const totp = await handleCodeSignIn(
      post('sign-in/totp', { email, code: await otp.hotp(step) }),
      env,
      auth,
      'totp',
      codeVerifier('totp', env, env.TOTP_KEY),
    );
    expect.soft(totp.status, 'the authenticator alone').toBe(401);

    const recovery = await handleCodeSignIn(
      post('sign-in/recovery-code', { email, code: codes[0] }),
      env,
      auth,
      'recovery-code',
      codeVerifier('recovery-code', env, undefined),
    );
    expect.soft(recovery.status, 'a recovery code alone').toBe(401);

    const passkeyAsked = post('passkey/sign-in/options', {});
    const options = await handlePasskey(passkeyAsked, 'sign-in/options', passkeyRouteDeps(passkeyAsked, env, auth, new Map()));
    expect.soft(options.status, 'a passkey alone').toBe(401);

    expect(await sessionsOf(id)).toBe(0);
  });
});
