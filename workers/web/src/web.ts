/**
 * The site's Worker (plan 3 Task 1, shyden-labs/ShyTalk#51; design 4.17).
 * PROD answers shytalk.app; TEST and DEV are the workers.dev origins behind
 * their doors, so there every request needs the door secret
 * (packages/environment); DEV's door also checks the DEV pass before forwarding (shyden-labs/ShyTalk#314). `/api/*` goes to the API; everything else to the
 * built pages (Workers static assets, Astro's output). Every answer carries
 * the security headers. After the door, every request checks that `DB` names
 * this environment (plan 4 Task 2, shyden-labs/ShyTalk#75), PROD included, so
 * no Worker serves from another environment's database.
 */
import { createMarkerGuard, requireDoorSecret, type D1Like } from '../../../packages/environment/index.ts';
import { handleClosedTesting, isClosedTesting, type ClosedTestingEnv } from './api/closed-testing.ts';
import { handleAppApi, handleStaff, handleStaffDocsPage, handleWebSignInRoute, isAppApi } from './app/router.ts';
import { isWebSignIn } from './app/web-sign-in.ts';
import { isStaffDocs } from './staff/docs-route.ts';
import { json } from './http.ts';
import { SHYDESK_CALLBACK_PATH, handleShyDeskCallback, type ShyDeskCallbackEnv } from './moderation/callback-route.ts';
import type { RateLimit } from './app/sign-in.ts';
import type { AnnouncerNamespace } from './app/announcer.ts';
import type { WebProviderEnv } from './app/oidc.ts';
import { HOOK_PATH, handleGithubHook, type HookEnv } from './roadmap/hook-route.ts';
import { handleRoadmapApi, isRoadmapApi } from './roadmap/routes.ts';
import { roadmapLocale, serveRoadmapPage } from './roadmap/page.ts';

/** Everything comes from this site: no inline script or style, no `data:`, no frames. */
export const CONTENT_SECURITY_POLICY = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'";

/** Where ShyDesk's support piece runs its human check: Cloudflare Turnstile. */
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';

/**
 * The support page in every language, its one ticket page and the appeal page, the only pages that embed ShyDesk
 * (shyden-labs/ShyTalk#37, #310).
 */
const SUPPORT_PATH = /^\/(?:(?:id|th|vi|zh)\/)?(?:support(?:\/ticket|\/)?|appeal)$/u;

/**
 * The support pages' policy: the site's own plus only what ShyDesk's piece needs, its scripts and API on the
 * environment's ShyDesk, Turnstile, and `blob:` previews of the photos and videos a member attaches. Styles fall to
 * the site's `default-src 'self'`: the piece adopts its style sheets (shyden-labs/shydesk#266), so no inline style is
 * allowed (shyden-labs/ShyTalk#329).
 */
export function supportPolicy(shydeskOrigin: string): string {
  const extra = [
    `script-src 'self' ${shydeskOrigin} ${TURNSTILE_ORIGIN}`,
    `connect-src 'self' ${shydeskOrigin}`,
    `frame-src ${TURNSTILE_ORIGIN}`,
    "img-src 'self' blob:",
    "media-src 'self' blob:",
  ];
  return [CONTENT_SECURITY_POLICY, ...extra].join('; ');
}

/**
 * The policy for a path: the support policy on the support pages of a Worker that names its ShyDesk; on the private
 * API docs (shyden-labs/ShyTalk#100), the site's plus `data:` pictures, which Swagger UI draws two of its icons as;
 * else the site's.
 */
function policyFor(pathname: string, shydeskOrigin: string | undefined): string {
  if (isStaffDocs(pathname)) return `${CONTENT_SECURITY_POLICY}; img-src 'self' data:`;
  return shydeskOrigin !== undefined && SUPPORT_PATH.test(pathname) ? supportPolicy(shydeskOrigin) : CONTENT_SECURITY_POLICY;
}

