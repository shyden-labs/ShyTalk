/**
 * The app's API (plan 4 Task 1, shyden-labs/ShyTalk#74): every path under
 * `/api/app/`, reached after the site's door and environment-marker checks.
 * Sign-in and sign-out (plan 4 Task 3, shyden-labs/ShyTalk#76) answer only
 * when the Worker has all they need, and 503 otherwise.
 */
import { json } from '../http.ts';
import { checkFloor, d1FloorStore, type FloorStore } from './floor.ts';
import { d1StaffFloorStore, handleStaffApi } from '../staff/floor-route.ts';
import { handleStaffDocs } from '../staff/docs-route.ts';
import type { WebEnv } from '../web.ts';
import { getAuth } from '../auth/better-auth.ts';
import { decideProviderSignIn, handleSignIn, handleSignOut, signInAllowed, type Provider } from './sign-in.ts';
import { handleAnnounce, handleLive } from './announcer.ts';
import { d1UiStore, handleUi } from './ui.ts';
import { emailDeps, handleEmailStart, handleEmailVerify } from './email-routes.ts';
import { handleRecoveryCancel, handleRecoveryPending } from './recovery.ts';
import { handleCodeSignIn, sessionCookie, type CodeKind } from './code-sign-in.ts';
import { handleWebSignIn, type WebSignInDeps } from './web-sign-in.ts';
import { handleSignUpFinish } from './sign-up-finish.ts';
import { handleTotpConfirm, handleTotpSetup } from './totp-routes.ts';
import { handlePasskey, type PasskeyOperation } from './passkey.ts';
import type { PreparedPasskeys } from './passkey-hooks.ts';
import { handleMethods, METHODS_ROUTES } from './methods.ts';
import { renewSessionCookie } from './renew-session-cookie.ts';
import {
  busyGate,
  setupDeps,
  codeVerifier,
  emailSignIn,
  passkeyHooksFor,
  passkeyRouteDeps,
  sessionReader,
  totpRouteDeps,
  type ReadyEnv,
} from './wiring.ts';

export const APP_API_PREFIX = '/api/app/';

/** Whether `pathname` belongs to the app's API: `/api/app` itself or anything under it. */
export const isAppApi = (pathname: string): boolean => pathname === '/api/app' || pathname.startsWith(APP_API_PREFIX);

const SIGN_IN: Record<string, Provider> = {
  [`${APP_API_PREFIX}sign-in/google`]: 'google',
  [`${APP_API_PREFIX}sign-in/apple`]: 'apple',
};
const CODE_SIGN_IN: Record<string, CodeKind> = {
  [`${APP_API_PREFIX}sign-in/totp`]: 'totp',
  [`${APP_API_PREFIX}sign-in/recovery-code`]: 'recovery-code',
};
const SIGN_OUT = `${APP_API_PREFIX}sign-out`;
const TOTP_SETUP = `${APP_API_PREFIX}totp/setup`;
const PASSKEY: Record<string, PasskeyOperation> = {
  [`${APP_API_PREFIX}passkey/register/options`]: 'register/options',
  [`${APP_API_PREFIX}passkey/register/verify`]: 'register/verify',
  [`${APP_API_PREFIX}passkey/sign-in/options`]: 'sign-in/options',
  [`${APP_API_PREFIX}passkey/sign-in/verify`]: 'sign-in/verify',
};
/** A registration's prepared setup, from the plugin's hook to its route, within one request. */
const PREPARED_PASSKEYS: PreparedPasskeys = new Map();
const TOTP_CONFIRM = `${APP_API_PREFIX}totp/confirm`;
const EMAIL_START = `${APP_API_PREFIX}email/start`;
const EMAIL_VERIFY = `${APP_API_PREFIX}email/verify`;
const SIGN_UP_FINISH = `${APP_API_PREFIX}sign-up/finish`;
const RECOVERY = `${APP_API_PREFIX}recovery`;
const RECOVERY_CANCEL = `${RECOVERY}/cancel`;
const UI = `${APP_API_PREFIX}ui`;
const LIVE = `${APP_API_PREFIX}live`;
const LIVE_ANNOUNCE = `${LIVE}/announce`;

