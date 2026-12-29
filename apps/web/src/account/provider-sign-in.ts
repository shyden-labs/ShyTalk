/** What the sign-in page does with a Google or Apple answer (shyden-labs/ShyTalk#712): stubs until written. */
import type { Answer } from './api.ts';
import type { Locale } from '../i18n/t.ts';

export type Provider = 'google' | 'apple';

export type Next =
  | { kind: 'account' }
  | { kind: 'secondStep'; challenge: string; methods: string[] }
  | { kind: 'join' }
  | { kind: 'say'; line: 'signInRefused' | 'memberBlocked' | 'tooMany' | 'failed' | 'signUpsClosed' | 'termsChanged' }
  | { kind: 'quiet' };

export function providerBody(
  provider: Provider,
  idToken: string,
  nonce: string | null,
  terms: string | null,
  locale: Locale,
): Record<string, string> {
  return { provider, idToken, nonce: nonce ?? '', terms: terms ?? '', locale };
}

export function nextStep(answer: Answer, sentTerms: boolean): Next {
  return answer.status === 0 && sentTerms ? { kind: 'quiet' } : { kind: 'quiet' };
}

export function newNonce(): string {
  return '';
}

export function googleLocale(locale: Locale): 'en' | 'id' | 'th' | 'vi' | 'zh-CN' {
  return locale === 'zh' ? 'en' : 'en';
}

export function appleLocale(locale: Locale): 'en_US' | 'id_ID' | 'th_TH' | 'vi_VN' | 'zh_CN' {
  return locale === 'zh' ? 'en_US' : 'en_US';
}

export function appleCancelled(error: unknown): boolean {
  return error === undefined;
}
