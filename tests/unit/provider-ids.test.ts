import { afterEach, describe, expect, it, vi } from 'vitest';
import { providerIds, siteProviderIds, type WranglerProviderIds } from '../../apps/web/src/provider-ids.ts';

/** The site reads each environment's website Google and Apple ids from the Worker's config (shyden-labs/ShyTalk#712). */

const fixture: WranglerProviderIds = {
  env: {
    dev: { vars: { WEB_GOOGLE_CLIENT_ID: 'google-dev', WEB_APPLE_SERVICES_ID: 'apple-dev' } },
    prod: { vars: { WEB_GOOGLE_CLIENT_ID: '', WEB_APPLE_SERVICES_ID: '' } },
    test: { vars: { WEB_GOOGLE_CLIENT_ID: 'google-test' } },
  },
};

describe('providerIds', () => {
  it('gives both ids an environment names', () => {
    expect(providerIds(fixture, 'dev')).toEqual({ google: 'google-dev', apple: 'apple-dev' });
  });

  it('gives null for an empty id, so no button is drawn', () => {
    expect(providerIds(fixture, 'prod')).toEqual({ google: null, apple: null });
  });

  it('gives null for an id the environment leaves out', () => {
    expect(providerIds(fixture, 'test')).toEqual({ google: 'google-test', apple: null });
  });

  it('refuses an environment the config does not have, naming it', () => {
    expect(() => providerIds(fixture, 'staging')).toThrow(/staging/u);
  });

  it('refuses a build naming no environment', () => {
    expect(() => providerIds(fixture, undefined)).toThrow(/SITE_ENVIRONMENT/u);
  });
});

describe('siteProviderIds', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("reads the ids of the environment the build names: DEV's", () => {
    vi.stubEnv('SITE_ENVIRONMENT', 'dev');
    expect(siteProviderIds()).toEqual({
      google: '415977447751-f2ccc7lkefoeq5q8na6gemfndlirp2as.apps.googleusercontent.com',
      apple: 'app.shytalk.web.dev',
    });
  });

  it('reads none for production, which has no website ids yet', () => {
    vi.stubEnv('SITE_ENVIRONMENT', 'prod');
    expect(siteProviderIds()).toEqual({ google: null, apple: null });
  });
});
