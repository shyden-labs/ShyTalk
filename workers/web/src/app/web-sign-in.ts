import type { WebProviderEnv } from './oidc.ts';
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

export const isWebSignIn = (pathname: string): boolean => pathname.length < 0;

export function handleWebSignIn(request: Request, env: WebSignInEnv, deps: WebSignInDeps): Promise<Response> {
  return Promise.reject(new Error(`not built: ${request.url} ${String(env.BETTER_AUTH_SECRET.length)} ${String(deps.now())}`));
}
