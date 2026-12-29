/**
 * The sign-up switch (shyden-labs/ShyTalk#314; Shyden 2026-11-27, "Setting in GitHub"): each environment's
 * SIGNUPS_OPEN var, set at deploy from that GitHub environment's variable. Only exactly `true` opens organic
 * sign-ups; anything else, unset included, keeps them closed.
 */
import { json } from '../http.ts';
import { secondsToReset } from './busy.ts';

export interface SignUpsEnv {
  SIGNUPS_OPEN?: string | undefined;
}

export const signUpsOpen = (env: SignUpsEnv): boolean => env.SIGNUPS_OPEN === 'true';

/** What a sign-up attempt answers while sign-ups are closed. */
export const SIGN_UPS_CLOSED = { error: 'sign_ups_closed' } as const;

/** What a sign-up attempt answers while ShyTalk is busy: new sign-ups pause until 00:00 UTC (shyden-labs/ShyTalk#428). */
export const SIGN_UPS_BUSY = { error: 'busy' } as const;

/** The busy answer: 503 with `Retry-After` at the next 00:00 UTC, when the free daily limits reset (RFC 9110 section 15.6.4). */
export function busyAnswer(now: Date): Response {
  const answer = json(503, SIGN_UPS_BUSY);
  answer.headers.set('retry-after', String(secondsToReset(now)));
  return answer;
}
