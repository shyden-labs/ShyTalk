import { appHeaders } from '../support/app-headers.ts';
import { describe, it, expect, vi, beforeEach, inject } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { CONTENT_SECURITY_POLICY, handle, type WebEnv } from '../../workers/web/src/web.ts';
import { json } from '../../workers/web/src/http.ts';
import { isAppApi, readyForSignIn } from '../../workers/web/src/app/router.ts';
import { DOOR_SECRET_HEADER, type D1Like } from '../../packages/environment/index.ts';
import { decideProviderSignIn } from '../../workers/web/src/app/sign-in.ts';
import { GOOGLE_TOKEN_URL, issuer } from '../support/id-tokens.ts';

// The busy gate (shyden-labs/ShyTalk#428) reads Cloudflare's analytics, so here it is a stand-in each test sets.
const gate = vi.hoisted(() => ({ busy: false, envs: [] as unknown[] }));
vi.mock('../../workers/web/src/app/busy-gate.ts', () => ({
  signUpsBusy: (env: unknown) => {
    gate.envs.push(env);
    return Promise.resolve(gate.busy);
  },
}));
// The shared sign-in decision stays the real one unless a test answers it (the website's round trip below).
vi.mock('../../workers/web/src/app/sign-in.ts', async (original) => {
  const real = await original<typeof import('../../workers/web/src/app/sign-in.ts')>();
  return { ...real, decideProviderSignIn: vi.fn(real.decideProviderSignIn) };
});
beforeEach(() => {
  gate.busy = false;
  gate.envs = [];
});

/** The dev and test site password (shyden-labs/ShyTalk#262), given in its header as the app gives it beside a bearer token. */

/**
 * The app's API door (plan 4 Task 1, shyden-labs/ShyTalk#74): `/api/app/*`
 * in the site's Worker, behind the same door and marker check, with the
 * site's security headers; the rest of `/api/*` stays plan 3's.
 */

const SECRET = 'the-door-secret';

/** A DB marked with `environment` (the marker check passes). */
const marked = (environment: string): D1Like => ({
  prepare: () => ({ first: <T>() => Promise.resolve({ name: environment } as T) }),
});

function env(environment: WebEnv['ENVIRONMENT_NAME']): WebEnv {
  return {
    ENVIRONMENT_NAME: environment,
    DOOR_SECRET: SECRET,
    DB: marked(environment),
    ASSETS: { fetch: () => Promise.resolve(new Response('page')) },
  };
}

const get = (path: string): Request =>
  new Request(`https://site.example.test${path}`, { headers: { [DOOR_SECRET_HEADER]: SECRET, ...appHeaders('web') } });