/** Whether `pathname` is `/api/app/<area>` or below it. */
const isUnder = (pathname: string, area: string): boolean =>
  pathname === `${APP_API_PREFIX}${area}` || pathname.startsWith(`${APP_API_PREFIX}${area}/`);

/** A Worker's D1 binding, which the unit tests' marker-only stand-ins are not. */
const isD1 = (db: NonNullable<WebEnv['DB']>): db is NonNullable<WebEnv['DB']> & ReadyEnv['DB'] => 'batch' in db && 'exec' in db;

/** `env` when it holds everything sign-in needs: its settings, the rate limit and a D1 database. */
/** The sign-in settings, the sign-up switch among them (shyden-labs/ShyTalk#314), or null when any is missing. */
export function readyForSignIn(env: WebEnv): ReadyEnv | null {
  const {
    ENVIRONMENT_NAME,
    DB,
    SITE_ORIGIN,
    BETTER_AUTH_SECRET,
    GOOGLE_CLIENT_IDS,
    APPLE_AUDIENCES,
    SIGN_IN_LIMIT,
    SIGN_IN_ADDRESS_LIMIT,
    CODE_MAIL_LIMIT,
    SIGNUPS_OPEN,
  } = env;
  if (SITE_ORIGIN === undefined || BETTER_AUTH_SECRET === undefined || GOOGLE_CLIENT_IDS === undefined || APPLE_AUDIENCES === undefined)
    return null;
  if (SIGN_IN_LIMIT === undefined || SIGN_IN_ADDRESS_LIMIT === undefined || CODE_MAIL_LIMIT === undefined) return null;
  if (DB === undefined || !isD1(DB)) return null;
  return {
    // The busy gate's analytics, limits and alert mail settings ride along (shyden-labs/ShyTalk#428).
    ...env,
    ENVIRONMENT_NAME,
    DB,
    SITE_ORIGIN,
    BETTER_AUTH_SECRET,
    GOOGLE_CLIENT_IDS,
    APPLE_AUDIENCES,
    SIGN_IN_LIMIT,
    SIGN_IN_ADDRESS_LIMIT,
    CODE_MAIL_LIMIT,
    SIGNUPS_OPEN,
  };
}

type Route = (request: Request, env: WebEnv) => Promise<Response>;

const signInUnavailable = (): Promise<Response> => Promise.resolve(json(503, { error: 'sign_in_unavailable' }));

/** `route` with the sign-in settings, or 503 when this environment lacks them. */
const withSignIn =
  (route: (request: Request, ready: ReadyEnv, env: WebEnv) => Promise<Response>): Route =>
  (request, env) => {
    const ready = readyForSignIn(env);
    return ready === null ? signInUnavailable() : route(request, ready, env);
  };

/** An email-code route, given one environment holding the sign-in settings and its deps. */
function emailRoute(handler: typeof handleEmailStart | typeof handleEmailVerify): Route {
  return withSignIn((request, ready, env) => {
    const emailEnv = { ...env, ...ready };
    return handler(request, emailEnv, emailDeps(emailEnv, emailSignIn(ready, authFor(ready)), busyGate(ready)));
  });
}

/** The routes found by their exact path. */
const EXACT = new Map<string, Route>([
  [
    `${APP_API_PREFIX}health`,
    (request, env) =>
      Promise.resolve(
        request.method === 'GET'
          ? json(200, { ok: true, environment: env.ENVIRONMENT_NAME })
          : new Response(null, { status: 405, headers: { allow: 'GET' } }),
      ),
  ],
  [
    UI,
    (request, env) => {
      const { ENVIRONMENT_NAME, DB } = env;
      if (DB === undefined || !isD1(DB)) return Promise.resolve(json(503, { error: 'ui_unavailable' }));
      return handleUi(request, d1UiStore({ ENVIRONMENT_NAME, DB }));
    },
  ],
  [LIVE, (request, env) => live(request, env)],
  [LIVE_ANNOUNCE, (request, env) => liveAnnounce(request, env)],
  [EMAIL_START, emailRoute(handleEmailStart)],
  [EMAIL_VERIFY, emailRoute(handleEmailVerify)],
  [SIGN_UP_FINISH, withSignIn((request, ready) => handleSignUpFinish(request, ready, authFor(ready), setupDeps(ready)))],
  [RECOVERY, withSignIn((request, ready) => handleRecoveryPending(request, ready, sessionReader(authFor(ready))))],
  [RECOVERY_CANCEL, withSignIn((request, ready) => handleRecoveryCancel(request, ready, sessionReader(authFor(ready))))],
  [TOTP_SETUP, (request, env) => totpSetupRoute(request, env, true)],
  [TOTP_CONFIRM, (request, env) => totpSetupRoute(request, env, false)],
  [SIGN_OUT, withSignIn((request, ready) => handleSignOut(request, ready, authFor(ready)))],
]);

