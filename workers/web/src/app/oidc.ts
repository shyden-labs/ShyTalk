import type { Locale } from '../../../../apps/web/src/i18n/t.ts';
import type { Provider } from './sign-in.ts';

/** The website's Google and Apple settings (shyden-labs/ShyTalk#712): ids are public vars, secrets are Worker secrets. */
export interface WebProviderEnv {
  WEB_GOOGLE_CLIENT_ID?: string;
  GOOGLE_WEB_CLIENT_SECRET?: string;
  WEB_APPLE_SERVICES_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_WEB_KEY_ID?: string;
  APPLE_WEB_KEY?: string;
}

/** What the sign-in cookie carries from the start to the return. */
export interface SignInState {
  provider: Provider;
  state: string;
  nonce: string;
  verifier?: string;
  lang: Locale;
  terms: string | null;
  expires: number;
}

export const SIGN_IN_COOKIE = '__Host-shytalk-sign-in';

const GOOGLE_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const APPLE_AUTHORIZE = 'https://appleid.apple.com/auth/authorize';
const APPLE_TOKEN = 'https://appleid.apple.com/auth/token';
const APPLE_AUDIENCE = 'https://appleid.apple.com';
/** A fresh Apple client secret per exchange lives 5 minutes (Apple allows up to six months). */
const APPLE_SECRET_SECONDS = 300;
/** How long a token endpoint has to answer before the sign-in is failed. */
const EXCHANGE_TIMEOUT_MS = 10_000;
/** The label that keeps the cookie's key apart from Better Auth's own use of the same secret. */
const COOKIE_KEY_LABEL = 'shytalk-web-sign-in';

const encoder = new TextEncoder();
const present = (value: string | undefined): value is string => value !== undefined && value !== '';

export const base64url = (bytes: Uint8Array): string => bytes.toBase64({ alphabet: 'base64url', omitPadding: true });

/** The bytes of unpadded base64url text, or null when it is not that (an incomplete last group included). */
const fromBase64url = (text: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[\w-]+$/.test(text)) return null;
  try {
    return Uint8Array.fromBase64(text, { alphabet: 'base64url' });
  } catch {
    return null;
  }
};

const base64urlJson = (value: unknown): string => base64url(encoder.encode(JSON.stringify(value)));

/** A provider's settings, once every id and secret it uses is set. */
export type ProviderSettings =
  | { provider: 'google'; clientId: string; clientSecret: string }
  | { provider: 'apple'; servicesId: string; teamId: string; keyId: string; key: string };

/** The settings this environment has for a provider, or null when any it needs is missing. */
export function providerSettings(provider: Provider, env: WebProviderEnv): ProviderSettings | null {
  if (provider === 'google') {
    const { WEB_GOOGLE_CLIENT_ID: clientId, GOOGLE_WEB_CLIENT_SECRET: clientSecret } = env;
    return present(clientId) && present(clientSecret) ? { provider, clientId, clientSecret } : null;
  }
  const { WEB_APPLE_SERVICES_ID: servicesId, APPLE_TEAM_ID: teamId, APPLE_WEB_KEY_ID: keyId, APPLE_WEB_KEY: key } = env;
  return present(servicesId) && present(teamId) && present(keyId) && present(key) ? { provider, servicesId, teamId, keyId, key } : null;
}

/** The providers this environment can offer: each needs every id and secret it uses. */
export function offeredProviders(env: WebProviderEnv): Provider[] {
  return (['google', 'apple'] as const).filter((provider) => providerSettings(provider, env) !== null);
}

/** The link that sends the visitor to the provider. Apple asks for a scope, so it must answer by form post. */
export function authorizeUrl(
  provider: Provider,
  p: { clientId: string; redirectUri: string; state: string; nonce: string; codeChallenge?: string; lang: Locale },
): string {
  const common = { client_id: p.clientId, redirect_uri: p.redirectUri, response_type: 'code' };
  const query =
    provider === 'google'
      ? new URLSearchParams({
          ...common,
          scope: 'openid email profile',
          state: p.state,
          nonce: p.nonce,
          ...(p.codeChallenge === undefined ? {} : { code_challenge: p.codeChallenge, code_challenge_method: 'S256' }),
          hl: p.lang,
        })
      : new URLSearchParams({ ...common, response_mode: 'form_post', scope: 'email', state: p.state, nonce: p.nonce });
  return `${provider === 'google' ? GOOGLE_AUTHORIZE : APPLE_AUTHORIZE}?${query.toString()}`;
}