export interface WebEnv extends HookEnv, WebProviderEnv {
  /** Which environment this Worker is (a var): only TEST and DEV sit behind a door. */
  ENVIRONMENT_NAME: 'prod' | 'test' | 'dev';
  /** The environment's door secret (a Wrangler secret, TEST and DEV only). */
  DOOR_SECRET?: string;
  /** Whether organic sign-ups are open: exactly `true`, set at deploy from the environment's GitHub variable (a var; shyden-labs/ShyTalk#314). */
  SIGNUPS_OPEN?: string;
  /** The secret ShyDesk signs punishment deliveries with (a Wrangler secret; shyden-labs/ShyTalk#310). */
  SHYDESK_CALLBACK_SECRET?: string;
  /** The ShyDesk whose support piece this environment's support pages embed (a var; shyden-labs/ShyTalk#37). */
  SHYDESK_ORIGIN?: string;
  /** The environment's own D1 database, `shytalk-<env>`, marked with its name; absent only in a Worker deployed without it, which serves nothing. */
  DB?: D1Like;
  ASSETS: { fetch(request: Request): Promise<Response> };
  /** App sign-in's settings (plan 4 Task 3, shyden-labs/ShyTalk#76): see `AuthEnv`; absent, sign-in answers 503. */
  /** The live announcement's Durable Object (plan 4 Task 8, shyden-labs/ShyTalk#81); absent, `/api/app/live` answers 503. */
  ANNOUNCER?: AnnouncerNamespace;
  /** The secret a deploy puts in the Worker and calls `/api/app/live/announce` with; absent, that route answers 503. */
  ANNOUNCE_SECRET?: string;
  /** The user ids of this environment's staff admins, comma-separated (shyden-labs/ShyTalk#77); unset, nobody is staff. */
  STAFF_ADMINS?: string;
  SITE_ORIGIN?: string;
  /** "true" while production holds (a var, prod only): every address answers the holding page (shyden-labs/ShyTalk#261). */
  HOLDING?: string;
  /** "true" on DEV while production holds (a var, dev only): its homes answer the holding page live answers (shyden-labs/ShyTalk#741). */
  LIVE_HOLDS?: string;
  BETTER_AUTH_SECRET?: string;
  GOOGLE_CLIENT_IDS?: string;
  APPLE_AUDIENCES?: string;
  /** Sign-in attempts per IP (wrangler.json `ratelimits`). */
  SIGN_IN_LIMIT?: RateLimit;
  /** 60 sign-in tries a minute per address (shyden-labs/ShyTalk#400). */
  SIGN_IN_ADDRESS_LIMIT?: RateLimit;
  /** 30 code mails a minute per address, whatever they are sent to (shyden-labs/ShyTalk#718). */
  CODE_MAIL_LIMIT?: RateLimit;
  /** The busy gate's Cloudflare account and analytics-read token (shyden-labs/ShyTalk#428), a var and a secret. */
  CF_ACCOUNT_ID?: string;
  CF_ANALYTICS_TOKEN?: string;
  /** Scales the free limits the busy gate judges by; DEV only, to prove the pause cheaply (#428). */
  BUSY_LIMITS_SCALE?: string;
  /** Where the busy gate's warn and pause emails go (#428), a secret. */
  OPERATOR_ALERT_EMAIL?: string;
  /** Seals authenticator-app secrets (a Wrangler secret, shyden-labs/ShyTalk#134). */
  TOTP_KEY?: string;
  /** Closed-testing applications per IP (wrangler.json `ratelimits`); absent, the form answers 503. */
  APPLY_LIMIT?: RateLimit;
}

const ENVIRONMENTS = new Set(['prod', 'test', 'dev']);

/**
 * One marker guard per `DB` binding, made on its first request and kept for
 * the isolate's life. Keyed by the binding, so a pass for one database (one
 * unit test's env) never stands for another.
 */
const guards = new WeakMap<D1Like, ReturnType<typeof createMarkerGuard>>();

function markerGuard(environment: string, db: D1Like): ReturnType<typeof createMarkerGuard> {
  let guard = guards.get(db);
  if (guard === undefined) {
    guard = createMarkerGuard(environment, { databases: { DB: db }, buckets: {} });
    guards.set(db, guard);
  }
  return guard;
}

/** A Worker's D1 binding, which the unit tests' marker-only stand-ins are not. */
const hasFullD1 = (env: WebEnv): env is WebEnv & ClosedTestingEnv => env.DB !== undefined && 'batch' in env.DB;

