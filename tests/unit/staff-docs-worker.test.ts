import { describe, it, expect, vi } from 'vitest';
import { CONTENT_SECURITY_POLICY, handle, type WebEnv } from '../../workers/web/src/web.ts';
import { DOOR_SECRET_HEADER, type D1Like } from '../../packages/environment/index.ts';
import type { AppSession } from '../../workers/web/src/app/session.ts';

/**
 * The private API docs through the whole Worker (shyden-labs/ShyTalk#100 AC3): the session the Worker reads decides
 * whether `/staff/api-docs/` is served, and every other page is served as before. The session reader is stood in,
 * since Better Auth reads tables no stand-in database can hold.
 */

const reader = vi.hoisted(() => ({ who: null as string | null }));

vi.mock('../../workers/web/src/app/wiring.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../workers/web/src/app/wiring.ts')>()),
  sessionReader: () => () =>
    Promise.resolve(
      reader.who === null
        ? null
        : ({ sessionId: 's-1', userId: reader.who, email: 'staff@example.test', createdAt: 1 } satisfies AppSession),
    ),
}));

const SECRET = 'the-door-secret';
const ADMIN = 'u-admin';

const database = {
  prepare: () => ({
    first: <T>() => Promise.resolve({ name: 'dev' } as T),
    bind: () => ({ first: () => Promise.resolve(null), all: () => Promise.resolve({ results: [] }), run: () => Promise.resolve({}) }),
  }),
  batch: () => Promise.resolve([]),
  exec: () => Promise.resolve({}),
} as unknown as D1Like;

/** The files the built site holds, by path. */
const assets: WebEnv['ASSETS'] = { fetch: (request) => Promise.resolve(new Response(`file ${new URL(request.url).pathname}`)) };

/** A DEV Worker; with `signIn`, every binding sign-in needs. */
const env = (signIn: boolean): WebEnv => ({
  ENVIRONMENT_NAME: 'dev',
  DOOR_SECRET: SECRET,
  ASSETS: assets,
  DB: database,
  STAFF_ADMINS: ADMIN,
  ...(signIn
    ? {
        SITE_ORIGIN: 'https://site.example.test',
        BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
        GOOGLE_CLIENT_IDS: 'web.apps.googleusercontent.com',
        APPLE_AUDIENCES: 'com.shyden.shytalk',
        SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
        SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
        CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
        TOTP_KEY: 'a-test-totp-key-that-is-long-enough',
      }
    : {}),
});

const get = (path: string): Request => new Request(`https://site.example.test${path}`, { headers: { [DOOR_SECRET_HEADER]: SECRET } });

describe('/staff/api-docs/ through the Worker', () => {
  it('serves staff the spec, never cached', async () => {
    reader.who = ADMIN;
    const answer = await handle(get('/staff/api-docs/openapi.json'), env(true));
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe('file /staff/api-docs/openapi.json');
    expect(answer.headers.get('cache-control')).toBe('no-store');
  });

  it.each([
    ['a member who is not staff', 'u-member', true],
    ['anyone where sign-in is not set up', ADMIN, false],
  ] as const)('answers %s with the 404 page', async (_who, who, signIn) => {
    reader.who = who;
    const answer = await handle(get('/staff/api-docs/'), env(signIn));
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe('file /404.html');
  });

  // Swagger UI draws two of its icons as `data:` SVG pictures, which the site's policy refuses elsewhere.
  it.each([
    ['staff', ADMIN],
    ['a visitor who is not staff', null],
  ] as const)('lets the docs pages show data: pictures and nothing more, for %s', async (_who, who) => {
    reader.who = who;
    const answer = await handle(get('/staff/api-docs/'), env(true));
    expect(answer.headers.get('content-security-policy')).toBe(`${CONTENT_SECURITY_POLICY}; img-src 'self' data:`);
  });

  it('keeps the site policy on every other page', async () => {
    reader.who = ADMIN;
    const answer = await handle(get('/staff/floor'), env(true));
    expect(answer.headers.get('content-security-policy')).toBe(CONTENT_SECURITY_POLICY);
  });

  it('serves every other page as before', async () => {
    reader.who = null;
    const answer = await handle(get('/staff/floor'), env(true));
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe('file /staff/floor');
  });
});
