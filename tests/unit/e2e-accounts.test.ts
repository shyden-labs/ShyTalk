/**
 * The staff pages' seeded accounts (shyden-labs/ShyTalk#692 AC1): the end-to-end config seeds them and every Playwright
 * process signs in as them, each working them out alone from the browser's name and the run's door secret.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { E2E_TARGETS, e2eAccount, e2eAuthenticatorKey } from '../end-to-end/targets.ts';

describe('the seeded end-to-end accounts (shyden-labs/ShyTalk#692)', () => {
  it('gives each browser its own staff and member account, at a reserved example address', () => {
    const accounts = E2E_TARGETS.flatMap((browser) => [e2eAccount('staff', browser), e2eAccount('member', browser)]);
    expect(accounts[0]).toEqual({ id: 'e2e-staff-chromium', email: 'e2e-staff-chromium@example.com' });
    expect(accounts[1]).toEqual({ id: 'e2e-member-chromium', email: 'e2e-member-chromium@example.com' });
    expect(new Set(accounts.map(({ id }) => id)).size).toBe(E2E_TARGETS.length * 2);
    expect(new Set(accounts.map(({ email }) => email)).size).toBe(E2E_TARGETS.length * 2);
  });

  it("makes each account's authenticator key from the door secret: 20 bytes, the same each time", () => {
    const key = e2eAuthenticatorKey('door', 'e2e-staff-chromium');
    const digest = createHash('sha256').update('shytalk-e2e-authenticator:e2e-staff-chromium:door').digest();
    expect(key).toEqual(new Uint8Array(digest.subarray(0, 20)));
    expect(key).toHaveLength(20);
    expect(e2eAuthenticatorKey('door', 'e2e-staff-chromium')).toEqual(key);
  });

  it('gives a different key to each account and to each run', () => {
    const key = e2eAuthenticatorKey('door', 'e2e-staff-chromium');
    expect(e2eAuthenticatorKey('door', 'e2e-staff-firefox')).not.toEqual(key);
    expect(e2eAuthenticatorKey('another door', 'e2e-staff-chromium')).not.toEqual(key);
  });
});
