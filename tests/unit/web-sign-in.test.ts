import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { exportPKCS8, generateKeyPair } from 'jose';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { SECOND_STEP_COOKIE } from '../../workers/web/src/app/second-step.ts';
import type { Credentials, Provider, ProviderOutcome } from '../../workers/web/src/app/sign-in.ts';
import { SIGN_IN_COOKIE, openSignIn, sealSignIn, type SignInState } from '../../workers/web/src/app/oidc.ts';
import { handleWebSignIn, isWebSignIn, type WebSignInDeps } from '../../workers/web/src/app/web-sign-in.ts';
import type { WebEnv } from '../../workers/web/src/web.ts';

/**
 * The website's Google and Apple sign-in routes (shyden-labs/ShyTalk#712, plan Task 2 Step 2): the start's redirect
 * and cookie, the callback's checks and each outcome's redirect. Fetch, the limit, the decision and the session cookie
 * are stood in; tests/integration/web-sign-in.test.ts runs the same routes on a real D1. Every request uses
 * `dev.site.example`, never a door host.
 */

const ORIGIN = 'https://dev.site.example';
const SECRET = 'a-better-auth-secret-long-enough-for-tests';
const NOW = Date.UTC(2026, 11, 30, 2, 0, 0);
const SESSION_LINE = '__Secure-better-auth.session_token=signed; Path=/; HttpOnly; Secure; SameSite=Lax';

let env: WebEnv;

beforeAll(async () => {
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  env = {
    ENVIRONMENT_NAME: 'dev',
    BETTER_AUTH_SECRET: SECRET,
    WEB_GOOGLE_CLIENT_ID: 'web.apps.example',
    GOOGLE_WEB_CLIENT_SECRET: 'g-secret',
    WEB_APPLE_SERVICES_ID: 'app.shytalk.web',
    APPLE_TEAM_ID: 'TEAM123456',
    APPLE_WEB_KEY_ID: 'KEY1234567',
    APPLE_WEB_KEY: await exportPKCS8(privateKey),
  } as unknown as WebEnv;
});

afterEach(() => {
  vi.useRealTimers();
});

const sha256Hex = async (value: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

interface Stand {
  deps: WebSignInDeps;
  fetch: ReturnType<typeof vi.fn<typeof fetch>>;
  decide: ReturnType<typeof vi.fn<WebSignInDeps['decide']>>;
}

/** Deps whose vendor answers `idToken` (or `answer`), whose decision is `outcome`, and whose limit is `allowed`. */
function stand(
  outcome: ProviderOutcome = { kind: 'signedIn', token: 'tok', userId: 'u1' },
  opts: { allowed?: boolean; answer?: () => Response | Promise<Response> } = {},
): Stand {
  let counter = 0;
  const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(opts.answer?.() ?? Response.json({ id_token: 'vendor.id.token' })));
  const decide = vi.fn<WebSignInDeps['decide']>(() => Promise.resolve(outcome));
  return {
    fetch,
    decide,
    deps: {
      fetch,
      now: () => NOW,
      random: (n) => {
        counter += 1;
        return new Uint8Array(n).fill(counter);
      },
      allowed: () => Promise.resolve(opts.allowed ?? true),
      decide,
      sessionCookie: (token) => Promise.resolve(SESSION_LINE.replace('signed', `signed-${token}`)),
    },
  };
}

const lines = (answer: Response): string[] => answer.headers.getSetCookie();
const lineNamed = (answer: Response, name: string): string | undefined => lines(answer).find((line) => line.startsWith(`${name}=`));
const attributes = (line: string | undefined): string[] =>
  (line ?? '')
    .split(';')
    .slice(1)
    .map((part) => part.trim());
const pairOf = (line: string | undefined): string => (line ?? '').split(';')[0] ?? '';
const location = (answer: Response): string => answer.headers.get('location') ?? '';

/** A start as the sign-in page's own link sends it: the browser marks a same-origin navigation `Sec-Fetch-Site: same-origin`. */
const startRequest = (
  which: string,
  query: Record<string, string> = { lang: 'en', terms: LEGAL_VERSION },
  init: RequestInit = { headers: { 'sec-fetch-site': 'same-origin' } },
): Request => new Request(`${ORIGIN}/api/web/sign-in/${which}?${new URLSearchParams(query).toString()}`, init);

