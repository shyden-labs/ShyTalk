/** Scratch stub for the red run of shyden-labs/ShyTalk#677's sign-up/finish integration test: not yet built. */
import type { ShyTalkAuth } from '../auth/better-auth.ts';
import type { SetupDeps } from './setup-identity.ts';
import type { ReadyEnv } from './wiring.ts';

export function handleSignUpFinish(...given: [Request, ReadyEnv, ShyTalkAuth, SetupDeps]): Promise<Response> {
  return Promise.resolve(new Response(`not built: ${String(given.length)} arguments`, { status: 501 }));
}
