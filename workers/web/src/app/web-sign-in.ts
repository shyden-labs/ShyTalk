import { parseCookies } from 'better-call';
import { LOCALES, localePath, type Locale } from '../../../../apps/web/src/i18n/t.ts';
import { LEGAL_VERSION } from '../../../../apps/web/src/legal/legal.ts';
import type { WebEnv } from '../web.ts';
import {
  authorizeUrl,
  codeChallengeOf,
  exchangeCode,
  offeredProviders,
  openSignIn,
  sealSignIn,
  SIGN_IN_COOKIE,
  type SignInState,
} from './oidc.ts';
import { secondStepCookie } from './second-step.ts';
import type { Credentials, Provider, ProviderOutcome } from './sign-in.ts';

/**
 * The website's Google and Apple sign-in (shyden-labs/ShyTalk#712): a start that sends the visitor to the vendor and a
 * callback that turns the vendor's code into a session, a second step or a refusal, each answered as a redirect.
 */
export interface WebSignInDeps {
  fetch: typeof fetch;
  now: () => number;
  random: (n: number) => Uint8Array;
  /** `signInAllowed` for this request, counted as the app route counts it. */
  allowed: () => Promise<boolean>;
  /** The shared decision, `decideProviderSignIn`, with the env and auth bound. */
  decide: (provider: Provider, given: Credentials) => Promise<ProviderOutcome>;
  /** Better Auth's signed session cookie for `token`. */
  sessionCookie: (token: string) => Promise<string>;
}

const ROUTE = /^\/api\/web\/sign-in\/(google|apple)(\/callback)?$/;
/** How long a start's cookie lives: the visitor has 10 minutes at the vendor. */
const SIGN_IN_TTL_SECONDS = 600;
/** Terms are named by their date, as `LEGAL_VERSION` is. */
const TERMS_FORM = /^\d{4}-\d{2}-\d{2}$/;
/** The vendor's word for a visitor who chose not to go on: they go back to the sign-in page with no error. */
const CANCELLED: Record<Provider, string> = { google: 'access_denied', apple: 'user_cancelled_authorize' };
/** Google returns by GET; Apple, asked for a scope, posts its answer as a form. */
const CALLBACK_METHOD: Record<Provider, 'GET' | 'POST'> = { google: 'GET', apple: 'POST' };
/** How long a callback may take, the vendor's answer included. */
const CALLBACK_DEADLINE_MS = 10_000;

/** Whether `pathname` is one of the website sign-in routes: `/api/web/sign-in/{google,apple}` and their `/callback`. */
export const isWebSignIn = (pathname: string): boolean => ROUTE.test(pathname);

const base64url = (bytes: Uint8Array): string =>
  btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

const sha256Hex = async (value: string): Promise<string> =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');

/** Compares two strings in time that depends only on their lengths, so a guessed state learns nothing. */
function sameText(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let differs = left.length ^ right.length;
  for (const [i, byte] of left.entries()) differs |= byte ^ (right[i % Math.max(right.length, 1)] ?? 0);
  return differs === 0;
}

const notFound = (): Response => new Response(null, { status: 404 });
const methodNotAllowed = (allow: string): Response => new Response(null, { status: 405, headers: { allow } });

/** A 303 to `location`, never cached, setting each cookie line. */
function seeOther(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const line of cookies) headers.append('set-cookie', line);
  return new Response(null, { status: 303, headers });
}

const cookieLine = (value: string, sameSite: 'Lax' | 'None', maxAge: number): string =>
  `${SIGN_IN_COOKIE}=${value}; HttpOnly; Secure; Path=/; SameSite=${sameSite}; Max-Age=${maxAge}`;
/** Apple posts its return from its own site, which only a SameSite=None cookie survives. */
const sameSiteOf = (provider: Provider): 'Lax' | 'None' => (provider === 'apple' ? 'None' : 'Lax');
const clearedCookie = (provider: Provider): string => cookieLine('', sameSiteOf(provider), 0);

/** The sign-in page in `lang`, naming `error` when there is one. */
const signInPage = (lang: Locale, error?: string): string => localePath(lang, '/sign-in/') + (error === undefined ? '' : `?error=${error}`);

const localeOf = (value: string | null): Locale => (LOCALES.includes(value as Locale) ? (value as Locale) : 'en');
const callbackUri = (request: Request, provider: Provider): string => `${new URL(request.url).origin}/api/web/sign-in/${provider}/callback`;

/** The client id the vendor knows this environment by; `offeredProviders` has already checked that it is set. */
const clientIdOf = (env: WebEnv, provider: Provider): string =>
  String(provider === 'google' ? env.WEB_GOOGLE_CLIENT_ID : env.WEB_APPLE_SERVICES_ID);

/**
 * Whether the start came from ShyTalk's own pages (OWASP CSRF Prevention Cheat Sheet): Fetch Metadata decides when the
 * browser sends it; otherwise the Origin, then the Referer, must be this origin. Another site's link must never count as
 * the visitor accepting the terms.
 */
function fromThisOrigin(request: Request): boolean {
  const site = request.headers.get('sec-fetch-site');
  if (site !== null) return site === 'same-origin';
  const own = new URL(request.url).origin;
  const origin = request.headers.get('origin');
  if (origin !== null) return origin === own;
  const referer = request.headers.get('referer');
  return referer !== null && URL.canParse(referer) && new URL(referer).origin === own;
}