/** With no full D1 bound, no platform has a floor (web.ts answers 503 before that in a deployed Worker). */
const NO_FLOORS: FloorStore = { floor: () => Promise.resolve(null) };
const floorStore = ({ DB }: WebEnv): FloorStore => (DB !== undefined && isD1(DB) ? d1FloorStore(DB) : NO_FLOORS);

/** Every path the app's API answers, each `{id}` a path parameter (shyden-labs/ShyTalk#100). */
export const APP_API_ROUTES: readonly string[] = [
  ...EXACT.keys(),
  ...Object.keys(SIGN_IN),
  ...Object.keys(CODE_SIGN_IN),
  ...Object.keys(PASSKEY),
  ...METHODS_ROUTES,
];

const methods = withSignIn((request, ready) => handleMethods(request, ready, sessionReader(authFor(ready))));

/** The staff API (plan 6.1 Task 4, shyden-labs/ShyTalk#77): the website's session, the environment's staff list and the floor. */
export const handleStaff = withSignIn((request, ready, env) =>
  handleStaffApi(request, {
    sessionOf: sessionReader(authFor(ready)),
    staff: env,
    floors: d1StaffFloorStore<unknown>(ready),
    now: Date.now,
  }),
);

/** The private API docs, for staff holding `docs.read` only (shyden-labs/ShyTalk#100 AC3). */
export function handleStaffDocsPage(request: Request, env: WebEnv): Promise<Response> {
  const ready = readyForSignIn(env);
  return handleStaffDocs(request, {
    sessionOf: ready === null ? null : sessionReader(authFor(ready)),
    staff: env,
    assets: env.ASSETS,
  });
}

/** The app API's answer, with the website's session cookie renewed where sign-in is configured (shyden-labs/ShyTalk#184). */
export async function handleAppApi(request: Request, env: WebEnv): Promise<Response> {
  const answer = (await checkFloor(request, floorStore(env))) ?? (await routeAppApi(request, env));
  const ready = readyForSignIn(env);
  return ready === null ? answer : renewSessionCookie(request, answer, authFor(ready));
}

function routeAppApi(request: Request, env: WebEnv): Promise<Response> {
  const { pathname } = new URL(request.url);
  const exact = EXACT.get(pathname);
  if (exact !== undefined) return exact(request, env);
  if (
    isUnder(pathname, 'sign-in-methods') ||
    isUnder(pathname, 'sessions') ||
    isUnder(pathname, 'recovery-codes') ||
    isUnder(pathname, 'terms-acceptances')
  ) {
    return methods(request, env);
  }
  const passkeyOperation = PASSKEY[pathname];
  if (passkeyOperation !== undefined) return passkeyRoute(request, env, passkeyOperation);
  const codeKind = CODE_SIGN_IN[pathname];
  if (codeKind !== undefined) return codeSignIn(request, env, codeKind);
  const provider = SIGN_IN[pathname];
  if (provider !== undefined)
    return withSignIn((req, ready) => handleSignIn(req, ready, authFor(ready), provider, busyGate(ready)))(request, env);
  return Promise.resolve(json(404, { error: 'not_found' }));
}

