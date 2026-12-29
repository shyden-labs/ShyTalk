import { describe, it, expect } from 'vitest';
import { CONTENT_SECURITY_POLICY, handle, signInPolicy, type WebEnv } from '../../workers/web/src/web.ts';

/**
 * The sign-in page loads Google's and Apple's own sign-in scripts (shyden-labs/ShyTalk#712): only that page widens
 * the Content Security Policy, only by what each vendor's library needs (Google's published list for Identity
 * Services, Apple's script host), and only for a vendor the environment names an id for.
 */

const GOOGLE_ID = '123-web.apps.googleusercontent.com';
const APPLE_ID = 'app.shytalk.web.dev';

const BOTH =
  `${CONTENT_SECURITY_POLICY}; ` +
  "script-src 'self' https://accounts.google.com/gsi/client https://appleid.cdn-apple.com; " +
  "frame-src 'self' https://accounts.google.com/gsi/; " +
  "connect-src 'self' https://accounts.google.com/gsi/; " +
  "style-src 'self' https://accounts.google.com/gsi/style";

const GOOGLE_ONLY =
  `${CONTENT_SECURITY_POLICY}; ` +
  "script-src 'self' https://accounts.google.com/gsi/client; " +
  "frame-src 'self' https://accounts.google.com/gsi/; " +
  "connect-src 'self' https://accounts.google.com/gsi/; " +
  "style-src 'self' https://accounts.google.com/gsi/style";

const APPLE_ONLY = `${CONTENT_SECURITY_POLICY}; script-src 'self' https://appleid.cdn-apple.com`;

/** A production Worker with its database marked, pages that answer 200, and the given web ids. */
function prod(google: string | undefined, apple: string | undefined): WebEnv {
  return {
    ENVIRONMENT_NAME: 'prod',
    ...(google === undefined ? {} : { WEB_GOOGLE_CLIENT_ID: google }),
    ...(apple === undefined ? {} : { WEB_APPLE_SERVICES_ID: apple }),
    DB: { prepare: () => ({ first: <T>() => Promise.resolve({ name: 'prod' } as T) }) },
    ASSETS: { fetch: () => Promise.resolve(new Response('<html></html>', { headers: { 'content-type': 'text/html' } })) },
  };
}
const policyAt = async (path: string, google: string | undefined = GOOGLE_ID, apple: string | undefined = APPLE_ID) =>
  (await handle(new Request(`https://shytalk.app${path}`), prod(google, apple))).headers.get('content-security-policy');

describe('signInPolicy', () => {
  it('with both ids, adds exactly the four Google entries and Apple in the one script-src', () => {
    expect(signInPolicy({ google: GOOGLE_ID, apple: APPLE_ID })).toBe(BOTH);
  });

  it('with only Google, names no Apple host', () => {
    expect(signInPolicy({ google: GOOGLE_ID, apple: null })).toBe(GOOGLE_ONLY);
  });

  it('with only Apple, names no Google host', () => {
    expect(signInPolicy({ google: null, apple: APPLE_ID })).toBe(APPLE_ONLY);
  });

  it('with neither id, is exactly the site policy', () => {
    expect(signInPolicy({ google: null, apple: null })).toBe(CONTENT_SECURITY_POLICY);
  });

  it('never allows inline scripts or styles', () => {
    expect(signInPolicy({ google: GOOGLE_ID, apple: APPLE_ID })).not.toContain("'unsafe-inline'");
  });

  it('repeats no directive', () => {
    const names = signInPolicy({ google: GOOGLE_ID, apple: APPLE_ID })
      .split('; ')
      .map((directive) => directive.split(' ')[0]);
    expect(new Set(names).size).toBe(names.length);
  });
});

describe('the sign-in page in each language carries the sign-in policy', () => {
  it('/sign-in/', async () => {
    expect(await policyAt('/sign-in/')).toBe(BOTH);
  });
  it('/sign-in', async () => {
    expect(await policyAt('/sign-in')).toBe(BOTH);
  });
  it('/id/sign-in/', async () => {
    expect(await policyAt('/id/sign-in/')).toBe(BOTH);
  });
  it('/th/sign-in/', async () => {
    expect(await policyAt('/th/sign-in/')).toBe(BOTH);
  });
  it('/vi/sign-in/', async () => {
    expect(await policyAt('/vi/sign-in/')).toBe(BOTH);
  });
  it('/zh/sign-in/', async () => {
    expect(await policyAt('/zh/sign-in/')).toBe(BOTH);
  });
});

describe('the sign-in policy follows the environment', () => {
  it('an environment naming only Google gets no Apple host', async () => {
    expect(await policyAt('/sign-in/', GOOGLE_ID, undefined)).toBe(GOOGLE_ONLY);
  });
  it('an empty Apple id counts as none', async () => {
    expect(await policyAt('/sign-in/', GOOGLE_ID, '')).toBe(GOOGLE_ONLY);
  });
  it('an environment naming neither keeps the site policy', async () => {
    expect(await policyAt('/sign-in/', '', '')).toBe(CONTENT_SECURITY_POLICY);
  });
});

describe('other pages keep their own policy', () => {
  it('/sign-up/', async () => {
    expect(await policyAt('/sign-up/')).toBe(CONTENT_SECURITY_POLICY);
  });
  it('/support/', async () => {
    expect(await policyAt('/support/')).toBe(CONTENT_SECURITY_POLICY);
  });
  it('/', async () => {
    expect(await policyAt('/')).toBe(CONTENT_SECURITY_POLICY);
  });
  it('/sign-in/elsewhere', async () => {
    expect(await policyAt('/sign-in/elsewhere')).toBe(CONTENT_SECURITY_POLICY);
  });
});
