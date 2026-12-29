import wrangler from '../../../workers/web/wrangler.json' with { type: 'json' };

/**
 * The website's Google and Apple sign-in ids (shyden-labs/ShyTalk#712), read from the Worker's own
 * `WEB_GOOGLE_CLIENT_ID` and `WEB_APPLE_SERVICES_ID` for the environment the site is built for, so the page's buttons
 * and the server's accepted audiences come from one file. An environment with no id draws no button for it.
 */

/** The part of workers/web/wrangler.json read here. */
export interface WranglerProviderIds {
  env: Record<string, { vars?: { WEB_GOOGLE_CLIENT_ID?: string; WEB_APPLE_SERVICES_ID?: string } }>;
}

export interface ProviderIds {
  google: string | null;
  apple: string | null;
}

const idOrNull = (value: string | undefined): string | null => (value === undefined || value === '' ? null : value);

export function providerIds(config: WranglerProviderIds, environment: string | undefined): ProviderIds {
  if (environment === undefined || environment === '') {
    throw new Error('SITE_ENVIRONMENT is unset: name the environment the site is built for (dev, prod or test)');
  }
  if (!Object.hasOwn(config.env, environment)) throw new Error(`workers/web/wrangler.json has no ${environment} environment`);
  const vars = config.env[environment]?.vars;
  return { google: idOrNull(vars?.WEB_GOOGLE_CLIENT_ID), apple: idOrNull(vars?.WEB_APPLE_SERVICES_ID) };
}

/** The ids for the environment this build names in `SITE_ENVIRONMENT`. */
export const siteProviderIds = (): ProviderIds => providerIds(wrangler, process.env['SITE_ENVIRONMENT']);