interface Started {
  answer: Response;
  cookie: string;
  authorize: URL;
}

async function start(which: Provider, s: Stand, query?: Record<string, string>): Promise<Started> {
  const answer = await handleWebSignIn(startRequest(which, query), env, s.deps);
  return { answer, cookie: pairOf(lineNamed(answer, SIGN_IN_COOKIE)), authorize: new URL(location(answer)) };
}

/** The vendor's return: Google by GET, Apple by a form POST. */
function callback(which: Provider, params: Record<string, string>, cookie: string | null, method?: string): Request {
  const url = `${ORIGIN}/api/web/sign-in/${which}/callback`;
  const headers: Record<string, string> = cookie === null ? {} : { cookie };
  const query = new URLSearchParams(params).toString();
  if ((method ?? (which === 'google' ? 'GET' : 'POST')) === 'GET') return new Request(`${url}?${query}`, { headers });
  return new Request(url, { method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: query });
}

/** A start, then the vendor's return with the start's state and `code`. */
async function roundTrip(which: Provider, s: Stand, query?: Record<string, string>): Promise<{ started: Started; answer: Response }> {
  const started = await start(which, s, query);
  const state = started.authorize.searchParams.get('state') ?? '';
  const answer = await handleWebSignIn(callback(which, { code: 'the-code', state }, started.cookie), env, s.deps);
  return { started, answer };
}

/** A cookie sealed now for `state`, as a start would set it. */
const sealed = async (state: Partial<SignInState> = {}): Promise<string> =>
  `${SIGN_IN_COOKIE}=${await sealSignIn({ provider: 'google', state: 'st', nonce: 'raw', verifier: 'v', lang: 'en', terms: null, expires: NOW + 600_000, ...state }, SECRET)}`;

describe('isWebSignIn', () => {
  it.each([
    ['/api/web/sign-in/google', true],
    ['/api/web/sign-in/apple', true],
    ['/api/web/sign-in/google/callback', true],
    ['/api/web/sign-in/apple/callback', true],
    ['/api/web/sign-in/github', false],
    ['/api/web/sign-in/', false],
    ['/api/web/sign-in/google/', false],
    ['/api/web/sign-in/google/callback/x', false],
    ['/api/app/sign-in/google', false],
  ])('%s is %s', (pathname, expected) => {
    expect(isWebSignIn(pathname)).toBe(expected);
  });
});

