import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { LOCALES, type Locale } from '../../apps/web/src/i18n/t.ts';

/**
 * No phone number and no text message, for signing in or for recovery (shyden-labs/ShyTalk#677 AC4; Shyden
 * 2026-12-26: sign-up and sign-in are Google, Apple and email only, no SMS): no sign-in or email line in any language
 * asks for one. "This phone", the device a passkey or authenticator lives on, is not a phone number.
 */

/** How each language names a phone number or a text message. */
const PHONE_NUMBER: Record<Locale, RegExp> = {
  en: /phone number|\bSMS\b|text message/iu,
  id: /nomor (telepon|ponsel|HP)|\bSMS\b|pesan teks/iu,
  th: /หมายเลขโทรศัพท์|เบอร์โทร|\bSMS\b/iu,
  vi: /số điện thoại|\bSMS\b|tin nhắn văn bản/iu,
  zh: /手机号|电话号码|短信/u,
};

type Lines = Record<string, Record<string, unknown>>;

describe('no sign-in line asks for a phone number', () => {
  it.each(LOCALES)('names no phone number or text message in %s', (locale) => {
    const lines = JSON.parse(readFileSync(`apps/web/src/i18n/${locale}.json`, 'utf8')) as Lines;
    const asking = (['account', 'email'] as const).flatMap((section) =>
      Object.entries(lines[section] ?? {})
        .filter(([, line]) => typeof line === 'string' && PHONE_NUMBER[locale].test(line))
        .map(([key]) => `${section}.${key}`),
    );
    expect(asking).toEqual([]);
  });
});
