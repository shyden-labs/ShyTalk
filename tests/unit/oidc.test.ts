import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  appleClientSecret,
  authorizeUrl,
  exchangeCode,
  offeredProviders,
  openSignIn,
  s256Challenge,
  sealSignIn,
  type SignInState,
  type WebProviderEnv,
} from '../../workers/web/src/app/oidc.ts';

/**
 * The website's Google and Apple redirect sign-in, its pure half (shyden-labs/ShyTalk#712 Task 2): the authorize links,
 * Apple's client secret, the code exchange and the signed cookie that carries the sign-in between start and return.
 * Every outside effect (fetch, the clock) is passed in.
 */

const ALL: WebProviderEnv = {
  WEB_GOOGLE_CLIENT_ID: 'google-web-client',
  GOOGLE_WEB_CLIENT_SECRET: 'google-secret',
  WEB_APPLE_SERVICES_ID: 'app.shytalk.web.dev',
  APPLE_TEAM_ID: 'TEAM123456',
  APPLE_WEB_KEY_ID: 'KEY1234567',
  APPLE_WEB_KEY: '',
};

const NOW = 1_767_000_000_000;

const b64urlDecode = (part: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(part.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
const jsonPart = (part: string): Record<string, unknown> =>
  JSON.parse(new TextDecoder().decode(b64urlDecode(part))) as Record<string, unknown>;

async function p256(): Promise<{ pem: string; publicKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
  const body = btoa(String.fromCharCode(...der)).replace(/(.{64})/g, '$1\n');
  return { pem: `-----BEGIN PRIVATE KEY-----\n${body}\n-----END PRIVATE KEY-----\n`, publicKey: pair.publicKey };
}

const omit = (key: keyof WebProviderEnv): WebProviderEnv => Object.fromEntries(Object.entries(ALL).filter(([k]) => k !== key));

const params = (url: string): Record<string, string> => Object.fromEntries(new URL(url).searchParams);

describe('offeredProviders', () => {
  it('offers a provider only when every id and secret it needs is set', async () => {
    const { pem } = await p256();
    expect(offeredProviders({ ...ALL, APPLE_WEB_KEY: pem })).toEqual(['google', 'apple']);
    expect(offeredProviders({ ...ALL, APPLE_WEB_KEY: pem, GOOGLE_WEB_CLIENT_SECRET: '' })).toEqual(['apple']);
    expect(offeredProviders(omit('WEB_GOOGLE_CLIENT_ID'))).toEqual([]);
    expect(offeredProviders({ ...ALL, APPLE_WEB_KEY: pem, APPLE_TEAM_ID: '' })).toEqual(['google']);
    expect(offeredProviders({ ...omit('APPLE_WEB_KEY_ID'), APPLE_WEB_KEY: pem })).toEqual(['google']);
    expect(offeredProviders({})).toEqual([]);
  });
});

describe('authorizeUrl', () => {
  const base = { clientId: 'cid', redirectUri: 'https://dev.site.example/api/web/sign-in/google/callback', state: 'st', nonce: 'nn' };

  it('asks Google for a code with PKCE, in the visitor’s language', () => {
    const url = authorizeUrl('google', { ...base, codeChallenge: 'cc', lang: 'th' });
    expect(url.startsWith('https://accounts.google.com/o/oauth2/v2/auth?')).toBe(true);
    expect(params(url)).toEqual({
      client_id: 'cid',
      redirect_uri: base.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state: 'st',
      nonce: 'nn',
      code_challenge: 'cc',
      code_challenge_method: 'S256',
      hl: 'th',
    });
  });

  it('asks Google for no PKCE when it has no challenge', () => {
    const query = params(authorizeUrl('google', { ...base, lang: 'th' }));
    expect(query).not.toHaveProperty('code_challenge');
    expect(query).not.toHaveProperty('code_challenge_method');
  });

  it('asks Apple for a code posted back, with the email scope and no PKCE', () => {
    const url = authorizeUrl('apple', { ...base, codeChallenge: 'ignored', lang: 'th' });
    expect(url.startsWith('https://appleid.apple.com/auth/authorize?')).toBe(true);
    expect(params(url)).toEqual({
      client_id: 'cid',
      redirect_uri: base.redirectUri,
      response_type: 'code',
      response_mode: 'form_post',
      scope: 'email',
      state: 'st',
      nonce: 'nn',
    });
  });
});

describe('s256Challenge', () => {
  it('is RFC 7636 appendix B’s challenge for its verifier', async () => {
    expect(await s256Challenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('appleClientSecret', () => {
  it('is an ES256 JWT for Apple, five minutes long, that the key’s public half verifies', async () => {
    const { pem, publicKey } = await p256();
    const jwt = await appleClientSecret({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      servicesId: 'app.shytalk.web.dev',
      pkcs8Pem: pem,
      now: NOW + 999,
    });
    const [header = '', claims = '', signature = ''] = jwt.split('.');
    expect(jsonPart(header)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    const iat = Math.floor((NOW + 999) / 1000);
    expect(jsonPart(claims)).toEqual({
      iss: 'TEAM123456',
      iat,
      exp: iat + 300,
      aud: 'https://appleid.apple.com',
      sub: 'app.shytalk.web.dev',
    });
    const ok = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      b64urlDecode(signature),
      new TextEncoder().encode(`${header}.${claims}`),
    );
    expect(ok).toBe(true);
  });
});

describe('exchangeCode', () => {
  afterEach(() => vi.useRealTimers());

  const answered = (status: number, body: unknown) => vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status })));

  it('sends Google the code, the client secret and the PKCE verifier, and returns its ID token', async () => {
    const fetch = answered(200, { id_token: 'google-id-token', access_token: 'x' });
    const got = await exchangeCode('google', { code: 'c0de', redirectUri: 'https://r.example/cb', verifier: 'v3r' }, ALL, {
      fetch,
      now: () => NOW,
    });
    expect(got).toEqual({ idToken: 'google-id-token' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://oauth2.googleapis.com/token');
    expect(init.method).toBe('POST');
    expect(new Headers(init.headers).get('content-type')).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(init.body as string))).toEqual({
      grant_type: 'authorization_code',
      code: 'c0de',
      redirect_uri: 'https://r.example/cb',
      client_id: 'google-web-client',
      client_secret: 'google-secret',
      code_verifier: 'v3r',
    });
  });

  it('sends Apple a fresh client-secret JWT and no verifier', async () => {
    const { pem } = await p256();
    const fetch = answered(200, { id_token: 'apple-id-token' });
    const got = await exchangeCode(
      'apple',
      { code: 'c0de', redirectUri: 'https://r.example/cb' },
      { ...ALL, APPLE_WEB_KEY: pem },
      { fetch, now: () => NOW },
    );
    expect(got).toEqual({ idToken: 'apple-id-token' });
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://appleid.apple.com/auth/token');
    const body = Object.fromEntries(new URLSearchParams(init.body as string));
    expect(Object.keys(body).sort()).toEqual(['client_id', 'client_secret', 'code', 'grant_type', 'redirect_uri']);
    expect(body.client_id).toBe('app.shytalk.web.dev');
    expect(jsonPart((body.client_secret ?? '').split('.')[1] ?? '').iat).toBe(NOW / 1000);
  });

  it.each([
    ['a refusal, even one carrying an ID token', answered(400, { error: 'invalid_grant', id_token: 'not-to-be-used' })],
    ['a 200 with no ID token', answered(200, { access_token: 'x' })],
    ['a 200 that is not JSON', vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 })))],
    ['a 200 whose JSON is not an object', answered(200, 'id_token')],
    ['a 200 whose JSON is null', answered(200, null)],
    ['a network failure', vi.fn(() => Promise.reject(new TypeError('fetch failed')))],
  ])('is failed on %s', async (_, fetch) => {
    expect(
      await exchangeCode('google', { code: 'c', redirectUri: 'https://r.example/cb', verifier: 'v' }, ALL, { fetch, now: () => NOW }),
    ).toBe('failed');
  });

  it.each([
    ['google', 'GOOGLE_WEB_CLIENT_SECRET'],
    ['google', 'WEB_GOOGLE_CLIENT_ID'],
    ['apple', 'APPLE_WEB_KEY'],
  ] as const)('is failed, asking %s nothing, when %s is not set', async (provider, missing) => {
    const fetch = answered(200, { id_token: 't' });
    expect(await exchangeCode(provider, { code: 'c', redirectUri: 'https://r.example/cb' }, omit(missing), { fetch, now: () => NOW })).toBe(
      'failed',
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends Google no code_verifier when it has none', async () => {
    const fetch = answered(200, { id_token: 't' });
    await exchangeCode('google', { code: 'c', redirectUri: 'https://r.example/cb' }, ALL, { fetch, now: () => NOW });
    const [, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(new URLSearchParams(init.body as string).has('code_verifier')).toBe(false);
  });

  it('is failed when the provider has not answered in 10 seconds, and leaves no timer behind', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetch = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          signal = init?.signal ?? undefined;
          signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    const pending = exchangeCode('google', { code: 'c', redirectUri: 'https://r.example/cb', verifier: 'v' }, ALL, {
      fetch,
      now: () => NOW,
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBe('failed');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears its timer when the provider answers in time', async () => {
    vi.useFakeTimers();
    await exchangeCode('google', { code: 'c', redirectUri: 'https://r.example/cb', verifier: 'v' }, ALL, {
      fetch: answered(200, { id_token: 't' }),
      now: () => NOW,
    });
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('sealSignIn and openSignIn', () => {
  const state: SignInState = { provider: 'apple', state: 's', nonce: 'n', lang: 'vi', terms: null, expires: NOW + 600_000 };
  const SECRET = 'better-auth-secret-of-enough-length';

  it('opens what it sealed, before it expires', async () => {
    const sealed = await sealSignIn(state, SECRET);
    expect(sealed).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(await openSignIn(sealed, SECRET, NOW)).toEqual(state);
    expect(await openSignIn(sealed, SECRET, NOW + 599_999)).toEqual(state);
  });

  it('refuses a missing, expired, re-signed or altered cookie', async () => {
    const sealed = await sealSignIn(state, SECRET);
    const [body = '', signature = ''] = sealed.split('.');
    const altered = btoa(JSON.stringify({ ...state, provider: 'google' })).replaceAll('=', '');
    expect(await openSignIn(null, SECRET, NOW)).toBeNull();
    expect(await openSignIn('', SECRET, NOW)).toBeNull();
    expect(await openSignIn(sealed, SECRET, NOW + 600_000)).toBeNull();
    expect(await openSignIn(sealed, 'another-secret-of-enough-length', NOW)).toBeNull();
    expect(await openSignIn(`${altered}.${signature}`, SECRET, NOW)).toBeNull();
    expect(await openSignIn(body, SECRET, NOW)).toBeNull();
    expect(await openSignIn(`${body}.!!`, SECRET, NOW)).toBeNull();
    expect(await openSignIn(`!!.${signature}`, SECRET, NOW)).toBeNull();
  });

  it('refuses, without throwing, a signature that is not whole base64url', async () => {
    const [body = ''] = (await sealSignIn(state, SECRET)).split('.');
    expect(await openSignIn(`${body}.a`, SECRET, NOW)).toBeNull();
  });

  it('is not signed with Better Auth’s own key: an HMAC of the body under the raw secret does not open it', async () => {
    const sealed = await sealSignIn(state, SECRET);
    const [body = ''] = sealed.split('.');
    const raw = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign']);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', raw, new TextEncoder().encode(body)));
    const forged = btoa(String.fromCharCode(...mac))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replaceAll('=', '');
    expect(await openSignIn(`${body}.${forged}`, SECRET, NOW)).toBeNull();
  });

  it('keys its HMAC by HKDF-SHA-256 of the secret under its own label, and no other', async () => {
    const sealed = await sealSignIn(state, SECRET);
    const [body = '', signature = ''] = sealed.split('.');
    const macUnder = async (label: string): Promise<string> => {
      const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), 'HKDF', false, ['deriveKey']);
      const key = await crypto.subtle.deriveKey(
        { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: new TextEncoder().encode(label) },
        base,
        { name: 'HMAC', hash: 'SHA-512', length: 512 },
        false,
        ['sign'],
      );
      const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
      return btoa(String.fromCharCode(...mac))
        .replaceAll('+', '-')
        .replaceAll('/', '_')
        .replaceAll('=', '');
    };
    expect(await macUnder('shytalk-web-sign-in')).toBe(signature);
    expect(await openSignIn(`${body}.${await macUnder('')}`, SECRET, NOW)).toBeNull();
  });
});
