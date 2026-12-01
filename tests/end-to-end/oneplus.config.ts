/**
 * the end-to-end suite on Chrome on the OnePlus (shyden-labs/ShyTalk#112), run by
 * `npm run test:phones -- <address>` (tests/phones/phone-e2e.ts), never by
 * hand or CI. The phone run sets both variables: the deployed address to test,
 * and adb's forward of Chrome's DevTools socket, which tests/end-to-end/fixture.ts
 * connects to. The journey's mail is read from the real test mailbox
 * (`mailSource: 'imap'`), with the password the run reads from the Keychain.
 * Without the forward the suite would run in a desktop browser
 * and call it the phone, so the config refuses to load.
 */
import { defineConfig } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import type { MailSource } from './fixture.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

const address = process.env.PHONE_BASE_URL ?? '';
if (!address.startsWith('https://')) throw new Error('PHONE_BASE_URL must be the https address the phones test');
if ((process.env.E2E_CDP_ENDPOINT ?? '') === '')
  throw new Error('E2E_CDP_ENDPOINT is unset: without the OnePlus the suite would run on this Mac');
// DEV's door lets in only a DEV pass (shyden-labs/ShyTalk#314): the phone run mints a machine pass and Chrome starts
// holding it as the door's own cookie, for the address's host alone. TEST and production have no DEV door.
const devPass = process.env.E2E_DEV_PASS ?? '';
const doorCookie = {
  name: '__Host-devpass',
  value: devPass,
  domain: new URL(address).host,
  path: '/',
  expires: -1,
  httpOnly: true,
  secure: true,
  sameSite: 'Lax' as const,
};

export default defineConfig<object, { mailSource: MailSource }>({
  testDir: '.',
  testMatch: 'site.spec.ts',
  forbidOnly: true,
  retries: 0,
  // Real mail took 48 s on 2026-11-13; the mail reader waits up to 120 s, so each test gets 180 s (shyden-labs/ShyTalk#185).
  timeout: 180_000,
  // One phone, one Chrome: tests take turns.
  workers: 1,
  reporter: [
    ['list'],
    ['json', { outputFile: `${ROOT}test-results/phone-oneplus.json` }],
    ['./assertion-counts.ts', { outputFile: `${ROOT}test-results/phone-oneplus-assertions.json` }],
  ],
  // Chrome on Android refuses a set window size (measured 2026-11-06): the phone's own screen it is.
  use: {
    baseURL: address,
    viewport: null,
    mailSource: 'imap',
    ...(devPass === '' ? {} : { storageState: { cookies: [doorCookie], origins: [] } }),
  },
  projects: [{ name: 'oneplus' }],
});
