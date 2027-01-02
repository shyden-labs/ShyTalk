import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeProtectedHeader, exportPKCS8, exportSPKI, generateKeyPair, importSPKI, jwtVerify } from 'jose';
import {
  appleClientSecret,
  authorizeUrl,
  codeChallengeOf,
  exchangeCode,
  offeredProviders,
  openSignIn,
  sealSignIn,
  type SignInState,
  type WebProviderEnv,
} from '../../workers/web/src/app/oidc.ts';

/**
 * The OpenID Connect steps of the website's sign-in (shyden-labs/ShyTalk#712, plan Task 2 Step 1): the authorize
 * addresses, PKCE, Apple's client secret, the code exchange and the sealed sign-in cookie. Fetch is stood in.
 */

const REDIRECT = 'https://dev.site.example/api/web/sign-in/google/callback';
const NOW = Date.UTC(2026, 11, 30, 2, 0, 0);

async function appleKey(): Promise<{ pem: string; publicPem: string }> {
  const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true });
  return { pem: await exportPKCS8(privateKey), publicPem: await exportSPKI(publicKey) };
}

const googleEnv: WebProviderEnv = { WEB_GOOGLE_CLIENT_ID: 'web.apps.example', GOOGLE_WEB_CLIENT_SECRET: 'g-secret' };
const appleSettings = { WEB_APPLE_SERVICES_ID: 'app.shytalk.web', APPLE_TEAM_ID: 'TEAM123456', APPLE_WEB_KEY_ID: 'KEY1234567' };

