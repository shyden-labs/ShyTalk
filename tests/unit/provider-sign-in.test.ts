import { describe, expect, it } from 'vitest';
import {
  appleCancelled,
  appleLocale,
  googleLocale,
  newNonce,
  nextStep,
  providerBody,
} from '../../apps/web/src/account/provider-sign-in.ts';
import { t, type Locale } from '../../apps/web/src/i18n/t.ts';

/**
 * What the sign-in page does with each answer to a Google or Apple sign-in (shyden-labs/ShyTalk#712): the account
 * page, the second step, the join notice for a newcomer, or one of the page's existing lines.
 */

describe('nextStep', () => {
  it('a 200 with a token goes on to the account page', () => {
    expect(nextStep({ status: 200, body: { token: 't', userId: 'u' } }, false)).toEqual({ kind: 'account' });
  });

  it('a 200 with a second step asks for it with its challenge and methods', () => {
    const body = { secondStep: { challenge: 'c1', methods: ['totp', 'passkey'] } };
    expect(nextStep({ status: 200, body }, false)).toEqual({ kind: 'secondStep', challenge: 'c1', methods: ['totp', 'passkey'] });
  });

  it('a 200 with a malformed second step reads as a failure', () => {
    expect(nextStep({ status: 200, body: { secondStep: { challenge: 1, methods: 'totp' } } }, false)).toEqual({
      kind: 'say',
      line: 'failed',
    });
  });

  it('a 200 with a second step naming a method that is not text reads as a failure', () => {
    expect(nextStep({ status: 200, body: { secondStep: { challenge: 'c1', methods: ['totp', 7] } } }, false)).toEqual({
      kind: 'say',
      line: 'failed',
    });
  });

  it('a 200 with neither a token nor a second step reads as a failure', () => {
    expect(nextStep({ status: 200, body: null }, false)).toEqual({ kind: 'say', line: 'failed' });
  });

  it('a 401 no_account before terms were sent asks the newcomer to join', () => {
    expect(nextStep({ status: 401, body: { error: 'no_account' } }, false)).toEqual({ kind: 'join' });
  });

  it('a 401 no_account after terms were sent reads as a failure', () => {
    expect(nextStep({ status: 401, body: { error: 'no_account' } }, true)).toEqual({ kind: 'say', line: 'failed' });
  });

  it('any other 401 is a refused sign-in', () => {
    expect(nextStep({ status: 401, body: { error: 'sign_in_refused' } }, false)).toEqual({ kind: 'say', line: 'signInRefused' });
  });

  it('a 403 member_blocked tells the member they are blocked', () => {
    expect(nextStep({ status: 403, body: { error: 'member_blocked' } }, false)).toEqual({ kind: 'say', line: 'memberBlocked' });
  });

  it('a 403 sign_ups_closed says sign-ups are closed', () => {
    expect(nextStep({ status: 403, body: { error: 'sign_ups_closed' } }, true)).toEqual({ kind: 'say', line: 'signUpsClosed' });
  });

  it('a 409 says the terms changed', () => {
    expect(nextStep({ status: 409, body: { error: 'terms_changed' } }, true)).toEqual({ kind: 'say', line: 'termsChanged' });
  });

  it('a 429 says to slow down', () => {
    expect(nextStep({ status: 429, body: { error: 'slow_down' } }, false)).toEqual({ kind: 'say', line: 'tooMany' });
  });

  it.each([400, 500, 503, 0])('a %i reads as a failure', (status) => {
    expect(nextStep({ status, body: null }, false)).toEqual({ kind: 'say', line: 'failed' });
  });
});

describe('providerBody', () => {
  it('Google without terms sends the token and language only', () => {
    expect(providerBody('google', 'tok', null, null, 'th')).toEqual({ idToken: 'tok', locale: 'th' });
  });

  it('Google never sends a nonce, even when given one', () => {
    expect(providerBody('google', 'tok', 'n1', null, 'en')).toEqual({ idToken: 'tok', locale: 'en' });
  });

  it('Google with terms adds them', () => {
    expect(providerBody('google', 'tok', null, '2026-12-01', 'en')).toEqual({ idToken: 'tok', terms: '2026-12-01', locale: 'en' });
  });

  it('Apple without terms sends the token, nonce and language', () => {
    expect(providerBody('apple', 'tok', 'n1', null, 'vi')).toEqual({ idToken: 'tok', nonce: 'n1', locale: 'vi' });
  });

  it('Apple with terms adds them', () => {
    expect(providerBody('apple', 'tok', 'n1', '2026-12-01', 'zh')).toEqual({
      idToken: 'tok',
      nonce: 'n1',
      terms: '2026-12-01',
      locale: 'zh',
    });
  });
});

describe('newNonce', () => {
  it('is 32 random bytes in base64url', () => {
    expect(newNonce()).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  });

  it('differs each time', () => {
    expect(newNonce()).not.toBe(newNonce());
  });
});

describe('the vendors name each language their own way', () => {
  it.each([
    ['en', 'en', 'en_US'],
    ['id', 'id', 'id_ID'],
    ['th', 'th', 'th_TH'],
    ['vi', 'vi', 'vi_VN'],
    ['zh', 'zh-CN', 'zh_CN'],
  ] as const)('%s is %s to Google and %s to Apple', (locale, google, apple) => {
    expect(googleLocale(locale)).toBe(google);
    expect(appleLocale(locale)).toBe(apple);
  });
});

describe('appleCancelled', () => {
  it('is true for the member pressing Cancel in Apple’s window', () => {
    expect(appleCancelled({ error: 'user_cancelled_authorize' })).toBe(true);
  });

  it('is true for the member closing Apple’s window', () => {
    expect(appleCancelled({ error: 'popup_closed_by_user' })).toBe(true);
  });

  it.each([[{ error: 'popup_blocked_by_browser' }], [new Error('x')], [null], ['user_cancelled_authorize']])('is false for %o', (error) => {
    expect(appleCancelled(error)).toBe(false);
  });
});

/**
 * Apple's own title for its sign-in button in each language, as Apple's script draws it
 * (appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/<locale>/appleid.auth.js, read 29 Dec 2026): a custom button
 * uses only Apple's titles (Human Interface Guidelines, Sign in with Apple).
 */
const APPLE_TITLES: Readonly<Record<Locale, string>> = {
  en: 'Sign in with Apple',
  id: 'Masuk dengan Apple',
  th: 'ลงชื่อเข้าด้วย Apple',
  vi: 'Đăng nhập bằng Apple',
  zh: '通过 Apple 登录',
};

describe("the Sign in with Apple button's title", () => {
  it.each(Object.entries(APPLE_TITLES))("in %s is Apple's own", (locale, title) => {
    expect(t(locale as Locale, 'account.signInWithApple')).toBe(title);
  });
});