/** RFC 7636's S256 code challenge of a verifier. */
export async function s256Challenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))));
}

/** A PEM key's DER bytes; base64 decoding skips the line breaks. Throws when the key is not base64. */
const pemBody = (pem: string): Uint8Array<ArrayBuffer> => Uint8Array.fromBase64(pem.replaceAll(/-----(BEGIN|END) PRIVATE KEY-----/g, ''));

/** Apple's client secret: an ES256 JWT signed with the Sign in with Apple key, made fresh for each exchange. */
export async function appleClientSecret(p: {
  teamId: string;
  keyId: string;
  servicesId: string;
  pkcs8Pem: string;
  now: number;
}): Promise<string> {
  const iat = Math.floor(p.now / 1000);
  const signingInput = `${base64urlJson({ alg: 'ES256', kid: p.keyId })}.${base64urlJson({
    iss: p.teamId,
    iat,
    exp: iat + APPLE_SECRET_SECONDS,
    aud: APPLE_AUDIENCE,
    sub: p.servicesId,
  })}`;
  const key = await crypto.subtle.importKey('pkcs8', pemBody(p.pkcs8Pem), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(signingInput)));
  return `${signingInput}.${base64url(signature)}`;
}

async function tokenRequest(
  settings: ProviderSettings,
  p: { code: string; redirectUri: string; verifier?: string },
  now: number,
): Promise<{ url: string; form: Record<string, string> }> {
  const common = { grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri };
  if (settings.provider === 'google') {
    return {
      url: GOOGLE_TOKEN,
      form: {
        ...common,
        client_id: settings.clientId,
        client_secret: settings.clientSecret,
        ...(p.verifier === undefined ? {} : { code_verifier: p.verifier }),
      },
    };
  }
  const secret = await appleClientSecret({
    teamId: settings.teamId,
    keyId: settings.keyId,
    servicesId: settings.servicesId,
    pkcs8Pem: settings.key,
    now,
  });
  return { url: APPLE_TOKEN, form: { ...common, client_id: settings.servicesId, client_secret: secret } };
}

/**
 * Trades the provider's code for its ID token. Anything but a 200 with an `id_token` is `failed`, and so is no answer
 * in 10 seconds. The timeout is a cleared `setTimeout`, not `AbortSignal.timeout`, so it leaves no timer behind.
 */
export async function exchangeCode(
  provider: Provider,
  p: { code: string; redirectUri: string; verifier?: string },
  env: WebProviderEnv,
  deps: { fetch: typeof fetch; now: () => number },
): Promise<{ idToken: string } | 'failed'> {
  const settings = providerSettings(provider, env);
  if (settings === null) return 'failed';
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, EXCHANGE_TIMEOUT_MS);
  try {
    const { url, form } = await tokenRequest(settings, p, deps.now());
    const answer = await deps.fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams(form).toString(),
      signal: controller.signal,
    });
    if (answer.status !== 200) return 'failed';
    const body: unknown = await answer.json();
    const idToken = typeof body === 'object' && body !== null ? (body as { id_token?: unknown }).id_token : undefined;
    return typeof idToken === 'string' && idToken !== '' ? { idToken } : 'failed';
  } catch {
    return 'failed';
  } finally {
    clearTimeout(timer);
  }
}

async function cookieKey(secret: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: encoder.encode(COOKIE_KEY_LABEL) },
    base,
    { name: 'HMAC', hash: 'SHA-512', length: 512 },
    false,
    ['sign', 'verify'],
  );
}

/** The sign-in cookie's value: the state as base64url JSON, then its HMAC-SHA-512. */
export async function sealSignIn(value: SignInState, secret: string): Promise<string> {
  const body = base64urlJson(value);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', await cookieKey(secret), encoder.encode(body)));
  return `${body}.${base64url(mac)}`;
}

/** The state a sign-in cookie carries, or null when it is missing, not ours, altered or expired. */
export async function openSignIn(cookie: string | null, secret: string, now: number): Promise<SignInState | null> {
  const [body, signature, ...rest] = (cookie ?? '').split('.');
  if (body === undefined || signature === undefined || rest.length > 0) return null;
  const mac = fromBase64url(signature);
  const bytes = fromBase64url(body);
  if (mac === null || bytes === null || !(await crypto.subtle.verify('HMAC', await cookieKey(secret), mac, encoder.encode(body)))) {
    return null;
  }
  const state = JSON.parse(new TextDecoder().decode(bytes)) as SignInState;
  return state.expires > now ? state : null;
}