/** A fetch answering `answer` once, keeping what it was asked. */
function fetchAnswering(answer: Response): { fetch: typeof fetch; asked: Request[] } {
  const asked: Request[] = [];
  return {
    asked,
    fetch: (input, init) => {
      asked.push(new Request(input, init));
      return Promise.resolve(answer);
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('offeredProviders', () => {
  it('offers each provider holding every value it needs, and leaves out one missing any of them', async () => {
    const { pem } = await appleKey();
    const full = { ...googleEnv, ...appleSettings, APPLE_WEB_KEY: pem };
    expect.soft(offeredProviders(full)).toEqual(['google', 'apple']);
    expect.soft(offeredProviders({})).toEqual([]);
    for (const name of ['WEB_GOOGLE_CLIENT_ID', 'GOOGLE_WEB_CLIENT_SECRET'] as const) {
      expect.soft(offeredProviders({ ...full, [name]: undefined }), name).toEqual(['apple']);
      expect.soft(offeredProviders({ ...full, [name]: '' }), `${name} empty`).toEqual(['apple']);
    }
    for (const name of ['WEB_APPLE_SERVICES_ID', 'APPLE_TEAM_ID', 'APPLE_WEB_KEY_ID', 'APPLE_WEB_KEY'] as const) {
      expect.soft(offeredProviders({ ...full, [name]: undefined }), name).toEqual(['google']);
      expect.soft(offeredProviders({ ...full, [name]: '' }), `${name} empty`).toEqual(['google']);
    }
  });
});

describe('codeChallengeOf', () => {
  it("gives RFC 7636 appendix B's challenge for its verifier", async () => {
    expect(await codeChallengeOf('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('authorizeUrl', () => {
  it("sends Google exactly its parameters, PKCE and the visitor's language", () => {
    const url = new URL(
      authorizeUrl('google', {
        clientId: 'web.apps.example',
        redirectUri: REDIRECT,
        state: 's1',
        nonce: 'n1',
        codeChallenge: 'c1',
        lang: 'th',
      }),
    );
    expect.soft(`${url.origin}${url.pathname}`).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect.soft(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'web.apps.example',
      redirect_uri: REDIRECT,
      response_type: 'code',
      scope: 'openid email profile',
      state: 's1',
      nonce: 'n1',
      code_challenge: 'c1',
      code_challenge_method: 'S256',
      hl: 'th',
    });
    expect.soft([...url.searchParams.keys()]).toHaveLength(9);
  });

  it('sends Apple exactly its parameters, its answer posted back as a form', () => {
    const url = new URL(
      authorizeUrl('apple', { clientId: 'app.shytalk.web', redirectUri: REDIRECT, state: 's2', nonce: 'n2', lang: 'en' }),
    );
    expect.soft(`${url.origin}${url.pathname}`).toBe('https://appleid.apple.com/auth/authorize');
    expect.soft(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'app.shytalk.web',
      redirect_uri: REDIRECT,
      response_type: 'code',
      response_mode: 'form_post',
      scope: 'email',
      state: 's2',
      nonce: 'n2',
    });
    expect.soft([...url.searchParams.keys()]).toHaveLength(7);
  });
  it('sends Google no PKCE parameters when it is given no code challenge', () => {
    const url = new URL(
      authorizeUrl('google', { clientId: 'web.apps.example', redirectUri: REDIRECT, state: 's1', nonce: 'n1', lang: 'en' }),
    );
    expect.soft(url.searchParams.has('code_challenge')).toBe(false);
    expect.soft(url.searchParams.has('code_challenge_method')).toBe(false);
  });
});

describe('appleClientSecret', () => {
  it('is an ES256 JWT naming the key, alive 5 minutes, for Apple, from the services id, verified by the public key', async () => {
    const { pem, publicPem } = await appleKey();
    const jwt = await appleClientSecret({
      teamId: 'TEAM123456',
      keyId: 'KEY1234567',
      servicesId: 'app.shytalk.web',
      pkcs8Pem: pem,
      now: NOW,
    });
    expect.soft(decodeProtectedHeader(jwt)).toEqual({ alg: 'ES256', kid: 'KEY1234567' });
    const { payload } = await jwtVerify(jwt, await importSPKI(publicPem, 'ES256'), { currentDate: new Date(NOW) });
    const iat = Math.floor(NOW / 1000);
    expect.soft(payload).toEqual({ iss: 'TEAM123456', iat, exp: iat + 300, aud: 'https://appleid.apple.com', sub: 'app.shytalk.web' });
  });

  it('is refused by any other key', async () => {
    const { pem } = await appleKey();
    const other = await appleKey();
    const jwt = await appleClientSecret({ teamId: 'T', keyId: 'K', servicesId: 'S', pkcs8Pem: pem, now: NOW });
    await expect(jwtVerify(jwt, await importSPKI(other.publicPem, 'ES256'), { currentDate: new Date(NOW) })).rejects.toThrow();
  });
});

describe('exchangeCode', () => {
  it('posts Google exactly its form, with the PKCE verifier and client secret, and answers the ID token', async () => {
    const vendor = fetchAnswering(Response.json({ id_token: 'google.id.token', access_token: 'a' }));
    const got = await exchangeCode('google', { code: 'c1', redirectUri: REDIRECT, verifier: 'v1' }, googleEnv, {
      fetch: vendor.fetch,
      now: () => NOW,
    });
    expect.soft(got).toEqual({ idToken: 'google.id.token' });
    expect.soft(vendor.asked).toHaveLength(1);
    const asked = vendor.asked[0];
    expect.soft(asked?.method).toBe('POST');
    expect.soft(asked?.url).toBe('https://oauth2.googleapis.com/token');
    expect.soft(asked?.headers.get('content-type')).toContain('application/x-www-form-urlencoded');
    expect.soft(Object.fromEntries(new URLSearchParams(await asked?.text()))).toEqual({
      grant_type: 'authorization_code',
      code: 'c1',
      redirect_uri: REDIRECT,
      client_id: 'web.apps.example',
      client_secret: 'g-secret',
      code_verifier: 'v1',
    });
  });

  it('posts Apple its form with a client secret JWT and no verifier, and answers the ID token', async () => {
    const { pem, publicPem } = await appleKey();
    const env = { ...appleSettings, APPLE_WEB_KEY: pem };
    const vendor = fetchAnswering(Response.json({ id_token: 'apple.id.token' }));
    const got = await exchangeCode('apple', { code: 'c2', redirectUri: REDIRECT }, env, { fetch: vendor.fetch, now: () => NOW });
    expect.soft(got).toEqual({ idToken: 'apple.id.token' });
    const asked = vendor.asked[0];
    expect.soft(asked?.url).toBe('https://appleid.apple.com/auth/token');
    const form = Object.fromEntries(new URLSearchParams(await asked?.text()));
    expect.soft(Object.keys(form).sort()).toEqual(['client_id', 'client_secret', 'code', 'grant_type', 'redirect_uri']);
    expect.soft(form).toMatchObject({ grant_type: 'authorization_code', code: 'c2', redirect_uri: REDIRECT, client_id: 'app.shytalk.web' });
    const { payload } = await jwtVerify(form['client_secret'] ?? '', await importSPKI(publicPem, 'ES256'), { currentDate: new Date(NOW) });
    expect.soft(payload.sub).toBe('app.shytalk.web');
  });

  it.each([
    ['a refusal', () => Response.json({ error: 'invalid_grant' }, { status: 400 })],
    ['a server error', () => new Response('oops', { status: 500 })],
    ['JSON without an id_token', () => Response.json({ access_token: 'a' })],
    ['an id_token that is not a string', () => Response.json({ id_token: 7 })],
    ['a body that is not JSON', () => new Response('<html>', { status: 200 })],
  ])('is failed on %s', async (_name, answer) => {
    const vendor = fetchAnswering(answer());
    expect(
      await exchangeCode('google', { code: 'c', redirectUri: REDIRECT, verifier: 'v' }, googleEnv, { fetch: vendor.fetch, now: () => NOW }),
    ).toBe('failed');
  });

  it('posts Google no code_verifier when it is given none', async () => {
    const vendor = fetchAnswering(Response.json({ id_token: 'google.id.token' }));
    const got = await exchangeCode('google', { code: 'c1', redirectUri: REDIRECT }, googleEnv, { fetch: vendor.fetch, now: () => NOW });
    expect.soft(got).toEqual({ idToken: 'google.id.token' });
    expect.soft(new URLSearchParams(await vendor.asked[0]?.text()).has('code_verifier')).toBe(false);
  });

  it.each([
    ['Google without its client secret', 'google', { WEB_GOOGLE_CLIENT_ID: 'web.apps.example' }],
    ['Google without its client id', 'google', { GOOGLE_WEB_CLIENT_SECRET: 'g-secret' }],
    ['Apple without its key', 'apple', appleSettings],
  ] as const)('is failed for %s, and asks the vendor nothing', async (_name, provider, env: WebProviderEnv) => {
    const vendor = fetchAnswering(Response.json({ id_token: 'an.id.token' }));
    expect
      .soft(await exchangeCode(provider, { code: 'c', redirectUri: REDIRECT }, env, { fetch: vendor.fetch, now: () => NOW }))
      .toBe('failed');
    expect.soft(vendor.asked).toHaveLength(0);
  });

  it.each([
    ['null', 'null'],
    ['a string', '"google.id.token"'],
  ])('is failed when the vendor answers JSON %s', async (_name, json) => {
    const vendor = fetchAnswering(new Response(json, { status: 200, headers: { 'content-type': 'application/json' } }));
    expect(
      await exchangeCode('google', { code: 'c', redirectUri: REDIRECT, verifier: 'v' }, googleEnv, { fetch: vendor.fetch, now: () => NOW }),
    ).toBe('failed');
  });

  it('is failed when fetch itself throws', async () => {
    const throwing: typeof fetch = () => Promise.reject(new TypeError('network down'));
    expect(
      await exchangeCode('google', { code: 'c', redirectUri: REDIRECT, verifier: 'v' }, googleEnv, { fetch: throwing, now: () => NOW }),
    ).toBe('failed');
  });

  it('is failed when the vendor outlasts 10 seconds, its request aborted and its timer cleared', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const hanging: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        signal = init?.signal ?? undefined;
        signal?.addEventListener('abort', () => {
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    const pending = exchangeCode('google', { code: 'c', redirectUri: REDIRECT, verifier: 'v' }, googleEnv, {
      fetch: hanging,
      now: () => NOW,
    });
    await vi.advanceTimersByTimeAsync(9_999);
    expect.soft(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect.soft(await pending).toBe('failed');
    expect.soft(signal?.aborted).toBe(true);
    expect.soft(vi.getTimerCount()).toBe(0);
  });

  it('clears its timer when the vendor answers in time', async () => {
    vi.useFakeTimers();
    const vendor = fetchAnswering(Response.json({ id_token: 't' }));
    expect
      .soft(
        await exchangeCode('google', { code: 'c', redirectUri: REDIRECT, verifier: 'v' }, googleEnv, {
          fetch: vendor.fetch,
          now: () => NOW,
        }),
      )
      .toEqual({
        idToken: 't',
      });
    expect.soft(vi.getTimerCount()).toBe(0);
  });
});

describe('sealSignIn and openSignIn', () => {
  const SECRET = 'a-better-auth-secret-long-enough-for-tests';
  const state: SignInState = {
    provider: 'google',
    state: 's',
    nonce: 'n',
    verifier: 'v',
    lang: 'vi',
    terms: '2026-12-29',
    expires: NOW + 600_000,
  };

  it('opens what it sealed, before it expires', async () => {
    expect(await openSignIn(await sealSignIn(state, SECRET), SECRET, NOW)).toEqual(state);
  });

  it('opens Apple state with no verifier and no terms', async () => {
    const apple: SignInState = { provider: 'apple', state: 's', nonce: 'n', lang: 'en', terms: null, expires: NOW + 1 };
    expect(await openSignIn(await sealSignIn(apple, SECRET), SECRET, NOW)).toEqual(apple);
  });

  it("is not Better Auth's own HMAC of the value: the key is derived for this cookie", async () => {
    const sealed = await sealSignIn(state, SECRET);
    const [body = '', seal = ''] = sealed.split('.');
    const plain = await crypto.subtle.importKey('raw', new TextEncoder().encode(SECRET), { name: 'HMAC', hash: 'SHA-512' }, false, [
      'sign',
    ]);
    const plainSeal = new Uint8Array(await crypto.subtle.sign('HMAC', plain, new TextEncoder().encode(body)));
    expect.soft(Buffer.from(plainSeal).toString('base64url')).not.toBe(seal);
    expect.soft(Buffer.from(seal, 'base64url')).toHaveLength(64);
  });

  it.each([
    ['missing', () => Promise.resolve(null)],
    ['empty', () => Promise.resolve('')],
    ['not sealed', () => Promise.resolve('just-some-text')],
    [
      'changed by one byte',
      async () => {
        const sealed = await sealSignIn(state, SECRET);
        const at = Math.floor(sealed.indexOf('.') / 2);
        return `${sealed.slice(0, at)}${sealed[at] === 'A' ? 'B' : 'A'}${sealed.slice(at + 1)}`;
      },
    ],
    [
      'its seal changed',
      async () => {
        // The seal's first character, never its last, whose low bits are base64url padding.
        const sealed = await sealSignIn(state, SECRET);
        const at = sealed.indexOf('.') + 1;
        return `${sealed.slice(0, at)}${sealed[at] === 'A' ? 'B' : 'A'}${sealed.slice(at + 1)}`;
      },
    ],
    ['sealed with another secret', async () => sealSignIn(state, 'another-secret-just-as-long-as-the-first')],
    ['expired', async () => sealSignIn({ ...state, expires: NOW }, SECRET)],
    ['its seal not base64url', () => Promise.resolve('e30.!!!')],
    ['sealed but not a state', async () => sealSignIn(null as unknown as SignInState, SECRET)],
  ])('is null when %s', async (_name, cookie) => {
    expect(await openSignIn(await cookie(), SECRET, NOW)).toBeNull();
  });
});