/** `/api/web/sign-in/*` (shyden-labs/ShyTalk#712): the website's Google and Apple redirect sign-in; 404 until sign-in is set up. */
export function handleWebSignInRoute(request: Request, env: WebEnv): Promise<Response> {
  const ready = readyForSignIn(env);
  if (ready === null) return Promise.resolve(json(404, { error: 'not_found' }));
  const auth = authFor(ready);
  return handleWebSignIn(request, ready, {
    fetch: (input, init) => fetch(input, init),
    now: () => Date.now(),
    random: (n) => crypto.getRandomValues(new Uint8Array(n)),
    allowed: () => signInAllowed(ready, request, null),
    decide: (provider, given) => decideProviderSignIn(ready, auth, provider, given, busyGate(ready)),
    sessionCookie: (token) => sessionCookie(auth, token),
  });
}

/** The website sign-in routes' dependencies for one request (shyden-labs/ShyTalk#712). */
export function webSignInDeps(request: Request, ready: ReadyEnv): WebSignInDeps {
  throw new Error(`webSignInDeps is not written yet (${request.url}, ${ready.ENVIRONMENT_NAME})`);
}

/** A code sign-in: an authenticator code needs the TOTP key as well as the sign-in settings. */
function codeSignIn(request: Request, env: WebEnv, codeKind: CodeKind): Promise<Response> {
  const ready = readyForSignIn(env);
  const { TOTP_KEY } = env;
  if (ready === null || (codeKind === 'totp' && TOTP_KEY === undefined)) return signInUnavailable();
  return handleCodeSignIn(request, ready, authFor(ready), codeKind, codeVerifier(codeKind, ready, TOTP_KEY));
}

/** `GET /api/app/live` (plan 4 Task 8): the WebSocket that tells the app a new UI is published. */
async function live(request: Request, env: WebEnv): Promise<Response> {
  if (request.method !== 'GET') return new Response(null, { status: 405, headers: { allow: 'GET' } });
  const { ENVIRONMENT_NAME, DB, ANNOUNCER } = env;
  if (ANNOUNCER === undefined || DB === undefined || !isD1(DB)) return json(503, { error: 'live_unavailable' });
  const newest = await d1UiStore({ ENVIRONMENT_NAME, DB }).newest('everyone');
  return handleLive(request, ANNOUNCER, newest?.version ?? null);
}

/** `POST /api/app/live/announce` (plan 4 Task 8): the deploy tells every open app the newest version. */
async function liveAnnounce(request: Request, env: WebEnv): Promise<Response> {
  const { ENVIRONMENT_NAME, DB, ANNOUNCER, ANNOUNCE_SECRET } = env;
  if (ANNOUNCER === undefined || ANNOUNCE_SECRET === undefined || DB === undefined || !isD1(DB))
    return json(503, { error: 'live_unavailable' });
  const newest = await d1UiStore({ ENVIRONMENT_NAME, DB }).newest('everyone');
  return handleAnnounce(request, ANNOUNCER, ANNOUNCE_SECRET, newest?.version ?? null);
}

/** `POST /api/app/totp/setup` and `/totp/confirm` (plan 7, shyden-labs/ShyTalk#134). */
function totpSetupRoute(request: Request, env: WebEnv, isSetup: boolean): Promise<Response> {
  const ready = readyForSignIn(env);
  const { TOTP_KEY } = env;
  if (ready === null || TOTP_KEY === undefined) return Promise.resolve(json(503, { error: 'sign_in_unavailable' }));
  const deps = totpRouteDeps(request, ready, TOTP_KEY, authFor(ready));
  return isSetup ? handleTotpSetup(request, deps) : handleTotpConfirm(request, deps);
}

/** Better Auth with the passkey hooks, which reach the app's own tables (plan 7, shyden-labs/ShyTalk#134). */
function authFor(ready: ReadyEnv) {
  return getAuth(ready, () => passkeyHooksFor(ready, PREPARED_PASSKEYS));
}

/** The four passkey routes (plan 7 Task 5, shyden-labs/ShyTalk#134 AC1). */
function passkeyRoute(request: Request, env: WebEnv, operation: PasskeyOperation): Promise<Response> {
  const ready = readyForSignIn(env);
  if (ready === null) return Promise.resolve(json(503, { error: 'sign_in_unavailable' }));
  return handlePasskey(request, operation, passkeyRouteDeps(request, ready, authFor(ready), PREPARED_PASSKEYS));
}
