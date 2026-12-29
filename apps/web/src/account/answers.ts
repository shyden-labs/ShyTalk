/**
 * What the sign-up and recovery pages say for each API answer (plan 6 Task 6,
 * shyden-labs/ShyTalk#133). A start reads as the closed-testing form's
 * `applyMessage`; only a 200 may say a code was accepted or a recovery
 * cancelled, and anything unexpected reads as a failure.
 */
import { applyMessage, type ApplyMessage } from '../closed-testing/answers.ts';

export type VerifyMessage = 'confirmed' | 'invalid' | 'codeRefused' | 'tooMany' | 'failed';

export function verifyMessage(status: number): VerifyMessage {
  if (status === 200) return 'confirmed';
  if (status === 400) return 'invalid';
  if (status === 401) return 'codeRefused';
  if (status === 429) return 'tooMany';
  return 'failed';
}

export function cancelMessage(status: number): 'cancelled' | 'failed' {
  return status === 200 ? 'cancelled' : 'failed';
}

/**
 * A sign-in's answer (plan 7 Task 7, #134): null goes on to the account page; every refusal reads the same, but a
 * member a ShyDesk suspension or ban blocks is told so (#343).
 */
export function signInMessage(status: number): 'tooMany' | 'signInRefused' | 'memberBlocked' | 'failed' | null {
  if (status === 200) return null;
  if (status === 429) return 'tooMany';
  if (status === 403) return 'memberBlocked';
  if (status === 400 || status === 401) return 'signInRefused';
  return 'failed';
}

/** Removing a way to sign in: null when removed; the last one stays. */
export function removeMessage(status: number): 'lastMethod' | 'failed' | null {
  if (status === 200) return null;
  return status === 409 ? 'lastMethod' : 'failed';
}

/** The authenticator link's secret, shown as groups of four for typing into an app by hand. */
export function setupKey(uri: string): string {
  const secret = new URL(uri).searchParams.get('secret') ?? '';
  return (secret.match(/.{1,4}/g) ?? []).join(' ');
}

/** Whether someone is signed in, from the account's methods answer (#213): only a 401 lets the sign-up and recovery forms show. */
export function sessionState(status: number): 'signedIn' | 'signedOut' | 'failed' {
  if (status === 200) return 'signedIn';
  return status === 401 ? 'signedOut' : 'failed';
}

/** What the sign-up and recovery pages say for an email/start answer: a 403 means new sign-ups are closed (#314). */
export function startMessage(status: number): ApplyMessage | 'signUpsClosed' | 'termsChanged' | 'busy' {
  // 409: the terms changed since the page opened (shyden-labs/ShyTalk#142); the member reloads to read them.
  if (status === 409) return 'termsChanged';
  // 503: ShyTalk is busy, so new sign-ups pause until 00:00 UTC (shyden-labs/ShyTalk#428).
  if (status === 503) return 'busy';
  return status === 403 ? 'signUpsClosed' : applyMessage(status);
}