/** The API: the closed-testing form (plan 3 Task 5, shyden-labs/ShyTalk#55). */
export function handleApi(request: Request, env: WebEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/staff/')) return handleStaff(request, env);
  if (!isClosedTesting(pathname)) return Promise.resolve(json(404, { error: 'not_found' }));
  if (!hasFullD1(env)) return Promise.resolve(json(503, { state: 'send_failed' }));
  return handleClosedTesting(request, env);
}

/** The site's languages other than English, each with its own holding page under its own folder. */
const HOLDING_LANGUAGES = new Set(['id', 'th', 'vi', 'zh']);

/**
 * The holding page for a visitor's `Accept-Language`: the most wanted of the site's languages (a `zh-*` tag is
 * Chinese, written simplified on this site), English when none is wanted or the header is absent.
 */
export function holdingPath(languages: string | null): string {
  let best = { language: 'en', weight: 0 };
  for (const part of (languages ?? '').split(',')) {
    const [tag = '', ...parameters] = part.trim().split(';');
    const language = tag.trim().toLowerCase().replace(/-.*/, '');
    const q = parameters.map((parameter) => parameter.trim()).find((parameter) => parameter.startsWith('q='));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    const wanted = Number.isNaN(weight) ? 1 : weight;
    if ((language === 'en' || HOLDING_LANGUAGES.has(language)) && wanted > best.weight) best = { language, weight: wanted };
  }
  return best.language === 'en' ? '/holding' : `/${best.language}/holding`;
}

/**
 * Which holding page answers `pathname` (shyden-labs/ShyTalk#273): the home in the visitor's language, each
 * language's home (`/en/`, `/id/` and the rest, with or without the slash) in that language whatever the header asks,
 * so the page's language switch works; every other address the visitor's language as a 404.
 */
export function holdingAnswer(pathname: string, languages: string | null): { page: string; status: 200 | 404 } {
  const home = /^\/([a-z]+)\/?$/.exec(pathname)?.[1];
  if (home === 'en') return { page: '/holding', status: 200 };
  if (home !== undefined && HOLDING_LANGUAGES.has(home)) return { page: `/${home}/holding`, status: 200 };
  return { page: holdingPath(languages), status: pathname === '/' ? 200 : 404 };
}

/**
 * The legal pages, which answer while production holds (shyden-labs/ShyTalk#317, Shyden 2026-11-22): in English and
 * Indonesian, the only languages they are written in, as ShyDesk's support form links to them.
 */
const HOLDING_LEGAL = /^\/(?:id\/)?(?:privacy|terms|guidelines)\/?$/u;

/** What the holding page itself loads, served as built: its stylesheet, icons, fonts and link-preview picture. */
const HOLDING_ASSETS = ['/styles/', '/previews/', '/icons/', '/_astro/'];

/**
 * Production while it holds: the www address sends the visitor to the bare one; its homes answer the holding page
 * (holdingAnswer); what the page loads, the legal pages, the support pages and the live roadmap are served; every other
 * address answers the holding page as a 404.
 */
async function holding(request: Request, env: WebEnv): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname.startsWith('www.')) {
    url.hostname = url.hostname.slice('www.'.length);
    return Response.redirect(url.toString(), 301);
  }
  if (HOLDING_ASSETS.some((prefix) => url.pathname.startsWith(prefix))) return env.ASSETS.fetch(request);
  if (HOLDING_LEGAL.test(url.pathname)) return env.ASSETS.fetch(request);
  // The support and appeal pages answer too, so a request or an appeal can still be sent (shyden-labs/ShyTalk#322).
  if (SUPPORT_PATH.test(url.pathname)) return env.ASSETS.fetch(request);
  // The live roadmap answers too, its page and the two addresses that page reads (shyden-labs/ShyTalk#323). The board
  // it shows is public by construction and lives in its own object, so no database is reached.
  if (isRoadmapApi(url.pathname)) return handleRoadmapApi(request, env);
  const roadmap = roadmapLocale(url.pathname);
  if (roadmap !== null) return serveRoadmapPage(request, env, roadmap);
  return holdingPage(request, env);
}

