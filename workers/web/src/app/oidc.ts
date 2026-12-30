import { base64url, importPKCS8, SignJWT } from 'jose';
import { LOCALES, type Locale } from '../../../../apps/web/src/i18n/t.ts';
import type { Provider } from './sign-in.ts';

/**
 * The OpenID Connect steps of the website's Google and Apple sign-in (shyden-labs/ShyTalk#712): which providers this
 * environment offers, the vendor's authorize address, Apple's client secret, the code exchange and the signed cookie
 * that carries the start's state to the callback. Pure: every outside effect is passed in.
 */
export interface WebProviderEnv {
  WEB_GOOGLE_CLIENT_ID?: string;
  GOOGLE_WEB_CLIENT_SECRET?: string;
  WEB_APPLE_SERVICES_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_WEB_KEY_ID?: string;
  /** Apple's Sign in with Apple key, a P-256 private key in PKCS #8 PEM. */
  APPLE_WEB_KEY?: string;
}

/** What the start hands the callback, sealed in `SIGN_IN_COOKIE`. */
export interface SignInState {
  provider: Provider;
  state: string;
  /** The raw nonce: Google is sent it as it is, Apple its SHA-256 (hex). */
  nonce: string;
  /** Google's PKCE verifier (RFC 7636); Apple takes none. */
  verifier?: string;
  lang: Locale;
  terms: string | null;
  /** Milliseconds since the epoch after which the cookie is refused. */
  expires: number;
}

export interface AuthorizeParams {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge?: string;
  lang: Locale;
}

export interface AppleSecretParams {
  teamId: string;
  keyId: string;
  servicesId: string;
  pkcs8Pem: string;
  /** Milliseconds since the epoch. */
  now: number;
}

export interface ExchangeParams {
  code: string;
  redirectUri: string;
  verifier?: string;
}

export interface ExchangeDeps {
  fetch: typeof fetch;
  now: () => number;
}

export const SIGN_IN_COOKIE = '__Host-shytalk-sign-in';

const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const APPLE_AUTHORIZE = 'https://appleid.apple.com/auth/authorize';
const APPLE_TOKEN = 'https://appleid.apple.com/auth/token';
const APPLE_AUDIENCE = 'https://appleid.apple.com';
/** Apple's client secret lives 5 minutes: one is made per exchange. */
const APPLE_SECRET_SECONDS = 300;
/** How long a vendor may take to answer the code exchange. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** The HKDF label that keeps this cookie's key apart from Better Auth's own use of the secret. */
const SEAL_LABEL = 'shytalk-web-sign-in';

const encoder = new TextEncoder();
const filled = (value: string | undefined): value is string => typeof value === 'string' && value !== '';

/** The providers this environment holds every id and secret for. */
export function offeredProviders(env: WebProviderEnv): Provider[] {
  const offered: Provider[] = [];
  if (filled(env.WEB_GOOGLE_CLIENT_ID) && filled(env.GOOGLE_WEB_CLIENT_SECRET)) offered.push('google');
  if ([env.WEB_APPLE_SERVICES_ID, env.APPLE_TEAM_ID, env.APPLE_WEB_KEY_ID, env.APPLE_WEB_KEY].every(filled)) offered.push('apple');
  return offered;
}

/** The S256 code challenge of a PKCE verifier (RFC 7636 §4.2). */
export async function codeChallengeOf(verifier: string): Promise<string> {
  return base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

/** The vendor's authorize address for this start. */
export function authorizeUrl(provider: Provider, params: AuthorizeParams): string {
  const google = provider === 'google';
  const url = new URL(google ? GOOGLE_AUTHORIZE : APPLE_AUTHORIZE);
  const query = url.searchParams;
  query.set('client_id', params.clientId);
  query.set('redirect_uri', params.redirectUri);
  query.set('response_type', 'code');
  if (google) {
    query.set('scope', 'openid email profile');
  } else {
    // Asking Apple for any scope makes form_post the required response mode.
    query.set('response_mode', 'form_post');
    query.set('scope', 'email');
  }
  query.set('state', params.state);
  query.set('nonce', params.nonce);
  if (google) {
    if (params.codeChallenge !== undefined) {
      query.set('code_challenge', params.codeChallenge);
      query.set('code_challenge_method', 'S256');
    }
    query.set('hl', params.lang);
  }
  return url.toString();
}

/** Apple's client secret: an ES256 JWT signed with the Sign in with Apple key, alive for 5 minutes. */
export async function appleClientSecret(params: AppleSecretParams): Promise<string> {
  const key = await importPKCS8(params.pkcs8Pem, 'ES256');
  const iat = Math.floor(params.now / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: params.keyId })
    .setIssuer(params.teamId)
    .setIssuedAt(iat)
    .setExpirationTime(iat + APPLE_SECRET_SECONDS)
    .setAudience(APPLE_AUDIENCE)
    .setSubject(params.servicesId)
    .sign(key);
}

