import type { Locale } from '../../../../apps/web/src/i18n/t.ts';
import type { Provider } from './sign-in.ts';

/**
 * The OpenID Connect steps of the website's Google and Apple sign-in (shyden-labs/ShyTalk#712): which providers this
 * environment offers, the vendor's authorize address, Apple's client secret, the code exchange and the signed cookie
 * that carries the start's state to the callback. Pure: every outside effect is passed in.
 * Interfaces only for now: the unit tests are read red before the code is written (the plan's order).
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

const notBuilt = (): never => {
  throw new Error('not built yet (shyden-labs/ShyTalk#712)');
};

/** The providers this environment holds every id and secret for. */
export const offeredProviders: (env: WebProviderEnv) => Provider[] = notBuilt;

/** The S256 code challenge of a PKCE verifier (RFC 7636 §4.2). */
export const codeChallengeOf: (verifier: string) => Promise<string> = () =>
  Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));

/** The vendor's authorize address for this start. */
export const authorizeUrl: (provider: Provider, params: AuthorizeParams) => string = notBuilt;

/** Apple's client secret: an ES256 JWT signed with the Sign in with Apple key, alive for 5 minutes. */
export const appleClientSecret: (params: AppleSecretParams) => Promise<string> = () =>
  Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));

/** Exchanges the vendor's code for its ID token; `failed` on any refusal or after 10 seconds. */
export const exchangeCode: (
  provider: Provider,
  params: ExchangeParams,
  env: WebProviderEnv,
  deps: ExchangeDeps,
) => Promise<{ idToken: string } | 'failed'> = () => Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));

/** Seals `value` for the cookie: its JSON and an HMAC-SHA-512, each base64url. */
export const sealSignIn: (value: SignInState, secret: string) => Promise<string> = () =>
  Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));

/** The sealed state; null when it is missing, its seal is wrong or it has expired. */
export const openSignIn: (cookie: string | null, secret: string, now: number) => Promise<SignInState | null> = () =>
  Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));
