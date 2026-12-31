import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { createOTP } from '@better-auth/utils/otp';
import { exportPKCS8, generateKeyPair } from 'jose';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { handleCodeSignIn, sessionCookie } from '../../workers/web/src/app/code-sign-in.ts';
import { SECOND_STEP_COOKIE, spentChallengeCookie } from '../../workers/web/src/app/second-step.ts';
import { decideProviderSignIn, type Provider, type SignInEnv } from '../../workers/web/src/app/sign-in.ts';
import { confirmTotp, decryptSecret, setupTotp, signInTotp, totpGoesLive, type TotpEnv } from '../../workers/web/src/app/totp.ts';
import { handleWebSignIn, type WebSignInDeps } from '../../workers/web/src/app/web-sign-in.ts';
import type { WebEnv } from '../../workers/web/src/web.ts';
import { APPLE_ID, GOOGLE_IDS, issuer, type Issuer, type TokenEndpoint } from '../support/id-tokens.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * The website's Google and Apple sign-in on a real D1 (shyden-labs/ShyTalk#712, plan Task 4): the start sends the
 * visitor to the vendor, the vendor's token endpoint is stood in by the test issuer, and the callback's answer is
 * followed to a session Better Auth accepts, a second step, or one session for a replayed callback.
 */

const ORIGIN = 'https://site.example.test';
const WEB_GOOGLE_ID = 'web.apps.googleusercontent.com';
const WEB_APPLE_ID = 'app.shytalk.web.test';
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let provider: Issuer;
let auth: ShyTalkAuth;
let env: WebEnv & TotpEnv & SignInEnv;

const settings = {
  ENVIRONMENT_NAME: 'dev',
  SITE_ORIGIN: ORIGIN,
  BETTER_AUTH_SECRET: 'an-integration-secret-long-enough-for-better-auth',
  GOOGLE_CLIENT_IDS: GOOGLE_IDS.join(','),
  APPLE_AUDIENCES: `${APPLE_ID},${WEB_APPLE_ID}`,
} as const;

/** A P-256 key in PKCS #8 PEM, as Apple's console hands out a Sign in with Apple key. */
async function appleKeyPem(): Promise<string> {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  return exportPKCS8(privateKey);
}

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  provider = await issuer(inject('idTokenKeys'));
  auth = createAuth(settings, { database: local.DB, googleKeys: provider.keys, appleKeys: provider.keys });
  env = {
    ...settings,
    DB: local.DB,
    SIGNUPS_OPEN: 'true',
    TOTP_KEY: 'an-integration-totp-key-long-enough',
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    WEB_GOOGLE_CLIENT_ID: WEB_GOOGLE_ID,
    GOOGLE_WEB_CLIENT_SECRET: 'a-google-web-client-secret',
    WEB_APPLE_SERVICES_ID: WEB_APPLE_ID,
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_WEB_KEY_ID: 'KEY1234567',
    APPLE_WEB_KEY: await appleKeyPem(),
  } as unknown as WebEnv & TotpEnv & SignInEnv;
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

const depsFor = (vendor: TokenEndpoint): WebSignInDeps => ({
  fetch: vendor.fetch,
  now: Date.now,
  random: (n) => crypto.getRandomValues(new Uint8Array(n)),
  allowed: () => Promise.resolve(true),
  decide: (which, given) => decideProviderSignIn(env, auth, which, given, NOT_BUSY),
  sessionCookie: (token) => sessionCookie(auth, token),
});

/** The `name=value` of the answer's cookie called `name`, or undefined. */
const cookieNamed = (answer: Response, name: string): string | undefined =>
  answer.headers
    .getSetCookie()
    .map((line) => line.split(';')[0] ?? '')
    .find((pair) => pair.startsWith(`${name}=`));

interface Started {
  cookie: string;
  state: string;
  nonce: string;
}

/** Sends the start for `which` and reads what the vendor would be handed. */
async function start(which: Provider, vendor: TokenEndpoint, terms: string | null): Promise<Started> {
  const query = new URLSearchParams({ lang: 'en', ...(terms === null ? {} : { terms }) });
  const answer = await handleWebSignIn(
    new Request(`${ORIGIN}/api/web/sign-in/${which}?${query.toString()}`, { headers: { 'sec-fetch-site': 'same-origin' } }),
    env,
    depsFor(vendor),
  );
  expect(answer.status).toBe(303);
  const authorize = new URL(answer.headers.get('location') ?? '');
  const cookie = answer.headers
    .getSetCookie()
    .map((line) => line.split(';')[0] ?? '')
    .find((pair) => pair.startsWith('__Host-shytalk-sign-in='));
  return { cookie: cookie ?? '', state: authorize.searchParams.get('state') ?? '', nonce: authorize.searchParams.get('nonce') ?? '' };
}

/** The vendor's return to the callback: Google by GET, Apple by a form POST. */
function callback(which: Provider, code: string, started: Started): Request {
  const url = `${ORIGIN}/api/web/sign-in/${which}/callback`;
  const params = new URLSearchParams({ code, state: started.state });
  if (which === 'google') return new Request(`${url}?${params.toString()}`, { headers: { cookie: started.cookie } });
  return new Request(url, {
    method: 'POST',
    headers: { cookie: started.cookie, 'content-type': 'application/x-www-form-urlencoded' },
    body: params.toString(),
  });
}

/** Whether Better Auth takes `pair` (a session cookie's `name=value`) as a live session. */
const sessionTaken = async (pair: string): Promise<boolean> =>
  (await auth.api.getSession({ headers: new Headers({ cookie: pair }) })) !== null;

const sessionName = async (): Promise<string> => (await auth.$context).authCookies.sessionToken.name;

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

const totpVerifier = async (email: string, code: string, now: number) => {
  const userId = await signInTotp(env, email, code, now);
  return userId === null ? null : { userId };
};

describe('website sign-in on D1', () => {
  it.each([
    ['google', 'web-google@example.test', 'g-web-1'],
    ['apple', 'web-apple@example.test', 'apple-web-1'],
  ] as const)(
    'a %s start with the terms, then its callback, makes a member, its terms row and a session cookie Better Auth accepts',
    async (which, email, sub) => {
      const vendor = provider.tokenEndpoint();
      const started = await start(which, vendor, LEGAL_VERSION);
      vendor.grant(`code-${sub}`, started.nonce, { email, sub });

      const answer = await handleWebSignIn(callback(which, `code-${sub}`, started), env, depsFor(vendor));

      expect.soft(answer.status).toBe(303);
      expect.soft(new URL(answer.headers.get('location') ?? '', ORIGIN).pathname).toBe('/account/');
      const pair = cookieNamed(answer, await sessionName());
      expect.soft(pair).toBeDefined();
      expect.soft(await sessionTaken(pair ?? '')).toBe(true);
      const user = await local.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first<{ id: string }>();
      expect.soft(user).not.toBeNull();
      expect.soft(await count("terms_acceptance WHERE user_id = ? AND version = ? AND locale = 'en'", user?.id, LEGAL_VERSION)).toBe(1);
      expect.soft(vendor.asked.map(({ url }) => url)).toHaveLength(1);
    },
  );

  it('a member holding an authenticator is sent to the second step with the challenge only in its cookie; that cookie and a right code sign in and clear it', async () => {
    const email = 'web-second-step@example.test';
    const first = provider.tokenEndpoint();
    const joined = await start('google', first, LEGAL_VERSION);
    first.grant('code-join', joined.nonce, { email, sub: 'g-web-step' });
    await handleWebSignIn(callback('google', 'code-join', joined), env, depsFor(first));
    const user = await local.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first<{ id: string }>();
    const secret = await liveAuthenticator(user?.id ?? '', email);
    await local.DB.prepare('DELETE FROM session WHERE userId = ?').bind(user?.id).run();

    const vendor = provider.tokenEndpoint();
    const started = await start('google', vendor, null);
    vendor.grant('code-step', started.nonce, { email, sub: 'g-web-step' });
    const answer = await handleWebSignIn(callback('google', 'code-step', started), env, depsFor(vendor));

    expect.soft(answer.status).toBe(303);
    const location = new URL(answer.headers.get('location') ?? '', ORIGIN);
    expect.soft(`${location.pathname}${location.hash}`).toBe('/sign-in/#second-step&methods=totp');
    expect.soft(location.search).toBe('');
    expect.soft(cookieNamed(answer, await sessionName())).toBeUndefined();
    expect.soft(await count('session WHERE userId = ?', user?.id)).toBe(0);
    const stepCookie = cookieNamed(answer, SECOND_STEP_COOKIE);
    expect.soft(stepCookie).toBeDefined();
    const challenge = stepCookie?.slice(SECOND_STEP_COOKIE.length + 1) ?? '';
    expect.soft(challenge).not.toBe('');
    expect.soft(answer.headers.get('location') ?? '').not.toContain(challenge);

    const code = await createOTP(secret, { digits: 6, period: 30 }).hotp(Math.floor(Date.now() / 30_000));
    const signedIn = await handleCodeSignIn(
      new Request(`${ORIGIN}/api/app/sign-in/totp`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.7', cookie: stepCookie ?? '' },
        body: JSON.stringify({ code }),
      }),
      env,
      auth,
      'totp',
      totpVerifier,
    );
    expect.soft(signedIn.status).toBe(200);
    expect.soft(((await signedIn.json()) as { token?: string }).token).toEqual(expect.any(String));
    expect.soft(signedIn.headers.getSetCookie()).toContain(spentChallengeCookie);
    expect.soft(await count('session WHERE userId = ?', user?.id)).toBe(1);
  });

  it('an unknown Google identity started without the terms is sent back with no_account, and no member or session is made', async () => {
    const email = 'web-no-terms@example.test';
    const vendor = provider.tokenEndpoint();
    const started = await start('google', vendor, null);
    vendor.grant('code-no-terms', started.nonce, { email, sub: 'g-web-no-terms' });

    const answer = await handleWebSignIn(callback('google', 'code-no-terms', started), env, depsFor(vendor));

    expect.soft(answer.status).toBe(303);
    const location = new URL(answer.headers.get('location') ?? '', ORIGIN);
    expect.soft(location.pathname).toBe('/sign-in/');
    expect.soft(location.searchParams.get('error')).toBe('no_account');
    expect.soft(cookieNamed(answer, await sessionName())).toBeUndefined();
    expect.soft(await count('"user" WHERE email = ?', email)).toBe(0);
  });

  it('an unknown Google identity with the terms while sign-ups are closed is sent back with sign_ups_closed, and no member or session is made', async () => {
    const email = 'web-closed@example.test';
    const closed = { ...env, SIGNUPS_OPEN: 'false' };
    const vendor = provider.tokenEndpoint();
    const deps: WebSignInDeps = {
      ...depsFor(vendor),
      decide: (which, given) => decideProviderSignIn(closed, auth, which, given, NOT_BUSY),
    };
    const started = await start('google', vendor, LEGAL_VERSION);
    vendor.grant('code-closed', started.nonce, { email, sub: 'g-web-closed' });

    const answer = await handleWebSignIn(callback('google', 'code-closed', started), closed, deps);

    expect.soft(answer.status).toBe(303);
    const location = new URL(answer.headers.get('location') ?? '', ORIGIN);
    expect.soft(location.pathname).toBe('/sign-in/');
    expect.soft(location.searchParams.get('error')).toBe('sign_ups_closed');
    expect.soft(cookieNamed(answer, await sessionName())).toBeUndefined();
    expect.soft(await count('"user" WHERE email = ?', email)).toBe(0);
  });

  it('the same callback sent twice makes one session', async () => {
    const email = 'web-replay@example.test';
    const vendor = provider.tokenEndpoint();
    const started = await start('google', vendor, LEGAL_VERSION);
    vendor.grant('code-replay', started.nonce, { email, sub: 'g-web-replay' });

    const answers = [
      await handleWebSignIn(callback('google', 'code-replay', started), env, depsFor(vendor)),
      await handleWebSignIn(callback('google', 'code-replay', started), env, depsFor(vendor)),
    ];

    expect.soft(answers.map((one) => one.status)).toEqual([303, 303]);
    const user = await local.DB.prepare('SELECT id FROM "user" WHERE email = ?').bind(email).first<{ id: string }>();
    expect.soft(await count('session WHERE userId = ?', user?.id)).toBe(1);
    expect.soft(answers.map((one) => new URL(one.headers.get('location') ?? '', ORIGIN).pathname)).toEqual(['/account/', '/sign-in/']);
  });
});
