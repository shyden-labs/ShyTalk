import { beforeAll, describe, expect, it, vi } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { authorizeUrl, base64url, openSignIn, s256Challenge, SIGN_IN_COOKIE, type SignInState } from '../../workers/web/src/app/oidc.ts';
import type { ProviderOutcome } from '../../workers/web/src/app/sign-in.ts';
import { sha256Hex } from '../../workers/web/src/auth/id-token.ts';
import { handleWebSignIn, isWebSignIn, type WebSignInDeps, type WebSignInEnv } from '../../workers/web/src/app/web-sign-in.ts';

/**
 * The website's Google and Apple redirect sign-in, its routes (shyden-labs/ShyTalk#712 Task 2): the start sends the
 * visitor to the provider with a signed cookie, the return checks that cookie, exchanges the code and answers the one
 * sign-in decision as a redirect. Fetch, the clock, the random source, the rate limit and the decision are passed in.
 * Every request uses `dev.site.example`, never a door host.
 */

const SITE = 'https://dev.site.example';
const NOW = 1_767_000_000_000;
const SECRET = 'a-better-auth-secret-of-enough-length-for-tests';

let ENV: WebSignInEnv;

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const body = btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n');
  ENV = {
    WEB_GOOGLE_CLIENT_ID: 'google-web-client',
    GOOGLE_WEB_CLIENT_SECRET: 'google-secret',
    WEB_APPLE_SERVICES_ID: 'app.shytalk.web.dev',
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_WEB_KEY_ID: 'KEY1234567',
    APPLE_WEB_KEY: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`,
    BETTER_AUTH_SECRET: SECRET,
  };
});

/** Each call's bytes are filled with its call number, so the state, nonce and verifier differ and can be named. */
const counting = (): ((n: number) => Uint8Array) => {
  let call = 0;
  return (n) => new Uint8Array(n).fill((call += 1));
};
const nth = (call: number): string => base64url(new Uint8Array(32).fill(call));

const SIGNED_IN: ProviderOutcome = { kind: 'signedIn', token: 'session-token', userId: 'u1' };

function makeDeps(outcome: ProviderOutcome = SIGNED_IN, over: Partial<WebSignInDeps> = {}) {
  const fetch = vi.fn<(url: string | URL | Request, init?: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(Response.json({ id_token: 'the-id-token' })),
  );
  const decide = vi.fn<WebSignInDeps['decide']>(() => Promise.resolve(outcome));
  const allowed = vi.fn(() => Promise.resolve(true));
  const sessionCookie = vi.fn((token: string) => Promise.resolve(`better-auth.session_token=${token}.sig; Path=/`));
  const deps: WebSignInDeps = { fetch, now: () => NOW, random: counting(), allowed, decide, sessionCookie, ...over };
  return { deps, fetch, decide, allowed, sessionCookie };
}

const cookieOf = (answer: Response, name: string): string | undefined =>
  answer.headers
    .getSetCookie()
    .find((line) => line.startsWith(`${name}=`))
    ?.split(';')[0]
    ?.slice(name.length + 1);

const cookieLine = (answer: Response, name: string): string =>
  answer.headers.getSetCookie().find((line) => line.startsWith(`${name}=`)) ?? '';

const attributes = (line: string): string[] =>
  line
    .split(';')
    .slice(1)
    .map((part) => part.trim())
    .sort();

const start = (provider: string, query = '', init: RequestInit = {}): Request =>
  new Request(`${SITE}/api/web/sign-in/${provider}${query}`, init);

async function started(provider: 'google' | 'apple', query = '?lang=th'): Promise<{ sealed: string; state: SignInState }> {
  const answer = await handleWebSignIn(start(provider, query), ENV, makeDeps().deps);
  const sealed = cookieOf(answer, SIGN_IN_COOKIE) ?? '';
  const state = await openSignIn(sealed, SECRET, NOW);
  if (state === null) throw new Error('the start set no sign-in cookie');
  return { sealed, state };
}

function callback(
  provider: string,
  fields: Record<string, string>,
  sealed: string | null,
  method = provider === 'apple' ? 'POST' : 'GET',
): Request {
  const headers = new Headers();
  if (sealed !== null) headers.set('cookie', `${SIGN_IN_COOKIE}=${sealed}`);
  const url = `${SITE}/api/web/sign-in/${provider}/callback`;
  if (method === 'POST') {
    headers.set('content-type', 'application/x-www-form-urlencoded');
    return new Request(url, { method, headers, body: new URLSearchParams(fields).toString() });
  }
  return new Request(`${url}?${new URLSearchParams(fields).toString()}`, { method, headers });
}

describe('isWebSignIn', () => {
  it.each([
    ['/api/web/sign-in/google', true],
    ['/api/web/sign-in/apple/callback', true],
    ['/api/web/sign-in/github', true],
    ['/api/web/sign-in', false],
    ['/api/app/sign-in/google', false],
    ['/en/sign-in/', false],
  ])('%s is %s', (pathname, expected) => {
    expect(isWebSignIn(pathname)).toBe(expected);
  });
});

describe('the start', () => {
  it('sends Google visitors to Google with a signed, Lax cookie and no caching', async () => {
    const answer = await handleWebSignIn(start('google', '?lang=th'), ENV, makeDeps().deps);

    expect(answer.status).toBe(303);
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.headers.get('location')).toBe(
      authorizeUrl('google', {
        clientId: 'google-web-client',
        redirectUri: `${SITE}/api/web/sign-in/google/callback`,
        state: nth(1),
        nonce: nth(2),
        codeChallenge: await s256Challenge(nth(3)),
        lang: 'th',
      }),
    );
    expect(attributes(cookieLine(answer, SIGN_IN_COOKIE))).toEqual(['HttpOnly', 'Max-Age=600', 'Path=/', 'SameSite=Lax', 'Secure'].sort());
    expect(await openSignIn(cookieOf(answer, SIGN_IN_COOKIE) ?? null, SECRET, NOW)).toEqual({
      provider: 'google',
      state: nth(1),
      nonce: nth(2),
      verifier: nth(3),
      lang: 'th',
      terms: null,
      expires: NOW + 600_000,
    });
  });

  it("sends Apple visitors to Apple with the nonce's hash, keeping the raw nonce in a cross-site cookie", async () => {
    const answer = await handleWebSignIn(start('apple', `?lang=vi&terms=${LEGAL_VERSION}`), ENV, makeDeps().deps);

    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe(
      authorizeUrl('apple', {
        clientId: 'app.shytalk.web.dev',
        redirectUri: `${SITE}/api/web/sign-in/apple/callback`,
        state: nth(1),
        nonce: await sha256Hex(nth(2)),
        lang: 'vi',
      }),
    );
    expect(attributes(cookieLine(answer, SIGN_IN_COOKIE))).toEqual(['HttpOnly', 'Max-Age=600', 'Path=/', 'SameSite=None', 'Secure'].sort());
    expect(await openSignIn(cookieOf(answer, SIGN_IN_COOKIE) ?? null, SECRET, NOW)).toEqual({
      provider: 'apple',
      state: nth(1),
      nonce: nth(2),
      lang: 'vi',
      terms: LEGAL_VERSION,
      expires: NOW + 600_000,
    });
  });

  it('keeps an unknown language as English', async () => {
    const { state } = await started('google', '?lang=xx');
    expect(state.lang).toBe('en');
  });

  it('sends a start naming other terms back to the sign-in page, with no cookie', async () => {
    const answer = await handleWebSignIn(start('google', '?lang=id&terms=2020-01-01'), ENV, makeDeps().deps);
    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/id/sign-in/?error=terms_changed');
    expect(cookieOf(answer, SIGN_IN_COOKIE)).toBeUndefined();
  });

  it('answers 404 for a provider that is not Google or Apple', async () => {
    const answer = await handleWebSignIn(start('github'), ENV, makeDeps().deps);
    expect(answer.status).toBe(404);
  });

  it.each([
    ['google', 'GOOGLE_WEB_CLIENT_SECRET'],
    ['apple', 'APPLE_WEB_KEY'],
  ] as const)('answers 404 for %s when the environment does not offer it (%s unset)', async (provider, unset) => {
    const env = { ...ENV, [unset]: undefined };
    expect((await handleWebSignIn(start(provider), env, makeDeps().deps)).status).toBe(404);
    expect((await handleWebSignIn(callback(provider, {}, null), env, makeDeps().deps)).status).toBe(404);
  });

  it('answers 405 to a start that is not a GET', async () => {
    const answer = await handleWebSignIn(start('google', '', { method: 'POST' }), ENV, makeDeps().deps);
    expect(answer.status).toBe(405);
    expect(answer.headers.get('allow')).toBe('GET');
  });
});

describe('the return', () => {
  it('signs a Google visitor in: exchanges the code, decides with the raw nonce, sets the session, opens the account', async () => {
    const { sealed, state } = await started('google');
    const { deps, fetch, decide, sessionCookie } = makeDeps();

    const answer = await handleWebSignIn(callback('google', { code: 'the-code', state: state.state }, sealed), ENV, deps);

    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/th/account/');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(fetch).toHaveBeenCalledTimes(1);
    const sent = new URLSearchParams(fetch.mock.calls[0]?.[1]?.body as string);
    expect(sent.get('code')).toBe('the-code');
    expect(sent.get('code_verifier')).toBe(state.verifier);
    expect(sent.get('redirect_uri')).toBe(`${SITE}/api/web/sign-in/google/callback`);
    expect(decide).toHaveBeenCalledWith('google', { idToken: 'the-id-token', nonce: state.nonce, terms: null, locale: 'th' });
    expect(sessionCookie).toHaveBeenCalledWith('session-token');
    expect(answer.headers.getSetCookie()).toContain('better-auth.session_token=session-token.sig; Path=/');
    expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
  });

  it('signs an Apple visitor in from its form post, passing the terms the start read', async () => {
    const { sealed, state } = await started('apple', `?lang=zh&terms=${LEGAL_VERSION}`);
    const { deps, fetch, decide } = makeDeps();

    const answer = await handleWebSignIn(callback('apple', { code: 'apple-code', state: state.state }, sealed), ENV, deps);

    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/zh/account/');
    const sent = new URLSearchParams(fetch.mock.calls[0]?.[1]?.body as string);
    expect(sent.get('code')).toBe('apple-code');
    expect(sent.has('code_verifier')).toBe(false);
    expect(decide).toHaveBeenCalledWith('apple', {
      idToken: 'the-id-token',
      nonce: state.nonce,
      terms: LEGAL_VERSION,
      locale: 'zh',
    });
    expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
  });

  it('sends a member with a second step to it, the challenge only in its own cookie', async () => {
    const { sealed, state } = await started('google');
    const { deps, sessionCookie } = makeDeps({ kind: 'secondStep', challenge: 'the-challenge', methods: ['totp', 'passkey'] });

    const answer = await handleWebSignIn(callback('google', { code: 'c', state: state.state }, sealed), ENV, deps);

    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/th/sign-in/#second-step&methods=totp,passkey');
    expect(answer.headers.get('location')).not.toContain('the-challenge');
    expect(cookieOf(answer, '__Secure-shytalk-second-step')).toBe('the-challenge');
    expect(attributes(cookieLine(answer, '__Secure-shytalk-second-step'))).toEqual(
      ['HttpOnly', 'Max-Age=600', 'Path=/api/app', 'SameSite=Strict', 'Secure'].sort(),
    );
    expect(sessionCookie).not.toHaveBeenCalled();
    expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
  });

  it.each(['no_account', 'sign_ups_closed', 'terms_changed', 'member_blocked', 'sign_in_refused', 'busy'] as const)(
    'sends a %s refusal back to the sign-in page naming it',
    async (error) => {
      const { sealed, state } = await started('google');
      const { deps } = makeDeps({ kind: 'refused', error });
      const answer = await handleWebSignIn(callback('google', { code: 'c', state: state.state }, sealed), ENV, deps);
      expect(answer.status).toBe(303);
      expect(answer.headers.get('location')).toBe(`/th/sign-in/?error=${error}`);
      expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
    },
  );

  it('slows a visitor down when the sign-in limit is reached, before any exchange', async () => {
    const { sealed, state } = await started('google');
    const { deps, fetch, decide } = makeDeps(SIGNED_IN, { allowed: vi.fn(() => Promise.resolve(false)) });
    const answer = await handleWebSignIn(callback('google', { code: 'c', state: state.state }, sealed), ENV, deps);
    expect(answer.headers.get('location')).toBe('/th/sign-in/?error=slow_down');
    expect(fetch).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
    expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
  });

  it.each([
    ['google', 'access_denied'],
    ['apple', 'user_cancelled_authorize'],
  ] as const)('returns a %s visitor who cancelled (%s) to the sign-in page with no error', async (provider, error) => {
    const { sealed, state } = await started(provider);
    const { deps, fetch } = makeDeps();
    const answer = await handleWebSignIn(callback(provider, { error, state: state.state }, sealed), ENV, deps);
    expect(answer.status).toBe(303);
    expect(answer.headers.get('location')).toBe('/th/sign-in/');
    expect(fetch).not.toHaveBeenCalled();
    expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
  });

  it("fails a return carrying any other of the provider's errors", async () => {
    const { sealed, state } = await started('google');
    const { deps, fetch } = makeDeps();
    const answer = await handleWebSignIn(callback('google', { error: 'server_error', state: state.state }, sealed), ENV, deps);
    expect(answer.headers.get('location')).toBe('/th/sign-in/?error=failed');
    expect(fetch).not.toHaveBeenCalled();
  });

  describe('fails, back to the sign-in page, and clears the cookie', () => {
    const failed = async (request: Request, deps = makeDeps().deps, location = '/th/sign-in/?error=failed') => {
      const answer = await handleWebSignIn(request, ENV, deps);
      expect(answer.status).toBe(303);
      expect(answer.headers.get('location')).toBe(location);
      expect(cookieLine(answer, SIGN_IN_COOKIE)).toContain('Max-Age=0');
      return answer;
    };

    it('with no cookie, in English', async () => {
      const { deps, fetch } = makeDeps();
      await failed(callback('google', { code: 'c', state: 'x' }, null), deps, '/sign-in/?error=failed');
      expect(fetch).not.toHaveBeenCalled();
    });

    it('with a cookie whose signature does not hold', async () => {
      const { sealed, state } = await started('google');
      const tampered = `${sealed.slice(0, -2)}${sealed.endsWith('AA') ? 'BB' : 'AA'}`;
      await failed(callback('google', { code: 'c', state: state.state }, tampered), makeDeps().deps, '/sign-in/?error=failed');
    });

    it('with a cookie past its ten minutes', async () => {
      const { sealed, state } = await started('google');
      const { deps } = makeDeps(SIGNED_IN, { now: () => NOW + 600_001 });
      await failed(callback('google', { code: 'c', state: state.state }, sealed), deps, '/sign-in/?error=failed');
    });

    it("with the other provider's cookie", async () => {
      const { sealed, state } = await started('apple');
      await failed(callback('google', { code: 'c', state: state.state }, sealed));
    });

    it('with a different state', async () => {
      const { sealed, state } = await started('google');
      const { deps, fetch } = makeDeps();
      await failed(callback('google', { code: 'c', state: `${state.state.slice(0, -1)}X` }, sealed), deps);
      await failed(callback('google', { code: 'c', state: `${state.state}X` }, sealed), deps);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('with no state', async () => {
      const { sealed } = await started('google');
      const { deps, fetch } = makeDeps();
      await failed(callback('google', { code: 'c' }, sealed), deps);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('with a cookie whose signature is not whole base64url', async () => {
      const { sealed, state } = await started('google');
      const [body = ''] = sealed.split('.');
      await failed(callback('google', { code: 'c', state: state.state }, `${body}.a`), makeDeps().deps, '/sign-in/?error=failed');
    });

    it('with no code', async () => {
      const { sealed, state } = await started('google');
      const { deps, fetch } = makeDeps();
      await failed(callback('google', { state: state.state }, sealed), deps);
      expect(fetch).not.toHaveBeenCalled();
    });

    it('when the exchange fails', async () => {
      const { sealed, state } = await started('google');
      const { deps, decide } = makeDeps(SIGNED_IN, {
        fetch: vi.fn(() => Promise.resolve(new Response('no', { status: 400 }))),
      });
      await failed(callback('google', { code: 'c', state: state.state }, sealed), deps);
      expect(decide).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['google', 'POST', 'GET'],
    ['apple', 'GET', 'POST'],
  ] as const)("answers 405 to %s's return by %s", async (provider, method, allow) => {
    const answer = await handleWebSignIn(callback(provider, {}, null, method), ENV, makeDeps().deps);
    expect(answer.status).toBe(405);
    expect(answer.headers.get('allow')).toBe(allow);
  });

  it('answers 404 for a path below a provider other than its return', async () => {
    const answer = await handleWebSignIn(new Request(`${SITE}/api/web/sign-in/google/other`), ENV, makeDeps().deps);
    expect(answer.status).toBe(404);
  });

  it('answers 404 for a path below the return', async () => {
    const answer = await handleWebSignIn(new Request(`${SITE}/api/web/sign-in/google/callback/extra`), ENV, makeDeps().deps);
    expect(answer.status).toBe(404);
  });
});