/** The holding page holdingAnswer picks for this request, in the visitor's language, with its status. */
async function holdingPage(request: Request, env: WebEnv): Promise<Response> {
  const url = new URL(request.url);
  const { page: path, status } = holdingAnswer(url.pathname, request.headers.get('accept-language'));
  const page = await env.ASSETS.fetch(new Request(new URL(path, url)));
  const answer = new Response(page.body, { status, headers: page.headers });
  answer.headers.set('vary', 'accept-language');
  return answer;
}

/** Whether `pathname` is one of the homes production answers with the holding page while it holds. */
function isHoldingHome(pathname: string): boolean {
  return holdingAnswer(pathname, null).status === 200;
}

/**
 * ShyDesk's punishment callback (shyden-labs/ShyTalk#310): a server with no password or DEV pass, so it is reached
 * before them, holding included; it still needs this environment's own database, as every other address does.
 */
async function shydeskCallback(request: Request, env: WebEnv): Promise<Response> {
  if (!hasFullD1(env)) return new Response('Service Unavailable', { status: 503 });
  const wrongStore = await markerGuard(env.ENVIRONMENT_NAME, env.DB).assertEnvironmentMarkers();
  if (wrongStore) return wrongStore;
  // The Worker's D1 binding answers every batch with its rows, which ClosedTestingEnv's narrower type leaves out.
  return handleShyDeskCallback(request, { ...env, DB: env.DB as unknown as ShyDeskCallbackEnv['DB'] });
}

/** Everything behind the gates, once the database proves it is this environment's own. */
async function served(request: Request, env: WebEnv): Promise<Response> {
  // A Worker deployed without its database cannot prove whose data it serves.
  if (!env.DB) return new Response('Service Unavailable', { status: 503 });
  const wrongStore = await markerGuard(env.ENVIRONMENT_NAME, env.DB).assertEnvironmentMarkers();
  if (wrongStore) return wrongStore;
  const { pathname } = new URL(request.url);
  if (isRoadmapApi(pathname)) return handleRoadmapApi(request, env);
  if (isAppApi(pathname)) return handleAppApi(request, env);
  if (isWebSignIn(pathname)) return handleWebSignInRoute(request, env);
  if (pathname.startsWith('/api/')) return handleApi(request, env);
  // The roadmap page answers with the latest board already drawn in (shyden-labs/ShyTalk#321).
  const roadmap = roadmapLocale(pathname);
  if (roadmap !== null) return serveRoadmapPage(request, env, roadmap);
  if (isStaffDocs(pathname)) return handleStaffDocsPage(request, env);
  return env.ASSETS.fetch(request);
}

async function route(request: Request, env: WebEnv): Promise<Response> {
  // An unnamed environment cannot know whether it needs a door, so it serves nothing.
  if (!ENVIRONMENTS.has(env.ENVIRONMENT_NAME)) return new Response('Service Unavailable', { status: 503 });
  const refused = env.ENVIRONMENT_NAME === 'prod' ? null : await requireDoorSecret(request, env.DOOR_SECRET);
  if (refused) return refused;
  const { pathname } = new URL(request.url);
  // The webhook's signature guards it (shyden-labs/ShyTalk#321).
  if (pathname === HOOK_PATH) return handleGithubHook(request, env);
  if (pathname === SHYDESK_CALLBACK_PATH) return shydeskCallback(request, env);
  // DEV's homes answer what live's homes answer while live holds, so DEV is never behind live (shyden-labs/ShyTalk#741).
  if (env.LIVE_HOLDS === 'true' && isHoldingHome(pathname)) return holdingPage(request, env);
  // Holding, nothing behind the page is reached, so no database is needed.
  return env.HOLDING === 'true' ? holding(request, env) : served(request, env);
}

/** Routes the request and puts the security headers on whatever answers. */
export async function handle(request: Request, env: WebEnv): Promise<Response> {
  const answer = await route(request, env);
  // A WebSocket upgrade's 101 carries the socket, which a copied Response would lose; it carries no page to protect.
  if (answer.status === 101) return answer;
  const response = new Response(answer.body, answer);
  response.headers.set('content-security-policy', policyFor(new URL(request.url).pathname, env.SHYDESK_ORIGIN));
  response.headers.set('x-content-type-options', 'nosniff');
  response.headers.set('referrer-policy', 'strict-origin-when-cross-origin');
  return response;
}
