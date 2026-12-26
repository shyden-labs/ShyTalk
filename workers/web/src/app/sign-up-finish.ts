/**
 * Finishing a sign-up with no second step (shyden-labs/ShyTalk#677 AC7; Shyden 2026-12-26: a passkey or an
 * authenticator is offered at sign-up, never required): `POST /api/app/sign-up/finish {signUpToken}` spends #133's
 * sign-up token, makes the member and starts their session, answering `{token, userId}`. A member adds a second step
 * later from the account page.
 */
import type { ShyTalkAuth } from '../auth/better-auth.ts';
import { json } from '../http.ts';
import { startSession, withSession } from './code-sign-in.ts';
import { objectBody } from './email-routes.ts';
import { memberStatements, spendSetupToken } from './finish-setup.ts';
import { appSession } from './session.ts';
import { setupIdentity, type SetupDeps } from './setup-identity.ts';
import type { ReadyEnv } from './wiring.ts';

const refused = (): Response => json(401, { error: 'sign_in_refused' });

export async function handleSignUpFinish(request: Request, env: ReadyEnv, auth: ShyTalkAuth, deps: SetupDeps): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } });
  const body = await objectBody(request);
  const given = body?.['signUpToken'];
  const token = typeof given === 'string' && given !== '' ? given : null;
  // Who is finishing: refusals (closed sign-ups, a signed-in caller, a dead token) answer as every setup's do.
  const identity = await setupIdentity(env, await appSession(request, auth), token, deps);
  if (identity instanceof Response) return identity;
  if (identity.kind !== 'sign-up') return refused();

  const now = deps.now();
  if (!(await spendSetupToken(env, identity.tokenHash, now))) return refused();
  try {
    await env.DB.batch(memberStatements(env, identity, now));
  } catch {
    return json(500, { error: 'setup_failed' });
  }
  const started = await startSession(env, auth, identity.userId, { method: 'email', via: 'sign-up' });
  if (started instanceof Response) return started;
  return withSession(auth, started.token, { token: started.token, userId: identity.userId });
}