/** The start: seals a fresh state, nonce and (Google) PKCE verifier in a cookie and sends the visitor to the vendor. */
async function startSignIn(request: Request, env: WebEnv, deps: WebSignInDeps, provider: Provider, secret: string): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const query = new URL(request.url).searchParams;
  const lang = localeOf(query.get('lang'));
  const terms = query.get('terms');
  if (terms !== null && (!TERMS_FORM.test(terms) || !fromThisOrigin(request))) return seeOther(signInPage(lang, 'failed'));
  if (terms !== null && terms !== LEGAL_VERSION) return seeOther(signInPage(lang, 'terms_changed'));
  const fresh = (): string => base64url(deps.random(32));
  const state: SignInState = {
    provider,
    state: fresh(),
    nonce: fresh(),
    ...(provider === 'google' ? { verifier: fresh() } : {}),
    lang,
    terms,
    expires: deps.now() + SIGN_IN_TTL_SECONDS * 1000,
  };
  const location = authorizeUrl(provider, {
    clientId: clientIdOf(env, provider),
    redirectUri: callbackUri(request, provider),
    state: state.state,
    // Apple is sent the nonce's SHA-256 and puts that in its ID token; Google is sent and returns it raw.
    nonce: provider === 'apple' ? await sha256Hex(state.nonce) : state.nonce,
    ...(state.verifier === undefined ? {} : { codeChallenge: await codeChallengeOf(state.verifier) }),
    lang,
  });
  return seeOther(location, [cookieLine(await sealSignIn(state, secret), sameSiteOf(provider), SIGN_IN_TTL_SECONDS)]);
}

/** The vendor's return parameters: Google's in the query, Apple's in the posted form. */
async function returnParams(request: Request, provider: Provider): Promise<URLSearchParams> {
  if (provider === 'google') return new URL(request.url).searchParams;
  try {
    return new URLSearchParams(await request.text());
  } catch {
    return new URLSearchParams();
  }
}

/** Where an outcome sends the visitor, and the cookies it sets beside clearing the start's. */
async function answerOutcome(outcome: ProviderOutcome, lang: Locale, cleared: string, deps: WebSignInDeps): Promise<Response> {
  switch (outcome.kind) {
    case 'signedIn':
      return seeOther(localePath(lang, '/account/'), [await deps.sessionCookie(outcome.token), cleared]);
    case 'secondStep':
      // The challenge travels only in its own cookie (RFC 9700): the address names the methods alone.
      return seeOther(`${signInPage(lang)}#second-step&methods=${outcome.methods.join(',')}`, [
        secondStepCookie(outcome.challenge),
        cleared,
      ]);
    case 'refused':
      return seeOther(signInPage(lang, outcome.error), [cleared]);
  }
}

/**
 * The callback, held to one 10-second deadline from the moment the return arrives: the vendor's answer is abandoned
 * once it passes, however long the checks before the exchange took.
 */
async function finishSignIn(request: Request, env: WebEnv, deps: WebSignInDeps, provider: Provider, secret: string): Promise<Response> {
  if (request.method !== CALLBACK_METHOD[provider]) return methodNotAllowed(CALLBACK_METHOD[provider]);
  const deadline = new AbortController();
  const timer = setTimeout(() => {
    deadline.abort();
  }, CALLBACK_DEADLINE_MS);
  // A deadline already passed refuses the fetch at once, as fetch itself does with an aborted signal.
  const fetchBefore: typeof fetch = (input, init) =>
    deadline.signal.aborted
      ? Promise.reject(deadline.signal.reason as Error)
      : deps.fetch(input, {
          ...init,
          signal: AbortSignal.any([init?.signal, deadline.signal].filter((signal): signal is AbortSignal => signal instanceof AbortSignal)),
        });
  try {
    return await checkAndExchange(request, env, { ...deps, fetch: fetchBefore }, provider, secret);
  } finally {
    clearTimeout(timer);
  }
}

/** Checks the sealed state against the vendor's return, exchanges the code and answers the decision. */
async function checkAndExchange(request: Request, env: WebEnv, deps: WebSignInDeps, provider: Provider, secret: string): Promise<Response> {
  const cleared = clearedCookie(provider);
  const carried = parseCookies(request.headers.get('cookie') ?? '').get(SIGN_IN_COOKIE) ?? null;
  const opened = await openSignIn(carried, secret, deps.now());
  const lang = opened?.lang ?? 'en';
  const failed = (): Response => seeOther(signInPage(lang, 'failed'), [cleared]);
  if (!(await deps.allowed())) return seeOther(signInPage(lang, 'slow_down'), [cleared]);
  const params = await returnParams(request, provider);
  if (opened?.provider !== provider || !sameText(params.get('state') ?? '', opened.state)) return failed();
  const error = params.get('error');
  if (error !== null) return error === CANCELLED[provider] ? seeOther(signInPage(lang), [cleared]) : failed();
  const code = params.get('code');
  if (code === null || code === '') return failed();
  const exchanged = await exchangeCode(
    provider,
    { code, redirectUri: callbackUri(request, provider), ...(opened.verifier === undefined ? {} : { verifier: opened.verifier }) },
    env,
    { fetch: deps.fetch, now: deps.now },
  );
  if (exchanged === 'failed') return failed();
  // The raw nonce goes to the decision, whose ID-token check refuses a mismatch as sign_in_refused.
  const outcome = await deps.decide(provider, { idToken: exchanged.idToken, nonce: opened.nonce, terms: opened.terms, locale: lang });
  return answerOutcome(outcome, lang, cleared, deps);
}

/** Answers a website sign-in start or callback. */
export async function handleWebSignIn(request: Request, env: WebEnv, deps: WebSignInDeps): Promise<Response> {
  const route = ROUTE.exec(new URL(request.url).pathname);
  const provider = route?.[1] as Provider | undefined;
  const secret = env.BETTER_AUTH_SECRET;
  if (provider === undefined || secret === undefined || secret === '' || !offeredProviders(env).includes(provider)) return notFound();
  return route?.[2] === undefined ? startSignIn(request, env, deps, provider, secret) : finishSignIn(request, env, deps, provider, secret);
}
