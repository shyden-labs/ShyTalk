import { describe, it, expect } from 'vitest';
import { handleStaffDocs, isStaffDocs, type StaffDocsDeps } from '../../workers/web/src/staff/docs-route.ts';
import type { AppSession } from '../../workers/web/src/app/session.ts';

/**
 * The private API docs (shyden-labs/ShyTalk#100 AC3): `/staff/api-docs/` and everything under it, the Swagger UI
 * page and the spec it reads, answer only a signed-in member holding `docs.read`. Anyone else gets the site's own
 * 404 page, so nothing tells them the page exists; no answer is kept by a cache.
 */

const ADMIN = 'u-admin';
const MEMBER = 'u-member';
const session = (userId: string): AppSession => ({ sessionId: `s-${userId}`, userId, email: `${userId}@example.test`, createdAt: 1 });

/** The built site: each path's body, and every path asked for, in order. */
function site(): StaffDocsDeps['assets'] & { asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch(request) {
      const { pathname } = new URL(request.url);
      asked.push(pathname);
      const body = pathname === '/404.html' ? 'the 404 page' : `file ${pathname}`;
      return Promise.resolve(
        new Response(body, { status: 200, headers: { 'content-type': 'text/html', 'cache-control': 'public, max-age=60' } }),
      );
    },
  };
}

const deps = (who: string | null, assets = site(), signIn = true): StaffDocsDeps & { assets: ReturnType<typeof site> } => ({
  sessionOf: signIn ? () => Promise.resolve(who === null ? null : session(who)) : null,
  staff: { STAFF_ADMINS: ADMIN },
  assets,
});

const ask = (path: string): Request => new Request(`https://site.example.test${path}`);

describe('isStaffDocs', () => {
  it.each(['/staff/api-docs', '/staff/api-docs/', '/staff/api-docs/openapi.yaml', '/staff/api-docs/a/b'])('holds back %s', (path) => {
    expect(isStaffDocs(path)).toBe(true);
  });

  it.each(['/staff/api-docsx', '/staff/floor', '/staff/', '/api/staff/me', '/id/staff/api-docs/'])('leaves %s alone', (path) => {
    expect(isStaffDocs(path)).toBe(false);
  });
});

describe('handleStaffDocs', () => {
  it('serves staff the page they asked for, never cached', async () => {
    const d = deps(ADMIN);
    const answer = await handleStaffDocs(ask('/staff/api-docs/openapi.yaml'), d);
    expect(answer.status).toBe(200);
    expect(await answer.text()).toBe('file /staff/api-docs/openapi.yaml');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(answer.headers.get('content-type')).toBe('text/html');
    expect(d.assets.asked).toEqual(['/staff/api-docs/openapi.yaml']);
  });

  it.each([
    ['signed out', null, true],
    ['signed in but not staff', MEMBER, true],
    ['in an environment without sign-in', ADMIN, false],
  ] as const)('answers the site 404 page to a visitor %s, never reading the file', async (_who, who, signIn) => {
    const d = deps(who, site(), signIn);
    const answer = await handleStaffDocs(ask('/staff/api-docs/openapi.yaml'), d);
    expect(answer.status).toBe(404);
    expect(await answer.text()).toBe('the 404 page');
    expect(answer.headers.get('cache-control')).toBe('no-store');
    expect(d.assets.asked).toEqual(['/404.html']);
  });
});
