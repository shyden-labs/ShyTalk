import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { createOTP } from '@better-auth/utils/otp';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { handleSignIn } from '../../workers/web/src/app/sign-in.ts';
import { handleCodeSignIn } from '../../workers/web/src/app/code-sign-in.ts';
import { handleEmailStart, handleEmailVerify, type EmailDeps, type EmailEnv } from '../../workers/web/src/app/email-routes.ts';
import { newToken } from '../../workers/web/src/app/email-code.ts';
import { firstStepDone, issueChallenge, spendChallenge } from '../../workers/web/src/app/second-step.ts';
import { confirmTotp, decryptSecret, setupTotp, signInTotp, totpGoesLive, type TotpEnv } from '../../workers/web/src/app/totp.ts';
import type { MailMessage } from '../../packages/mail/index.ts';
import { APPLE_ID, GOOGLE_IDS, issuer, type Issuer } from '../support/id-tokens.ts';
import { localDev, type LocalDevEnv } from './d1.ts';
import { providerBody } from '../../apps/web/src/account/provider-sign-in.ts';

/**
 * The second step at sign-in on a real D1 (shyden-labs/ShyTalk#677 AC1, AC2,
 * AC3, AC7): a member holding an authenticator gets a challenge, never a
 * session, from Google or an email code; the challenge and the authenticator's
 * code together start one session, once.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let provider: Issuer;
let auth: ShyTalkAuth;
let env: EmailEnv & TotpEnv;
const mails: MailMessage[] = [];
let mailedCode = '100000';

const settings = {
  ENVIRONMENT_NAME: 'dev',
  SITE_ORIGIN: 'https://site.example.test',
  BETTER_AUTH_SECRET: 'an-integration-secret-long-enough-for-better-auth',
  GOOGLE_CLIENT_IDS: GOOGLE_IDS.join(','),
  APPLE_AUDIENCES: APPLE_ID,
} as const;

const deps = {
  pause: () => Promise.resolve(),
  send: (message: MailMessage) => {
    mails.push(message);
    return Promise.resolve({ ok: true, messageId: 'm-1' });
  },
  code: () => mailedCode,
  now: Date.now,
  token: newToken,
  signIn: (user: { id: string; email: string }) => firstStepDone(env, auth, user, { method: 'email' }, Date.now(), newToken),
} as EmailDeps;

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  provider = await issuer(inject('idTokenKeys'));
  auth = createAuth(settings, { database: local.DB, googleKeys: provider.keys, appleKeys: provider.keys });
  env = {
    ...settings,
    SIGNUPS_OPEN: 'true',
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

const count = async (sql: string, ...values: unknown[]): Promise<number> =>
  (
    await local.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`)
      .bind(...values)
      .first<{ n: number }>()
  )?.n ?? -1;

const post = (path: string, body: unknown): Request =>
  new Request(`https://site.example.test/api/app/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7' },
    body: JSON.stringify(body),
  });

/** Gives the member `userId` a live authenticator, as the setup routes would; answers its secret. */
async function liveAuthenticator(userId: string, email: string): Promise<Uint8Array> {
  expect(await setupTotp(env, userId, email, Date.now(), { flow: 'session' })).not.toBeNull();
  const row = await local.DB.prepare('SELECT secret_enc FROM totp_pending WHERE user_id = ?').bind(userId).first<{ secret_enc: string }>();
  const secret = await decryptSecret(env.TOTP_KEY, row?.secret_enc ?? '');
  if (secret === null) throw new Error('the stored secret did not open');
  const step = Math.floor(Date.now() / 30_000) - 1;
  const confirmed = await confirmTotp(env, userId, await createOTP(secret, { digits: 6, period: 30 }).hotp(step), Date.now(), 'session');
  if (confirmed === null) throw new Error('the code was not confirmed');
  await local.DB.batch(totpGoesLive(env, userId, confirmed, Date.now()) as Parameters<LocalDevEnv['DB']['batch']>[0]);
  return secret;
}

async function member(id: string, email: string): Promise<void> {
  const at = new Date().toISOString();
  await local.DB.prepare('INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (?, ?, ?, 1, ?, ?)')
    .bind(id, 'Member', email, at, at)
    .run();
}

const totpVerifier = async (email: string, code: string, now: number) => {
  const userId = await signInTotp(env, email, code, now);
  return userId === null ? null : { userId };
};

