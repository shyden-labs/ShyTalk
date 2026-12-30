import { parseCookies } from 'better-call';
import { LOCALES, type Locale } from '../../../../apps/web/src/i18n/t.ts';
import { LEGAL_VERSION } from '../../../../apps/web/src/legal/legal.ts';
import { sha256Hex } from '../auth/id-token.ts';
import {
  authorizeUrl,
  base64url,
  exchangeCode,
  openSignIn,
  providerSettings,
  s256Challenge,
  sealSignIn,
  SIGN_IN_COOKIE,
  type ProviderSettings,
  type SignInState,
  type WebProviderEnv,
} from './oidc.ts';
import { secondStepCookie } from './second-step.ts';
import type { Credentials, Provider, ProviderOutcome } from './sign-in.ts';

/** What the website's sign-in routes read from the Worker's settings (shyden-labs/ShyTalk#712). */
export interface WebSignInEnv extends WebProviderEnv {
  BETTER_AUTH_SECRET: string;
}

/** Every outside effect the routes use, passed in. */
export interface WebSignInDeps {
  fetch: typeof fetch;
  now: () => number;
  random: (n: number) => Uint8Array;
  /** `signInAllowed` for this request, as the app's route counts it. */
  allowed: () => Promise<boolean>;
  /** The one sign-in decision, `decideProviderSignIn`, with its settings and Better Auth bound. */
  decide: (provider: Provider, given: Credentials) => Promise<ProviderOutcome>;
  /** Better Auth's signed session cookie for a session token. */
  sessionCookie: (token: string) => Promise<string>;
}

const PREFIX = '/api/web/sign-in/';
/** The sign-in cookie lives as long as a visitor may take at the provider: ten minutes. */
const SIGN_IN_TTL_MS = 600_000;
/** How each provider's cancel button comes back: Google's OAuth error, Apple's own. */
const CANCELLED = new Set(['access_denied', 'user_cancelled_authorize']);

export const isWebSignIn = (pathname: string): boolean => pathname.startsWith(PREFIX);

const isProvider = (name: string | undefined): name is Provider => name === 'google' || name === 'apple';
const localeOf = (lang: string | null): Locale => LOCALES.find((locale) => locale === lang) ?? 'en';
/** A page's path in a language: English pages sit at the root. */
const pageIn = (lang: Locale, page: string): string => `${lang === 'en' ? '' : `/${lang}`}/${page}/`;
const randomText = (deps: WebSignInDeps): string => base64url(deps.random(32));

/**
 * Apple answers by a cross-site form post, so its cookie must be `SameSite=None` to come back; Google returns by a
 * top-level GET, which `Lax` lets through.
 */
const signInCookie = (provider: Provider, value: string, maxAge: number): string =>
  `${SIGN_IN_COOKIE}=${value}; HttpOnly; Secure; Path=/; SameSite=${provider === 'apple' ? 'None' : 'Lax'}; Max-Age=${String(maxAge)}`;