/** The token endpoint's form for this provider, or null when the environment lacks what it needs. */
async function exchangeForm(
  provider: Provider,
  params: ExchangeParams,
  env: WebProviderEnv,
  now: number,
): Promise<{ url: string; form: URLSearchParams } | null> {
  const form = new URLSearchParams({ grant_type: 'authorization_code', code: params.code, redirect_uri: params.redirectUri });
  if (provider === 'google') {
    if (!filled(env.WEB_GOOGLE_CLIENT_ID) || !filled(env.GOOGLE_WEB_CLIENT_SECRET)) return null;
    form.set('client_id', env.WEB_GOOGLE_CLIENT_ID);
    form.set('client_secret', env.GOOGLE_WEB_CLIENT_SECRET);
    if (params.verifier !== undefined) form.set('code_verifier', params.verifier);
    return { url: GOOGLE_TOKEN, form };
  }
  const { WEB_APPLE_SERVICES_ID: servicesId, APPLE_TEAM_ID: teamId, APPLE_WEB_KEY_ID: keyId, APPLE_WEB_KEY: pkcs8Pem } = env;
  if (!filled(servicesId) || !filled(teamId) || !filled(keyId) || !filled(pkcs8Pem)) return null;
  form.set('client_id', servicesId);
  form.set('client_secret', await appleClientSecret({ teamId, keyId, servicesId, pkcs8Pem, now }));
  return { url: APPLE_TOKEN, form };
}

/** Exchanges the vendor's code for its ID token; `failed` on any refusal or after 10 seconds. */
export async function exchangeCode(
  provider: Provider,
  params: ExchangeParams,
  env: WebProviderEnv,
  deps: ExchangeDeps,
): Promise<{ idToken: string } | 'failed'> {
  // AbortController and a timer cleared in finally, not AbortSignal.timeout, so fake timers can drive it.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, EXCHANGE_TIMEOUT_MS);
  try {
    const request = await exchangeForm(provider, params, env, deps.now());
    if (request === null) return 'failed';
    const answer = await deps.fetch(request.url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: request.form,
      signal: controller.signal,
    });
    if (answer.status !== 200) return 'failed';
    const body: unknown = await answer.json();
    const idToken = typeof body === 'object' && body !== null ? (body as { id_token?: unknown }).id_token : undefined;
    return typeof idToken === 'string' ? { idToken } : 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

/** The HMAC-SHA-512 key for the cookie, derived from the auth secret by HKDF-SHA-256 under this cookie's label. */
async function sealKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode(SEAL_LABEL) },
    base,
    { name: 'HMAC', hash: 'SHA-512', length: 512 },
    false,
    ['sign', 'verify'],
  );
}

/** Seals `value` for the cookie: its JSON and an HMAC-SHA-512, each base64url. */
export async function sealSignIn(value: SignInState, secret: string): Promise<string> {
  const body = base64url.encode(JSON.stringify(value));
  const seal = new Uint8Array(await crypto.subtle.sign('HMAC', await sealKey(secret), encoder.encode(body)));
  return `${body}.${base64url.encode(seal)}`;
}

const isLocale = (value: unknown): value is Locale => (LOCALES as readonly unknown[]).includes(value);
const isOptionalString = (value: unknown): boolean => value === undefined || typeof value === 'string';

/** Whether a parsed cookie body has the shape `sealSignIn` gave it. */
function isSignInState(value: unknown): value is SignInState {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    (v['provider'] === 'google' || v['provider'] === 'apple') &&
    typeof v['state'] === 'string' &&
    typeof v['nonce'] === 'string' &&
    isOptionalString(v['verifier']) &&
    isLocale(v['lang']) &&
    (v['terms'] === null || typeof v['terms'] === 'string') &&
    typeof v['expires'] === 'number'
  );
}

/** The sealed state; null when it is missing, its seal is wrong or it has expired. */
export async function openSignIn(cookie: string | null, secret: string, now: number): Promise<SignInState | null> {
  const parts = (cookie ?? '').split('.');
  if (parts.length !== 2) return null;
  const [body = '', seal = ''] = parts;
  try {
    // crypto.subtle.verify compares in constant time.
    const sound = await crypto.subtle.verify('HMAC', await sealKey(secret), new Uint8Array(base64url.decode(seal)), encoder.encode(body));
    if (!sound) return null;
    const value: unknown = JSON.parse(new TextDecoder().decode(base64url.decode(body)));
    return isSignInState(value) && value.expires > now ? value : null;
  } catch {
    return null;
  }
}
