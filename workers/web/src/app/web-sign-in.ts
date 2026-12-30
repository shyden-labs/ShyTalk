import type { WebEnv } from '../web.ts';
import type { Credentials, Provider, ProviderOutcome } from './sign-in.ts';

/**
 * The website's Google and Apple sign-in (shyden-labs/ShyTalk#712): a start that sends the visitor to the vendor and a
 * callback that turns the vendor's code into a session, a second step or a refusal, each answered as a redirect.
 * Interfaces only for now: the integration tests are read red on CI before the routes are written (the plan's order).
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

/** Whether `pathname` is one of the website sign-in routes: `/api/web/sign-in/{google,apple}` and their `/callback`. */
export const isWebSignIn: (pathname: string) => boolean = () => {
  throw new Error('not built yet (shyden-labs/ShyTalk#712)');
};

/** Answers a website sign-in start or callback. */
export const handleWebSignIn: (request: Request, env: WebEnv, deps: WebSignInDeps) => Promise<Response> = () =>
  Promise.reject(new Error('not built yet (shyden-labs/ShyTalk#712)'));