const redirect = (location: string, cookies: string[] = []): Response => {
  const headers = new Headers({ location, 'cache-control': 'no-store' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(null, { status: 303, headers });
};

const notFound = (): Response => new Response(null, { status: 404 });
const methodNotAllowed = (allow: string): Response => new Response(null, { status: 405, headers: { allow } });

/** Compares two strings in time that does not depend on where they differ. */
function sameText(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new DataView(new TextEncoder().encode(b).buffer);
  if (left.length !== right.byteLength) return false;
  let difference = 0;
  for (const [i, byte] of left.entries()) difference |= byte ^ right.getUint8(i);
  return difference === 0;
}

/**
 * The website's Google and Apple redirect sign-in (shyden-labs/ShyTalk#712): `/api/web/sign-in/<provider>` starts it,
 * `/api/web/sign-in/<provider>/callback` is where the provider sends the visitor back. A provider this environment
 * does not offer is not found.
 */
export async function handleWebSignIn(request: Request, env: WebSignInEnv, deps: WebSignInDeps): Promise<Response> {
  const url = new URL(request.url);
  const [name, step, ...rest] = url.pathname.slice(PREFIX.length).split('/');
  const settings = isProvider(name) && rest.length === 0 ? providerSettings(name, env) : null;
  if (settings === null) return notFound();
  const redirectUri = `${url.origin}${PREFIX}${settings.provider}/callback`;
  if (step === undefined) return start(request, url, settings, redirectUri, env, deps);
  if (step === 'callback') return finish(request, url, settings.provider, redirectUri, env, deps);
  return notFound();
}

async function start(
  request: Request,
  url: URL,
  settings: ProviderSettings,
  redirectUri: string,
  env: WebSignInEnv,
  deps: WebSignInDeps,
): Promise<Response> {
  if (request.method !== 'GET') return methodNotAllowed('GET');
  const { provider } = settings;
  const lang = localeOf(url.searchParams.get('lang'));
  const terms = url.searchParams.get('terms');
  if (terms !== null && terms !== LEGAL_VERSION) return redirect(`${pageIn(lang, 'sign-in')}?error=terms_changed`);
  const state = randomText(deps);
  const nonce = randomText(deps);
  let verifier: string | undefined;
  let location: string;
  if (settings.provider === 'google') {
    verifier = randomText(deps);
    const codeChallenge = await s256Challenge(verifier);
    location = authorizeUrl('google', { clientId: settings.clientId, redirectUri, state, nonce, codeChallenge, lang });
  } else {
    location = authorizeUrl('apple', { clientId: settings.servicesId, redirectUri, state, nonce: await sha256Hex(nonce), lang });
  }
  const value: SignInState = {
    provider,
    state,
    nonce,
    ...(verifier === undefined ? {} : { verifier }),
    lang,
    terms,
    expires: deps.now() + SIGN_IN_TTL_MS,
  };
  const sealed = await sealSignIn(value, env.BETTER_AUTH_SECRET);
  return redirect(location, [signInCookie(provider, sealed, SIGN_IN_TTL_MS / 1000)]);
}

async function finish(
  request: Request,
  url: URL,
  provider: Provider,
  redirectUri: string,
  env: WebSignInEnv,
  deps: WebSignInDeps,
): Promise<Response> {
  const method = provider === 'apple' ? 'POST' : 'GET';
  if (request.method !== method) return methodNotAllowed(method);
  const fields = method === 'POST' ? new URLSearchParams(await request.text()) : url.searchParams;
  const carried = parseCookies(request.headers.get('cookie') ?? '').get(SIGN_IN_COOKIE) ?? null;
  const opened = await openSignIn(carried, env.BETTER_AUTH_SECRET, deps.now());
  const lang = opened?.lang ?? 'en';
  const spent = signInCookie(provider, '', 0);
  const back = (error?: string): Response => redirect(`${pageIn(lang, 'sign-in')}${error === undefined ? '' : `?error=${error}`}`, [spent]);

  if (opened?.provider !== provider || !sameText(fields.get('state') ?? '', opened.state)) return back('failed');
  const error = fields.get('error');
  if (error !== null) return CANCELLED.has(error) ? back() : back('failed');
  const code = fields.get('code');
  if (code === null || code === '') return back('failed');
  if (!(await deps.allowed())) return back('slow_down');
  const exchanged = await exchangeCode(
    provider,
    { code, redirectUri, ...(opened.verifier === undefined ? {} : { verifier: opened.verifier }) },
    env,
    deps,
  );
  if (exchanged === 'failed') return back('failed');
  const outcome = await deps.decide(provider, {
    idToken: exchanged.idToken,
    nonce: opened.nonce,
    terms: opened.terms,
    locale: opened.lang,
  });
  if (outcome.kind === 'refused') return back(outcome.error);
  if (outcome.kind === 'secondStep') {
    return redirect(`${pageIn(lang, 'sign-in')}#second-step&methods=${outcome.methods.join(',')}`, [
      spent,
      secondStepCookie(outcome.challenge),
    ]);
  }
  return redirect(pageIn(lang, 'account'), [spent, await deps.sessionCookie(outcome.token)]);
}