describe('the start', () => {
  it.each([
    ['google', 'Lax'],
    ['apple', 'None'],
  ] as const)('for %s answers 303 to the vendor, no-store, and a host-only cookie for 10 minutes, SameSite=%s', async (which, sameSite) => {
    const { answer, cookie } = await start(which, stand());
    expect.soft(answer.status).toBe(303);
    expect.soft(answer.headers.get('cache-control')).toBe('no-store');
    const line = lineNamed(answer, SIGN_IN_COOKIE);
    expect.soft(attributes(line).sort()).toEqual(['HttpOnly', 'Max-Age=600', 'Path=/', `SameSite=${sameSite}`, 'Secure'].sort());
    expect.soft(cookie.length).toBeGreaterThan(SIGN_IN_COOKIE.length + 1);
  });

  it('sends Google the raw nonce, PKCE and the callback on the same host, and seals the state for the callback', async () => {
    const { authorize, cookie } = await start('google', stand(), { lang: 'th', terms: LEGAL_VERSION });
    expect.soft(`${authorize.origin}${authorize.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect.soft(authorize.searchParams.get('client_id')).toBe('web.apps.example');
    expect.soft(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/web/sign-in/google/callback`);
    expect.soft(authorize.searchParams.get('hl')).toBe('th');
    expect.soft(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    const opened = await openSignIn(cookie.slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW);
    expect.soft(opened).toMatchObject({ provider: 'google', lang: 'th', terms: LEGAL_VERSION, expires: NOW + 600_000 });
    expect.soft(authorize.searchParams.get('state')).toBe(opened?.state);
    expect.soft(authorize.searchParams.get('nonce')).toBe(opened?.nonce);
    expect.soft(opened?.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect.soft(opened?.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect.soft(new Set([opened?.state, opened?.nonce, opened?.verifier]).size).toBe(3);
  });

  it("sends Apple the raw nonce's SHA-256 and keeps the raw nonce in the cookie, with no verifier", async () => {
    const { authorize, cookie } = await start('apple', stand());
    expect.soft(`${authorize.origin}${authorize.pathname}`).toBe('https://appleid.apple.com/auth/authorize');
    expect.soft(authorize.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/web/sign-in/apple/callback`);
    expect.soft(authorize.searchParams.has('code_challenge')).toBe(false);
    const opened = await openSignIn(cookie.slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW);
    expect.soft(opened?.verifier).toBeUndefined();
    expect.soft(authorize.searchParams.get('nonce')).toBe(await sha256Hex(opened?.nonce ?? ''));
  });

  it('stores a language it does not know as en, and no terms as null', async () => {
    const { authorize, cookie } = await start('google', stand(), { lang: 'xx' });
    expect.soft(authorize.searchParams.get('hl')).toBe('en');
    expect.soft(await openSignIn(cookie.slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW)).toMatchObject({ lang: 'en', terms: null });
  });

  it.each([
    ['other terms', { lang: 'id', terms: '2020-01-01' }, '/id/sign-in/?error=terms_changed'],
    ['terms that are not well formed', { lang: 'id', terms: 'yesterday' }, '/id/sign-in/?error=failed'],
    ['empty terms', { lang: 'en', terms: '' }, '/sign-in/?error=failed'],
  ])('answers %s with a 303 back to the sign-in page, setting no cookie', async (_name, query, expected) => {
    const s = stand();
    const answer = await handleWebSignIn(startRequest('google', query), env, s.deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe(expected);
    expect.soft(lineNamed(answer, SIGN_IN_COOKIE)).toBeUndefined();
    expect.soft(answer.headers.get('cache-control')).toBe('no-store');
  });

  // OWASP CSRF Prevention Cheat Sheet: Fetch Metadata first, then Origin, then Referer. Terms count as accepted only
  // when the visitor came from ShyTalk's own sign-in page, never from a link on another site.
  it.each([
    ['another site', { 'sec-fetch-site': 'cross-site' }],
    ['a sibling subdomain', { 'sec-fetch-site': 'same-site' }],
    ['a typed address or bookmark', { 'sec-fetch-site': 'none' }],
    ['no Fetch Metadata and another Origin', { origin: 'https://evil.example.test' }],
    ['no Fetch Metadata and another Referer', { referer: 'https://evil.example.test/page' }],
    ['no Fetch Metadata, Origin or Referer', {}],
    ['no Fetch Metadata and a Referer that is not an address', { referer: 'not an address' }],
    ['a same-origin Origin overruled by cross-site Fetch Metadata', { 'sec-fetch-site': 'cross-site', origin: ORIGIN }],
  ])('refuses terms from %s with a 303 to the sign-in page, setting no cookie', async (_name, headers) => {
    const s = stand();
    const answer = await handleWebSignIn(startRequest('google', { lang: 'id', terms: LEGAL_VERSION }, { headers }), env, s.deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/id/sign-in/?error=failed');
    expect.soft(lineNamed(answer, SIGN_IN_COOKIE)).toBeUndefined();
    expect.soft(answer.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['Fetch Metadata', { 'sec-fetch-site': 'same-origin' }],
    ['the Origin, with no Fetch Metadata', { origin: ORIGIN }],
    ['the Referer, with no Fetch Metadata or Origin', { referer: `${ORIGIN}/id/sign-in/` }],
  ])('takes terms from ShyTalk itself, proven by %s', async (_name, headers) => {
    const answer = await handleWebSignIn(startRequest('google', { lang: 'id', terms: LEGAL_VERSION }, { headers }), env, stand().deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(new URL(location(answer)).origin).toBe('https://accounts.google.com');
    expect
      .soft(await openSignIn(pairOf(lineNamed(answer, SIGN_IN_COOKIE)).slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW))
      .toMatchObject({ terms: LEGAL_VERSION });
  });

  it('still starts a sign-in without terms from another site, since no terms are accepted by it', async () => {
    const answer = await handleWebSignIn(
      startRequest('google', { lang: 'en' }, { headers: { 'sec-fetch-site': 'cross-site' } }),
      env,
      stand().deps,
    );
    expect.soft(answer.status).toBe(303);
    expect
      .soft(await openSignIn(pairOf(lineNamed(answer, SIGN_IN_COOKIE)).slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW))
      .toMatchObject({ terms: null });
  });

  it('is 404 for a provider ShyTalk has no route for', async () => {
    expect((await handleWebSignIn(startRequest('github'), env, stand().deps)).status).toBe(404);
  });

  it.each([
    ['google', 'GOOGLE_WEB_CLIENT_SECRET'],
    ['apple', 'APPLE_WEB_KEY'],
  ] as const)('is 404 for %s, start and callback, when the environment does not offer it', async (which, missing) => {
    const without: WebEnv = { ...env, [missing]: undefined };
    const s = stand();
    expect.soft((await handleWebSignIn(startRequest(which), without, s.deps)).status).toBe(404);
    expect
      .soft((await handleWebSignIn(callback(which, { code: 'c', state: 'st' }, await sealed({ provider: which })), without, s.deps)).status)
      .toBe(404);
    expect.soft(s.fetch).not.toHaveBeenCalled();
  });

  it('is 404 when the environment holds no sign-in secret', async () => {
    const { BETTER_AUTH_SECRET: _secret, ...without } = env;
    expect((await handleWebSignIn(startRequest('google'), without, stand().deps)).status).toBe(404);
  });

  it('is 405 for a start that is not a GET', async () => {
    const answer = await handleWebSignIn(startRequest('google', undefined, { method: 'POST' }), env, stand().deps);
    expect.soft(answer.status).toBe(405);
    expect.soft(answer.headers.get('allow')).toBe('GET');
  });
});

describe('the callback', () => {
  it.each([
    ['google', 'GET'],
    ['apple', 'POST'],
  ] as const)('for %s takes only a %s, answering anything else 405', async (which, method) => {
    const other = method === 'GET' ? 'POST' : 'GET';
    const answer = await handleWebSignIn(
      callback(which, { code: 'c', state: 'st' }, await sealed({ provider: which }), other),
      env,
      stand().deps,
    );
    expect.soft(answer.status).toBe(405);
    expect.soft(answer.headers.get('allow')).toBe(method);
  });

  it.each(['google', 'apple'] as const)(
    'for %s exchanges the code once and hands the decision the raw nonce, terms and language',
    async (which) => {
      const s = stand();
      const { started, answer } = await roundTrip(which, s, { lang: 'vi', terms: LEGAL_VERSION });
      const opened = await openSignIn(started.cookie.slice(SIGN_IN_COOKIE.length + 1), SECRET, NOW);
      expect.soft(answer.status).toBe(303);
      expect.soft(s.fetch).toHaveBeenCalledOnce();
      const asked = new Request(...(s.fetch.mock.calls[0] as Parameters<typeof fetch>));
      const form = new URLSearchParams(await asked.text());
      expect.soft(form.get('code')).toBe('the-code');
      expect.soft(form.get('redirect_uri')).toBe(`${ORIGIN}/api/web/sign-in/${which}/callback`);
      expect.soft(form.get('code_verifier')).toBe(which === 'google' ? (opened?.verifier ?? null) : null);
      const given: Credentials = { idToken: 'vendor.id.token', nonce: opened?.nonce ?? '', terms: LEGAL_VERSION, locale: 'vi' };
      expect.soft(s.decide).toHaveBeenCalledExactlyOnceWith(which, given);
    },
  );

  it('signs in: sets the session cookie, clears its own and sends the member to their account in their language', async () => {
    const { answer } = await roundTrip('google', stand({ kind: 'signedIn', token: 'tok', userId: 'u1' }), {
      lang: 'zh',
      terms: LEGAL_VERSION,
    });
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/zh/account/');
    expect.soft(lines(answer)).toContain(SESSION_LINE.replace('signed', 'signed-tok'));
    expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
    expect.soft(pairOf(lineNamed(answer, SIGN_IN_COOKIE))).toBe(`${SIGN_IN_COOKIE}=`);
    expect.soft(answer.headers.get('cache-control')).toBe('no-store');
  });

  it('in English sends the member to /account/', async () => {
    const { answer } = await roundTrip('apple', stand());
    expect(location(answer)).toBe('/account/');
  });

  it('sends a member with a second step to it, the challenge only in its own cookie, never in the address', async () => {
    const challenge = 'the-challenge-value';
    const { answer } = await roundTrip('google', stand({ kind: 'secondStep', challenge, methods: ['passkey', 'totp'] }), { lang: 'id' });
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/id/sign-in/#second-step&methods=passkey,totp');
    expect.soft(location(answer)).not.toContain(challenge);
    const step = lineNamed(answer, SECOND_STEP_COOKIE);
    expect.soft(pairOf(step)).toBe(`${SECOND_STEP_COOKIE}=${challenge}`);
    expect.soft(attributes(step).sort()).toEqual(['HttpOnly', 'Max-Age=600', 'Path=/api/app', 'SameSite=Strict', 'Secure'].sort());
    expect.soft(lines(answer).some((line) => line.startsWith('__Secure-better-auth'))).toBe(false);
    expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
  });

  it.each(['no_account', 'sign_ups_closed', 'terms_changed', 'member_blocked', 'sign_in_refused', 'busy', 'failed'] as const)(
    'sends a refusal, %s, back to the sign-in page naming it',
    async (error) => {
      const { answer } = await roundTrip('google', stand({ kind: 'refused', error }), { lang: 'th' });
      expect.soft(answer.status).toBe(303);
      expect.soft(location(answer)).toBe(`/th/sign-in/?error=${error}`);
      expect.soft(lines(answer).some((line) => line.startsWith('__Secure-better-auth'))).toBe(false);
      expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
    },
  );

  it('is slow_down when the sign-in limit is spent, and asks the vendor nothing', async () => {
    const s = stand(undefined, { allowed: false });
    const { answer } = await roundTrip('google', s);
    expect.soft(location(answer)).toBe('/sign-in/?error=slow_down');
    expect.soft(s.fetch).not.toHaveBeenCalled();
    expect.soft(s.decide).not.toHaveBeenCalled();
    expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
  });

  /** Each way the callback cannot trust its return: failed, the vendor and the decision never asked. */
  const untrusted: [string, Provider, () => Promise<{ params: Record<string, string>; cookie: string | null }>][] = [
    ['no cookie', 'google', () => Promise.resolve({ params: { code: 'c', state: 'st' }, cookie: null })],
    [
      'a cookie with a bad seal',
      'google',
      async () => ({ params: { code: 'c', state: 'st' }, cookie: `${(await sealed()).slice(0, -3)}AAA` }),
    ],
    ['an expired cookie', 'google', async () => ({ params: { code: 'c', state: 'st' }, cookie: await sealed({ expires: NOW - 1 }) })],
    [
      "the other provider's cookie",
      'apple',
      async () => ({ params: { code: 'c', state: 'st' }, cookie: await sealed({ provider: 'google' }) }),
    ],
    ['a different state', 'google', async () => ({ params: { code: 'c', state: 'su' }, cookie: await sealed() })],
    ['a longer state', 'google', async () => ({ params: { code: 'c', state: 'st-and-more' }, cookie: await sealed() })],
    ['no state', 'google', async () => ({ params: { code: 'c' }, cookie: await sealed() })],
    ['no code', 'google', async () => ({ params: { state: 'st' }, cookie: await sealed() })],
    ['a sealed state that is empty', 'google', async () => ({ params: { code: 'c', state: 'st' }, cookie: await sealed({ state: '' }) })],
    [
      'a vendor error other than a cancel',
      'google',
      async () => ({ params: { error: 'server_error', state: 'st' }, cookie: await sealed() }),
    ],
  ];

  it.each(untrusted)('is failed on %s, asking the vendor nothing', async (_name, which, given) => {
    const s = stand();
    const { params, cookie } = await given();
    const answer = await handleWebSignIn(callback(which, params, cookie), env, s.deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/sign-in/?error=failed');
    expect.soft(s.fetch).not.toHaveBeenCalled();
    expect.soft(s.decide).not.toHaveBeenCalled();
    expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
  });

  it("is failed when Apple's posted form cannot be read, asking the vendor nothing", async () => {
    const s = stand();
    const broken = new ReadableStream({
      start(controller) {
        controller.error(new TypeError('the connection dropped'));
      },
    });
    const request = new Request(`${ORIGIN}/api/web/sign-in/apple/callback`, {
      method: 'POST',
      headers: { cookie: await sealed({ provider: 'apple', state: 'st' }), 'content-type': 'application/x-www-form-urlencoded' },
      body: broken,
      duplex: 'half',
    });
    const answer = await handleWebSignIn(request, env, s.deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/sign-in/?error=failed');
    expect.soft(s.fetch).not.toHaveBeenCalled();
    expect.soft(s.decide).not.toHaveBeenCalled();
  });

  it("answers in the cookie's language when only the state is wrong", async () => {
    const answer = await handleWebSignIn(callback('google', { code: 'c', state: 'su' }, await sealed({ lang: 'vi' })), env, stand().deps);
    expect(location(answer)).toBe('/vi/sign-in/?error=failed');
  });

  it.each([
    ['google', 'access_denied'],
    ['apple', 'user_cancelled_authorize'],
  ] as const)('sends a visitor who cancelled at %s back to the sign-in page with no error', async (which, error) => {
    const s = stand();
    const answer = await handleWebSignIn(
      callback(which, { error, state: 'st' }, await sealed({ provider: which, lang: 'th' })),
      env,
      s.deps,
    );
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/th/sign-in/');
    expect.soft(s.fetch).not.toHaveBeenCalled();
    expect.soft(attributes(lineNamed(answer, SIGN_IN_COOKIE))).toContain('Max-Age=0');
  });

  it.each([
    ['refuses the code', () => Response.json({ error: 'invalid_grant' }, { status: 400 })],
    ['answers 200 with no id_token', () => Response.json({ access_token: 'a' })],
  ])('is failed when the vendor %s, the decision never asked', async (_name, answer) => {
    const s = stand(undefined, { answer });
    const { answer: got } = await roundTrip('google', s);
    expect.soft(location(got)).toBe('/sign-in/?error=failed');
    expect.soft(s.decide).not.toHaveBeenCalled();
    expect.soft(lines(got).some((line) => line.startsWith('__Secure-better-auth'))).toBe(false);
    expect.soft(attributes(lineNamed(got, SIGN_IN_COOKIE))).toContain('Max-Age=0');
  });

  it('is failed when the vendor is still answering at 10 seconds, its timer cleared', async () => {
    const s = stand();
    const started = await start('google', s);
    vi.useFakeTimers();
    s.fetch.mockImplementation(
      (_input, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const pending = handleWebSignIn(
      callback('google', { code: 'c', state: started.authorize.searchParams.get('state') ?? '' }, started.cookie),
      env,
      s.deps,
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect.soft(location(await pending)).toBe('/sign-in/?error=failed');
    expect.soft(vi.getTimerCount()).toBe(0);
    expect.soft(s.decide).not.toHaveBeenCalled();
  });

  it('refuses a replayed return: the first answer clears the cookie, so the browser sends none the second time', async () => {
    const s = stand();
    const { started, answer } = await roundTrip('google', s);
    expect.soft(location(answer)).toBe('/account/');
    const state = started.authorize.searchParams.get('state') ?? '';
    const again = await handleWebSignIn(callback('google', { code: 'the-code', state }, null), env, s.deps);
    expect.soft(location(again)).toBe('/sign-in/?error=failed');
    expect.soft(s.decide).toHaveBeenCalledOnce();
  });

  it("fails the first tab's return once a second tab's start has replaced its cookie", async () => {
    const s = stand();
    const first = await start('google', s);
    const second = await start('google', s);
    const firstState = first.authorize.searchParams.get('state') ?? '';
    const answer = await handleWebSignIn(callback('google', { code: 'c', state: firstState }, second.cookie), env, s.deps);
    expect.soft(answer.status).toBe(303);
    expect.soft(location(answer)).toBe('/sign-in/?error=failed');
    expect.soft(s.fetch).not.toHaveBeenCalled();
  });
});