describe('/api/app/*', () => {
  it.each(['dev', 'test', 'prod'] as const)('health answers 200 naming %s, never cached', async (environment) => {
    const response = await handle(get('/api/app/health'), env(environment));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, environment });
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['/api/app/unknown', '/api/app/', '/api/app', '/api/app/health/extra'])('%s answers 404 not_found', async (path) => {
    const response = await handle(get(path), env('dev'));
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: 'not_found' });
  });

  it.each(['/api/app/health', '/api/app/unknown'])('%s carries the site CSP and nosniff', async (path) => {
    const response = await handle(get(path), env('dev'));
    expect(response.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('answers only GET on health', async () => {
    const response = await handle(
      new Request('https://site.example.test/api/app/health', {
        method: 'POST',
        headers: { [DOOR_SECRET_HEADER]: SECRET },
      }),
      env('dev'),
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it('sits behind the door: no secret, 403', async () => {
    expect((await handle(new Request('https://site.example.test/api/app/health'), env('dev'))).status).toBe(403);
  });

  it('leaves /api/other to the site API, and /api/apps is not the app door', async () => {
    for (const path of ['/api/other', '/api/apps/health']) {
      const response = await handle(get(path), env('dev'));
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: 'not_found' });
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
  });
});

// Sign-in (plan 4 Task 3, shyden-labs/ShyTalk#76) is reached through the
// router only when the Worker has everything it needs; otherwise it fails
// closed. The flows themselves are tested in app-sign-in.test.ts.
describe('/api/app/sign-in and sign-out', () => {
  /** A full Worker env: a D1-shaped DB, Better Auth's settings and the rate limit. */
  const ready = (): WebEnv => ({
    ...env('dev'),
    DB: {
      prepare: () => ({ first: <T>() => Promise.resolve({ name: 'dev' } as T), bind: () => ({}) }),
      batch: () => Promise.resolve([]),
      exec: () => Promise.resolve({}),
    } as D1Like,
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: 'web.apps.googleusercontent.com',
    APPLE_AUDIENCES: 'com.shyden.shytalk',
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  });
  const postTo = (path: string, body: string): Request =>
    new Request(`https://site.example.test${path}`, {
      method: 'POST',
      body,
      headers: { [DOOR_SECRET_HEADER]: SECRET, ...appHeaders('web') },
    });

  // The website's own sign-in (shyden-labs/ShyTalk#712): a start and its callback, reached before the rest of /api/*.
  const webGoogle = (): WebEnv => ({ ...ready(), WEB_GOOGLE_CLIENT_ID: 'web-client', GOOGLE_WEB_CLIENT_SECRET: 'web-secret' });
  const webStart = (path: string): Request =>
    new Request(`https://site.example.test${path}`, { headers: { [DOOR_SECRET_HEADER]: SECRET, 'sec-fetch-site': 'same-origin' } });

  it('/api/web/sign-in/google starts a sign-in: 303 to Google with the sign-in cookie, under the site headers', async () => {
    const response = await handle(webStart(`/api/web/sign-in/google?lang=en&terms=${LEGAL_VERSION}`), webGoogle());
    expect.soft(response.status).toBe(303);
    expect.soft(new URL(response.headers.get('location') ?? 'about:blank').origin).toBe('https://accounts.google.com');
    expect.soft(response.headers.getSetCookie().some((line) => line.startsWith('__Host-shytalk-sign-in='))).toBe(true);
    expect.soft(response.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
  });

  it('/api/web/sign-in/google and its callback make a whole round trip: the code is exchanged at Google, the decision gets the ID token and nonce, and its session is set', async () => {
    const start = await handle(webStart('/api/web/sign-in/google?lang=en'), webGoogle());
    const authorize = new URL(start.headers.get('location') ?? 'about:blank').searchParams;
    const carried = start.headers
      .getSetCookie()
      .map((line) => line.split(';')[0])
      .join('; ');
    const endpoint = (await issuer(inject('idTokenKeys'))).tokenEndpoint();
    endpoint.grant('the-code', authorize.get('nonce') ?? '');
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(endpoint.fetch);
    vi.mocked(decideProviderSignIn).mockResolvedValueOnce({ kind: 'signedIn', token: 'session-token', userId: 'u1' });
    try {
      const callback = new Request(
        `https://site.example.test/api/web/sign-in/google/callback?code=the-code&state=${authorize.get('state') ?? ''}`,
        { headers: { [DOOR_SECRET_HEADER]: SECRET, cookie: carried } },
      );
      const response = await handle(callback, webGoogle());
      expect.soft(response.status).toBe(303);
      expect.soft(response.headers.get('location')).toBe('/account/');
      expect.soft(response.headers.getSetCookie().some((line) => /session_token=session-token\./.test(line))).toBe(true);
      expect
        .soft(endpoint.asked.map(({ url, form }) => [url, form.get('code'), form.get('client_id')]))
        .toEqual([[GOOGLE_TOKEN_URL, 'the-code', 'web-client']]);
      expect
        .soft(vi.mocked(decideProviderSignIn))
        .toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          'google',
          expect.objectContaining({ nonce: authorize.get('nonce'), terms: null, locale: 'en' }),
          expect.any(Function),
        );
    } finally {
      fetched.mockRestore();
    }
  });

  it('/api/web/sign-in/google/callback reaches the callback (no sign-in cookie answers 303 failed)', async () => {
    const response = await handle(webStart('/api/web/sign-in/google/callback?code=c&state=s'), webGoogle());
    expect.soft(response.status).toBe(303);
    expect.soft(response.headers.get('location')).toBe('/sign-in/?error=failed');
  });

  it('/api/web/sign-in/google/callback counts against the sign-in limit (a spent limit answers 303 slow_down)', async () => {
    const spent: WebEnv = { ...webGoogle(), SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: false }) } };
    const response = await handle(webStart('/api/web/sign-in/google/callback?code=c&state=s'), spent);
    expect.soft(response.status).toBe(303);
    expect.soft(response.headers.get('location')).toBe('/sign-in/?error=slow_down');
  });

  it.each([
    [
      'the sign-in settings are missing',
      (): WebEnv => ({ ...env('dev'), WEB_GOOGLE_CLIENT_ID: 'web-client', GOOGLE_WEB_CLIENT_SECRET: 'web-secret' }),
    ],
    ['the website provider settings are missing', ready],
  ])('/api/web/sign-in/google is 404 when %s', async (_name, made) => {
    const response = await handle(webStart('/api/web/sign-in/google?lang=en'), made());
    expect.soft(response.status).toBe(404);
    expect.soft(response.headers.getSetCookie()).toEqual([]);
  });

  it.each(['/api/app/sign-in/google', '/api/app/sign-in/apple'])(
    '%s reaches the sign-in handler (a bad body answers 400)',
    async (path) => {
      const response = await handle(postTo(path, '{'), ready());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'bad_request' });
      expect(response.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
    },
  );

  it.each(['/api/app/email/start', '/api/app/email/verify'])(
    '%s reaches the email-code handler (a body not sent as JSON answers 400)',
    async (path) => {
      const response = await handle(postTo(path, '{}'), ready());
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'bad_request' });
    },
  );

  // The sign-up switch reaches the handlers through the router (shyden-labs/ShyTalk#314): a narrowed settings
  // object that dropped SIGNUPS_OPEN would close sign-ups everywhere.
  const signUpStart = (): Request =>
    new Request('https://site.example.test/api/app/email/start', {
      method: 'POST',
      body: JSON.stringify({ email: 'new@example.test', purpose: 'sign-up', locale: 'en', terms: LEGAL_VERSION }),
      headers: { [DOOR_SECRET_HEADER]: SECRET, ...appHeaders('web'), 'content-type': 'application/json' },
    });
  /** As `ready`, with a database whose send-limit insert changes nothing, so a start that passes the switch answers 429. */
  const limited = (SIGNUPS_OPEN: string): WebEnv => ({
    ...ready(),
    SIGNUPS_OPEN,
    DB: {
      prepare: () => ({ first: <T>() => Promise.resolve({ name: 'dev' } as T), bind: () => ({}) }),
      batch: () =>
        Promise.resolve([
          { meta: { changes: 0 } },
          { meta: { changes: 0 } },
          { meta: { changes: 0 } },
          { meta: { changes: 0 } },
          { results: [] },
        ]),
      exec: () => Promise.resolve({}),
    } as D1Like,
  });

  // The router hands each sign-up path the busy gate, with the Worker's own settings (shyden-labs/ShyTalk#428).
  it('a sign-up start is paused while ShyTalk is busy, the gate reading the Worker settings', async () => {
    gate.busy = true;
    const response = await handle(signUpStart(), { ...limited('true'), CF_ACCOUNT_ID: 'account', CF_ANALYTICS_TOKEN: 'token' });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'busy' });
    expect(gate.envs).toHaveLength(1);
    expect(gate.envs[0]).toMatchObject({ CF_ACCOUNT_ID: 'account', CF_ANALYTICS_TOKEN: 'token', SIGNUPS_OPEN: 'true' });
  });

  it('the sign-in settings carry the busy gate settings', () => {
    const settings = {
      CF_ACCOUNT_ID: 'a',
      CF_ANALYTICS_TOKEN: 't',
      BUSY_LIMITS_SCALE: '0.001',
      OPERATOR_ALERT_EMAIL: 'o@example.test',
      MAIL_FROM: 'm@example.test',
    };
    expect(readyForSignIn({ ...ready(), ...settings })).toMatchObject(settings);
  });

  it('a sign-up start is refused when SIGNUPS_OPEN is false', async () => {
    const response = await handle(signUpStart(), limited('false'));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'sign_ups_closed' });
  });

  // The setup routes (passkey, authenticator, finish) get only the sign-in settings, so the sign-up switch must be
  // among them, or every sign-up would be refused at its last step (shyden-labs/ShyTalk#314).
  it.each(['true', 'false'])('the sign-in settings carry SIGNUPS_OPEN %s to the setup routes', (value) => {
    expect(readyForSignIn({ ...ready(), SIGNUPS_OPEN: value })?.SIGNUPS_OPEN).toBe(value);
  });

  it('/api/app/recovery/cancel reaches the recovery handler (a body not sent as JSON answers 400)', async () => {
    const response = await handle(postTo('/api/app/recovery/cancel', '{}'), ready());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'bad_request' });
  });

  it('/api/app/recovery reaches the pending-recovery handler (POST answers 405)', async () => {
    const response = await handle(postTo('/api/app/recovery', '{}'), ready());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it.each(['/api/app/sign-in/totp', '/api/app/sign-in/recovery-code'])(
    '%s reaches the code sign-in handler (a body not sent as JSON answers 400)',
    async (path) => {
      const response = await handle(postTo(path, '{}'), { ...ready(), TOTP_KEY: 'a-test-totp-key' });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'bad_request' });
    },
  );

  it.each(['/api/app/sign-in/totp', '/api/app/totp/setup', '/api/app/totp/confirm'])(
    'without TOTP_KEY, %s answers 503 sign_in_unavailable',
    async (path) => {
      const response = await handle(postTo(path, '{}'), ready());
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'sign_in_unavailable' });
    },
  );

  it.each(['/api/app/totp/setup', '/api/app/totp/confirm'])(
    '%s reaches the authenticator setup handler (a body not sent as JSON answers 400)',
    async (path) => {
      const response = await handle(postTo(path, '{}'), { ...ready(), TOTP_KEY: 'a-test-totp-key' });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: 'bad_request' });
    },
  );

  it.each([
    '/api/app/passkey/register/options',
    '/api/app/passkey/register/verify',
    '/api/app/passkey/sign-in/options',
    '/api/app/passkey/sign-in/verify',
  ])('%s reaches the passkey handler (a body not sent as JSON answers 400)', async (path) => {
    const response = await handle(postTo(path, '{}'), ready());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: 'bad_request' });
  });

  // A passkey, an authenticator or a recovery code is only a second step (shyden-labs/ShyTalk#677 AC1): through the
  // router, each answers 401 to a request with no first step's challenge.
  it.each([
    '/api/app/sign-in/totp',
    '/api/app/sign-in/recovery-code',
    '/api/app/passkey/sign-in/options',
    '/api/app/passkey/sign-in/verify',
  ])('%s answers 401 sign_in_refused with no challenge', async (path) => {
    const request = new Request(`https://site.example.test${path}`, {
      method: 'POST',
      body: JSON.stringify({ email: 'm@example.test', code: '123456', response: {} }),
      headers: { [DOOR_SECRET_HEADER]: SECRET, ...appHeaders('web'), 'content-type': 'application/json' },
    });
    const response = await handle(request, { ...ready(), TOTP_KEY: 'a-test-totp-key' });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'sign_in_refused' });
  });

  // No phone number or text message signs in or recovers (shyden-labs/ShyTalk#677 AC4): no such route answers.
  it.each(['/api/app/sign-in/phone', '/api/app/sign-in/sms', '/api/app/phone/start', '/api/app/sms/start'])(
    '%s is no route',
    async (path) => {
      const response = await handle(postTo(path, '{}'), { ...ready(), TOTP_KEY: 'a-test-totp-key' });
      expect(response.status).toBe(404);
    },
  );

  it('/api/app/sign-up/finish reaches the sign-up finish handler (GET answers 405)', async () => {
    const response = await handle(
      new Request('https://site.example.test/api/app/sign-up/finish', { headers: { [DOOR_SECRET_HEADER]: SECRET, ...appHeaders('web') } }),
      ready(),
    );
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it.each([
    ['/api/app/sign-in-methods', 'GET'],
    ['/api/app/sign-in-methods/passkey/pk-1', 'DELETE'],
    ['/api/app/sessions', 'GET'],
    ['/api/app/sessions/s-1', 'DELETE'],
  ])('%s reaches the methods handler (POST answers 405, allowing %s)', async (path, allowed) => {
    const response = await handle(postTo(path, '{}'), ready());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe(allowed);
  });

  it('/api/app/recovery-codes reaches the methods handler (GET answers 405, allowing POST)', async () => {
    const response = await handle(get('/api/app/recovery-codes'), ready());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('/api/app/sign-out reaches the sign-out handler (GET answers 405)', async () => {
    const response = await handle(get('/api/app/sign-out'), ready());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it.each([
    ['SITE_ORIGIN', { SITE_ORIGIN: undefined }],
    ['BETTER_AUTH_SECRET', { BETTER_AUTH_SECRET: undefined }],
    ['GOOGLE_CLIENT_IDS', { GOOGLE_CLIENT_IDS: undefined }],
    ['APPLE_AUDIENCES', { APPLE_AUDIENCES: undefined }],
    ['SIGN_IN_LIMIT', { SIGN_IN_LIMIT: undefined }],
    // #400: the address's limit too.
    ['SIGN_IN_ADDRESS_LIMIT', { SIGN_IN_ADDRESS_LIMIT: undefined }],
    // #718: the connection's code mails too.
    ['CODE_MAIL_LIMIT', { CODE_MAIL_LIMIT: undefined }],
    [
      'a DB without batch',
      { DB: { prepare: () => ({ first: <T>() => Promise.resolve({ name: 'dev' } as T) }), exec: () => Promise.resolve({}) } as D1Like },
    ],
    [
      'a DB without exec',
      { DB: { prepare: () => ({ first: <T>() => Promise.resolve({ name: 'dev' } as T) }), batch: () => Promise.resolve([]) } as D1Like },
    ],
  ])('without %s, sign-in, sign-out and email codes answer 503 sign_in_unavailable', async (_name, missing) => {
    const partial = { ...ready(), ...missing } as WebEnv;
    for (const path of [
      '/api/app/sign-in/google',
      '/api/app/sign-in/apple',
      '/api/app/sign-out',
      '/api/app/email/start',
      '/api/app/email/verify',
      '/api/app/recovery',
      '/api/app/recovery/cancel',
      '/api/app/sign-in/recovery-code',
      '/api/app/passkey/register/options',
      '/api/app/passkey/sign-in/verify',
      '/api/app/sign-in-methods',
      '/api/app/sessions/s-1',
    ]) {
      const response = await handle(postTo(path, '{}'), partial);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: 'sign_in_unavailable' });
    }
  });

  it.each(['/api/app/sign-in', '/api/app/sign-in/github', '/api/app/sign-in/google/extra'])('%s is not a route: 404', async (path) => {
    const response = await handle(postTo(path, '{}'), ready());
    expect(response.status).toBe(404);
  });
});

// The UI document (plan 4 Task 6, shyden-labs/ShyTalk#79) is read from D1;
// tests/integration/app-ui runs the real table.
describe('/api/app/ui', () => {
  /** A D1 stand-in: marked dev, answering `row` to the UI query. */
  const withUi = (row: unknown): WebEnv => ({
    ...env('dev'),
    DB: {
      prepare: () => ({
        first: <T>() => Promise.resolve({ name: 'dev' } as T),
        bind: () => ({ all: () => Promise.resolve({ results: [row] }) }),
      }),
      batch: () => Promise.resolve([]),
      exec: () => Promise.resolve({}),
    } as unknown as D1Like,
  });

  it('answers the stored everyone version with its ETag, behind the site headers', async () => {
    const row = {
      version: 7,
      body: '{"schemaVersion":1}',
      audience: 'everyone',
      share: null,
      undoes: null,
      publishedAt: 1,
      publishedBy: 'ci:deploy-dev',
    };
    const response = await handle(get('/api/app/ui'), withUi(row));
    expect(response.status).toBe(200);
    expect(response.headers.get('etag')).toBe('"7"');
    expect(await response.text()).toBe('{"schemaVersion":1}');
    expect(response.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
  });

  it('answers 503 ui_unavailable when the DB is not a D1 database', async () => {
    const response = await handle(get('/api/app/ui'), env('dev'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'ui_unavailable' });
  });
});

// Later app routes depend on exactly which paths are the app's: `/api/app`
// and below, never a sibling such as `/api/apps`.
describe('isAppApi', () => {
  it.each(['/api/app', '/api/app/', '/api/app/health', '/api/app/a/b'])('%s is the app API', (path) => {
    expect(isAppApi(path)).toBe(true);
  });

  it.each(['/api/apps', '/api/apple', '/api/application/x', '/api/other', '/app/health', '/api'])('%s is not', (path) => {
    expect(isAppApi(path)).toBe(false);
  });
});

describe('json', () => {
  it('answers JSON, not cached, by default', async () => {
    const response = json(201, { a: 1 });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ a: 1 });
    expect(response.headers.get('content-type')).toBe('application/json');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('etag')).toBeNull();
  });

  it('with an ETag, sets it and leaves caching to the caller', () => {
    const response = json(200, {}, '"v7"');
    expect(response.headers.get('etag')).toBe('"v7"');
    expect(response.headers.get('cache-control')).toBeNull();
  });
});

// The staff API (plan 6.1 Task 4, shyden-labs/ShyTalk#77 AC3) is reached under /api/staff/, only where sign-in works.
describe('/api/staff/*', () => {
  const staffReady = (): WebEnv => ({
    ...env('dev'),
    DB: {
      prepare: () => ({ first: <T>() => Promise.resolve({ name: 'dev' } as T), bind: () => ({}) }),
      batch: () => Promise.resolve([]),
      exec: () => Promise.resolve({}),
    } as D1Like,
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: 'web.apps.googleusercontent.com',
    APPLE_AUDIENCES: 'com.shyden.shytalk',
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  });
  const post = (path: string): Request =>
    new Request(`https://site.example.test${path}`, { method: 'POST', headers: { [DOOR_SECRET_HEADER]: SECRET } });

  it('reaches the staff API, which answers a POST to /api/staff/me with 405', async () => {
    const response = await handle(post('/api/staff/me'), staffReady());
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('GET');
  });

  it('answers 503 where sign-in is not set up', async () => {
    const response = await handle(get('/api/staff/me'), env('dev'));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: 'sign_in_unavailable' });
  });
});
