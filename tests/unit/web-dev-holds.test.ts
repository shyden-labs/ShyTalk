import { describe, it, expect } from 'vitest';
import { handle, type WebEnv } from '../../workers/web/src/web.ts';
import { DOOR_SECRET_HEADER, type D1Like } from '../../packages/environment/index.ts';

/**
 * DEV shows what live shows (shyden-labs/ShyTalk#741; Shyden 2026-11-29: "dev should always be: what's on live with
 * new changes on top"): while production holds, DEV's homes answer the same holding page production's do, so the
 * unfinished home never replaces the live one there. Every other DEV address is served as built, as before.
 */

const SECRET = 'the-door-secret';

/** A `DB` whose environment marker reads `marker`, counting each read. */
function database(marker: string): { db: D1Like; reads: () => number } {
  let reads = 0;
  return {
    reads: () => reads,
    db: {
      prepare: () => ({
        first: <T>() => {
          reads += 1;
          return Promise.resolve({ name: marker } as T);
        },
      }),
    },
  };
}

/** DEV, holding its homes as live does unless `holds` is false; ASSETS records each path asked for. */
function dev(holds = true): { env: WebEnv; asked: string[]; reads: () => number } {
  const asked: string[] = [];
  const { db, reads } = database('dev');
  return {
    asked,
    reads,
    env: {
      ENVIRONMENT_NAME: 'dev',
      DOOR_SECRET: SECRET,
      DB: db,
      ...(holds ? { LIVE_HOLDS: 'true' } : {}),
      ASSETS: {
        fetch: (request: Request) => {
          const { pathname } = new URL(request.url);
          asked.push(pathname);
          return Promise.resolve(new Response(`page ${pathname}`, { status: 200, headers: { 'content-type': 'text/html' } }));
        },
      },
    },
  };
}

/** A request through DEV's door; `secret` null leaves the door's header out. */
const visit = (path: string, languages: string | null = null, secret: string | null = SECRET): Request => {
  const headers: Record<string, string> = {};
  if (secret !== null) headers[DOOR_SECRET_HEADER] = secret;
  if (languages !== null) headers['accept-language'] = languages;
  return new Request(`https://site.example.test${path}`, { headers });
};

describe('DEV while live holds (shyden-labs/ShyTalk#741)', () => {
  it.each([
    ['/', null, '/holding'],
    ['/', 'th-TH,th;q=0.9', '/th/holding'],
    ['/en', null, '/holding'],
    ['/en/', 'id', '/holding'],
    ['/id', null, '/id/holding'],
    ['/id/', null, '/id/holding'],
    ['/th/', null, '/th/holding'],
    ['/vi/', null, '/vi/holding'],
    ['/zh/', null, '/zh/holding'],
  ])('answers the home %s (Accept-Language %j) with the holding page live answers, %s', async (path, languages, page) => {
    const { env, asked } = dev();
    const answer = await handle(visit(path, languages), env);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe(`page ${page}`);
    expect(asked).toEqual([page]);
    expect(answer.headers.get('vary')).toBe('accept-language');
  });

  it('answers a home without reaching the database, as live does', async () => {
    const { env, reads } = dev();
    const { DB: _database, ...withoutDatabase } = env;
    const answer = await handle(visit('/'), withoutDatabase);
    expect(answer.status).toBe(200);
    expect(reads()).toBe(0);
  });

  it.each(['/about', '/sign-in/', '/privacy', '/holding', '/id/about'])(
    'serves %s as built, behind its database check, as before',
    async (path) => {
      const { env, asked, reads } = dev();
      const answer = await handle(visit(path), env);
      expect(answer.status).toBe(200);
      expect(await answer.text()).toBe(`page ${path}`);
      expect(asked).toEqual([path]);
      expect(reads()).toBe(1);
    },
  );

  it('still refuses a home reached without the door', async () => {
    const { env, asked } = dev();
    const answer = await handle(visit('/', null, null), env);
    expect(answer.status).toBe(403);
    expect(asked).toEqual([]);
  });

  it('serves the built home when live does not hold', async () => {
    const { env, asked } = dev(false);
    const answer = await handle(visit('/'), env);
    expect(await answer.text()).toBe('page /');
    expect(asked).toEqual(['/']);
  });
});
