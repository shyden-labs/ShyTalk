/**
 * What the sign-in page does with a Google or Apple sign-in (shyden-labs/ShyTalk#712): the body it sends to
 * `/api/app/sign-in/<provider>`, and the next step for each answer. The server does the work (`sign-in.ts`); the page
 * only goes on to the account page, asks for the second step (#677), shows the join notice to a newcomer, or says one
 * of the lines the sign-in and sign-up pages already have. Anything unexpected reads as a failure.
 */
import type { Answer } from './api.ts';
import type { Locale } from '../i18n/t.ts';

export type Provider = 'google' | 'apple';

export type Next =
  | { kind: 'account' }
  | { kind: 'secondStep'; challenge: string; methods: string[] }
  | { kind: 'join' }
  | { kind: 'say'; line: 'signInRefused' | 'memberBlocked' | 'tooMany' | 'failed' | 'signUpsClosed' | 'termsChanged' }
  /** The member closed the vendor's window: nothing is said. */
  | { kind: 'quiet' };

/** The sign-in body: Apple's carries the nonce its token was made for; `terms` only when the member accepted them. */
export function providerBody(
  provider: Provider,
  idToken: string,
  nonce: string | null,
  terms: string | null,
  locale: Locale,
): Record<string, string> {
  return {
    idToken,
    ...(provider === 'apple' && nonce !== null ? { nonce } : {}),
    ...(terms === null ? {} : { terms }),
    locale,
  };
}

const errorOf = (body: unknown): unknown => (body as { error?: unknown } | null)?.error;

/** A 200's next step: the second step when one is asked for, else the account page once a token came back. */
function signedIn(body: unknown): Next {
  const asked = (body as { secondStep?: { challenge?: unknown; methods?: unknown } } | null)?.secondStep;
  if (asked !== undefined) {
    const { challenge, methods } = asked;
    if (typeof challenge !== 'string' || !Array.isArray(methods) || !methods.every((each) => typeof each === 'string')) {
      return { kind: 'say', line: 'failed' };
    }
    return { kind: 'secondStep', challenge, methods };
  }
  return typeof (body as { token?: unknown } | null)?.token === 'string' ? { kind: 'account' } : { kind: 'say', line: 'failed' };
}

/**
 * The next step for an answer. A newcomer (`401 no_account`) is asked to join only when no terms were sent: after
 * they were, the server would have made the member, so the same answer means something went wrong.
 */
export function nextStep(answer: Answer, sentTerms: boolean): Next {
  const error = errorOf(answer.body);
  switch (answer.status) {
    case 200:
      return signedIn(answer.body);
    case 401:
      if (error === 'no_account') return sentTerms ? { kind: 'say', line: 'failed' } : { kind: 'join' };
      return { kind: 'say', line: 'signInRefused' };
    case 403:
      if (error === 'sign_ups_closed') return { kind: 'say', line: 'signUpsClosed' };
      return { kind: 'say', line: 'memberBlocked' };
    case 409:
      return { kind: 'say', line: 'termsChanged' };
    case 429:
      return { kind: 'say', line: 'tooMany' };
    default:
      return { kind: 'say', line: 'failed' };
  }
}

/** A fresh nonce for each Apple sign-in: 32 random bytes, base64url without padding. */
export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCodePoint(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '');
}

const GOOGLE_LOCALES = { en: 'en', id: 'id', th: 'th', vi: 'vi', zh: 'zh-CN' } as const;
const APPLE_LOCALES = { en: 'en_US', id: 'id_ID', th: 'th_TH', vi: 'vi_VN', zh: 'zh_CN' } as const;

/** The page's language as Google's button names it (`hl` and `locale`). */
export function googleLocale(locale: Locale): (typeof GOOGLE_LOCALES)[Locale] {
  return GOOGLE_LOCALES[locale];
}

/** The page's language as Apple's script path names it. */
export function appleLocale(locale: Locale): (typeof APPLE_LOCALES)[Locale] {
  return APPLE_LOCALES[locale];
}

/** Apple's answers when the member pressed Cancel in its window or closed the window. */
const APPLE_CANCELLED: ReadonlySet<unknown> = new Set(['user_cancelled_authorize', 'popup_closed_by_user']);

/** Whether Apple's sign-in was refused because the member cancelled or closed its window. */
export function appleCancelled(error: unknown): boolean {
  return typeof error === 'object' && error !== null && APPLE_CANCELLED.has((error as { error?: unknown }).error);
}
