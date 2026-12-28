/**
 * The private API docs (shyden-labs/ShyTalk#100 AC3): `/staff/api-docs/` and everything under it, the Swagger UI
 * page and the spec it reads, answer only a signed-in member holding `docs.read`. Anyone else, signed out, signed in
 * without it, or in an environment without sign-in, gets the site's own 404 page, so nothing tells them the page
 * exists. No answer is kept by a cache: one member's answer must never reach another.
 */
import type { AppSession } from '../app/session.ts';
import { can, type StaffEnv } from './permissions.ts';

export interface StaffDocsDeps {
  /** Reads the request's session; null where this environment has no sign-in. */
  sessionOf: ((request: Request) => Promise<AppSession | null>) | null;
  staff: StaffEnv;
  assets: { fetch(request: Request): Promise<Response> };
}

const DOCS = '/staff/api-docs';

export const isStaffDocs = (pathname: string): boolean => pathname === DOCS || pathname.startsWith(`${DOCS}/`);

/** `answer` with `status`, never cached. */
function uncached(answer: Response, status: number): Response {
  const response = new Response(answer.body, { status, headers: answer.headers });
  response.headers.set('cache-control', 'no-store');
  return response;
}

export async function handleStaffDocs(request: Request, deps: StaffDocsDeps): Promise<Response> {
  const session = deps.sessionOf === null ? null : await deps.sessionOf(request);
  if (session === null || !can(session.userId, 'docs.read', deps.staff)) {
    return uncached(await deps.assets.fetch(new Request(new URL('/404.html', request.url))), 404);
  }
  const answer = await deps.assets.fetch(request);
  return uncached(answer, answer.status);
}