describe('the second step on D1', () => {
  it('a Google sign-in for a member holding an authenticator answers a challenge and leaves no session; the code with it starts one session once; the challenge then refuses', async () => {
    const email = 'second-step-google@example.test';
    const first = await handleSignIn(
      post('sign-in/google', { terms: LEGAL_VERSION, idToken: await provider.idToken({ email, sub: 'g-677' }) }),
      env,
      auth,
      'google',
    );
    const { userId } = (await first.json()) as { userId: string };
    const secret = await liveAuthenticator(userId, email);
    await local.DB.prepare('DELETE FROM session WHERE userId = ?').bind(userId).run();

    // The exact body the website's sign-in page sends (shyden-labs/ShyTalk#712; Review Focus 4): no cookie until the second step.
    const again = await handleSignIn(
      post('sign-in/google', providerBody('google', await provider.idToken({ email, sub: 'g-677' }), null, LEGAL_VERSION, 'en')),
      env,
      auth,
      'google',
    );
    expect.soft(again.status).toBe(200);
    expect.soft(again.headers.get('set-cookie')).toBeNull();
    const answer = (await again.json()) as { token?: string; secondStep?: { challenge: string; methods: string[] } };
    expect.soft(answer.token).toBeUndefined();
    expect.soft(answer.secondStep?.methods).toEqual(['totp']);
    expect.soft(await count('session WHERE userId = ?', userId)).toBe(0);

    const code = await createOTP(secret, { digits: 6, period: 30 }).hotp(Math.floor(Date.now() / 30_000));
    const challenge = answer.secondStep?.challenge ?? '';
    const answers = await Promise.all(
      [1, 2, 3].map(() => handleCodeSignIn(post('sign-in/totp', { challenge, code }), env, auth, 'totp', totpVerifier)),
    );
    expect.soft(answers.map((one) => one.status).filter((status) => status === 200)).toHaveLength(1);
    expect.soft(await count('session WHERE userId = ?', userId)).toBe(1);

    const replayed = await handleCodeSignIn(post('sign-in/totp', { challenge, code }), env, auth, 'totp', totpVerifier);
    expect.soft(replayed.status).toBe(401);
  });

  it('an email sign-in code gives a member with no second step a session, and one holding an authenticator a challenge and no session', async () => {
    const plain = 'second-step-plain@example.test';
    const guarded = 'second-step-guarded@example.test';
    await member('u-677-plain', plain);
    await member('u-677-guarded', guarded);
    await liveAuthenticator('u-677-guarded', guarded);

    mailedCode = '677001';
    expect.soft((await handleEmailStart(post('email/start', { email: plain, purpose: 'sign-in' }), env, deps)).status).toBe(202);
    const signedIn = await handleEmailVerify(post('email/verify', { email: plain, purpose: 'sign-in', code: '677001' }), env, deps);
    expect.soft(signedIn.status).toBe(200);
    expect.soft(((await signedIn.json()) as { userId?: string }).userId).toBe('u-677-plain');
    expect.soft(await count('session WHERE userId = ?', 'u-677-plain')).toBe(1);

    mailedCode = '677002';
    expect.soft((await handleEmailStart(post('email/start', { email: guarded, purpose: 'sign-in' }), env, deps)).status).toBe(202);
    const asked = await handleEmailVerify(post('email/verify', { email: guarded, purpose: 'sign-in', code: '677002' }), env, deps);
    expect.soft(asked.status).toBe(200);
    expect.soft(((await asked.json()) as { secondStep?: { methods: string[] } }).secondStep?.methods).toEqual(['totp']);
    expect.soft(await count('session WHERE userId = ?', 'u-677-guarded')).toBe(0);
  });

  it('stores sign-in codes and second-step challenges, refuses an unknown purpose, and spends a challenge once however many times it is sent', async () => {
    await member('u-677-store', 'second-step-store@example.test');
    const now = Date.now();
    await local.DB.prepare(
      "INSERT INTO email_code (address_hash, purpose, code_hash, expires_at, created_at) VALUES ('h', 'sign-in', 'c', ?, ?)",
    )
      .bind(now + 60_000, now)
      .run();
    expect.soft(await count("email_code WHERE purpose = 'sign-in' AND address_hash = 'h'")).toBe(1);
    await expect
      .soft(
        local.DB.prepare(
          "INSERT INTO one_time_token (token_hash, purpose, user_id, email, expires_at) VALUES ('t', 'nonsense', NULL, NULL, 1)",
        ).run(),
      )
      .rejects.toThrow(/CHECK/);

    const challenge = await issueChallenge(env, 'u-677-store', 'second-step-store@example.test', now, newToken);
    expect.soft(await count("one_time_token WHERE purpose = 'second-step' AND user_id = ?", 'u-677-store')).toBe(1);
    const spent = await Promise.all([1, 2, 3].map(() => spendChallenge(env, challenge, Date.now())));
    expect.soft(spent.filter(Boolean)).toHaveLength(1);
  });
});
