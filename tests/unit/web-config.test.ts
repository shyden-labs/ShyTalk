import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * The site Worker's Wrangler config (plan 3 Task 1, shyden-labs/ShyTalk#51;
 * design 4.17): PROD answers shytalk.app from the production account; TEST
 * and DEV are the doors' workers.dev origins on the Non-Prod account.
 */

type Config = Record<string, unknown>;
const config = (): Config => JSON.parse(readFileSync('workers/web/wrangler.json', 'utf8')) as Config;
const environment = (name: string): Config => (config()['env'] as Record<string, Config>)[name] as Config;

const NON_PROD = '6a27c9ff4b4eefef2c46535449ea4f49';
const PROD = 'debdf0b47ce2f7e5554e99c1f5d3a1e0';

describe('web config', () => {
  it('serves the built site, running the Worker first and each language its own 404', () => {
    expect(config()['main']).toBe('src/index.ts');
    expect(config()['assets']).toEqual({
      directory: '../../apps/web/dist',
      binding: 'ASSETS',
      run_worker_first: true,
      not_found_handling: '404-page',
    });
  });

  it('has exactly the production, test and dev environments', () => {
    expect(Object.keys(config()['env'] as Config).sort()).toEqual(['dev', 'prod', 'test']);
  });

  it.each([
    ['dev', 'shytalk-dev', NON_PROD],
    ['test', 'shytalk-test', NON_PROD],
  ])('%s is the door origin %s on the Non-Prod account, named by its marker var', (name, worker, account) => {
    const block = environment(name);
    expect(block['name']).toBe(worker);
    expect(block['account_id']).toBe(account);
    expect(block['workers_dev']).toBe(true);
    expect(block['routes']).toBeUndefined();
    expect((block['vars'] as Config)['ENVIRONMENT_NAME']).toBe(name);
  });

  it('prod answers shytalk.app from the production account, with no workers.dev address', () => {
    const block = environment('prod');
    expect(block['name']).toBe('shytalk-web');
    expect(block['account_id']).toBe(PROD);
    expect(block['workers_dev']).toBe(false);
    // The bare address and www, which the holding Worker sends to the bare one (shyden-labs/ShyTalk#261).
    expect(block['routes']).toEqual([
      { pattern: 'shytalk.app', custom_domain: true },
      { pattern: 'www.shytalk.app', custom_domain: true },
    ]);
    expect((block['vars'] as Config)['ENVIRONMENT_NAME']).toBe('prod');
  });

  it('has no top-level account, so no deploy can fall back to one', () => {
    expect(config()['account_id']).toBeUndefined();
  });

  // shyden-labs/ShyTalk#736: the busy gate reads its own account's usage, so the Worker is told that account here,
  // beside the account it deploys to, and no deploy needs a hand-set copy.
  it.each([
    ['prod', PROD],
    ['test', NON_PROD],
    ['dev', NON_PROD],
  ])('%s tells the Worker the account it deploys to', (name, account) => {
    expect(environment(name)['account_id']).toBe(account);
    expect((environment(name)['vars'] as Record<string, string>)['CF_ACCOUNT_ID']).toBe(account);
  });
});

// App sign-in's settings (plan 4 Task 3, shyden-labs/ShyTalk#76). Client IDs
// are public, so they are vars; GOOGLE_CLIENT_IDS stays empty (sign-in answers
// 503) until the Google clients exist.
describe('app sign-in config', () => {
  // TEST's and DEV's origins are their doors, read from the door's own config:
  // no test names a door host (environments.test.ts).
  const door = JSON.parse(readFileSync('workers/door/wrangler.json', 'utf8')) as { env: Record<string, { routes: { pattern: string }[] }> };
  const doorOrigin = (name: string): string => `https://${door.env[name]?.routes[0]?.pattern ?? 'no-door-route'}`;
  const ORIGINS = { prod: 'https://shytalk.app', test: doorOrigin('test'), dev: doorOrigin('dev') };

  // shyden-labs/ShyTalk#88: live mails from Singapore as no-reply@shytalk.app;
  // dev and test from London as no-reply@ the dev door's host, whose email
  // domain and approved sender exist in Oracle's London region only.
  const DEV_SENDER = `no-reply@${door.env['dev']?.routes[0]?.pattern ?? 'no-door-route'}`;
  const MAIL = {
    prod: { region: 'ap-singapore-1', from: 'no-reply@shytalk.app' },
    test: { region: 'uk-london-1', from: DEV_SENDER },
    dev: { region: 'uk-london-1', from: DEV_SENDER },
  };

  // The audiences Google signs app tokens for, from project `shytalk-app`
  // (made 2026-11-05): Android tokens name the web client, iOS tokens the iOS
  // client. The three Android clients only bind the package to its keys.
  const GOOGLE_WEB = '415977447751-nu1hom2nn6dlg15gdh02de1kl3rm3onj.apps.googleusercontent.com';
  const GOOGLE_IOS = '415977447751-s5v065q1pv58mjqp12bmosknv2g96ak1.apps.googleusercontent.com';
  // DEV's website sign-in (shyden-labs/ShyTalk#712): the web client made 28 Dec 2026 ("ShyTalk web (DEV)") and the
  // Services ID made 29 Dec 2026 ("ShyTalk web DEV"). TEST and PROD get theirs at release.
  const DEV_WEB_GOOGLE = '415977447751-f2ccc7lkefoeq5q8na6gemfndlirp2as.apps.googleusercontent.com';
  const DEV_WEB_APPLE = 'app.shytalk.web.dev';

  it.each(Object.entries(ORIGINS))(
    '%s holds its origin, the client IDs, the bundle ID and its mail region and sender as vars',
    (name, origin) => {
      expect(environment(name)['vars']).toEqual({
        ENVIRONMENT_NAME: name,
        // The busy gate's own account (shyden-labs/ShyTalk#736).
        CF_ACCOUNT_ID: name === 'prod' ? PROD : NON_PROD,
        SITE_ORIGIN: origin,
        GOOGLE_CLIENT_IDS: name === 'dev' ? `${GOOGLE_WEB},${GOOGLE_IOS},${DEV_WEB_GOOGLE}` : `${GOOGLE_WEB},${GOOGLE_IOS}`,
        APPLE_AUDIENCES: name === 'dev' ? `com.shyden.shytalk,${DEV_WEB_APPLE}` : 'com.shyden.shytalk',
        // The website's own sign-in ids (shyden-labs/ShyTalk#712): DEV's only; the Apple key's ids come with the key.
        WEB_GOOGLE_CLIENT_ID: name === 'dev' ? DEV_WEB_GOOGLE : '',
        WEB_APPLE_SERVICES_ID: name === 'dev' ? DEV_WEB_APPLE : '',
        APPLE_TEAM_ID: '',
        APPLE_WEB_KEY_ID: '',
        MAIL_REGION: MAIL[name as keyof typeof MAIL].region,
        MAIL_FROM: MAIL[name as keyof typeof MAIL].from,
        // Production holds until the full release; dev and test never do (shyden-labs/ShyTalk#261).
        ...(name === 'prod' ? { HOLDING: 'true' } : {}),
        // DEV's homes show the holding page live shows, so DEV is never behind live (shyden-labs/ShyTalk#741).
        ...(name === 'dev' ? { LIVE_HOLDS: 'true' } : {}),
        // The ShyDesk each environment's support pages embed (shyden-labs/ShyTalk#37): TEST uses the live desk.
        SHYDESK_ORIGIN: name === 'dev' ? 'https://shydesk.shydesk-non-prod.workers.dev' : 'https://shydesk.dpdns.org',
        // The roadmap reads the board as its read-only App, the same in every environment (shyden-labs/ShyTalk#320, #321).
        ROADMAP_APP_ID: '5880693',
        ROADMAP_INSTALLATION_ID: '184830629',
      });
    },
  );

  describe('website sign-in config (shyden-labs/ShyTalk#712)', () => {
    const vars = (name: string): Record<string, string> => environment(name)['vars'] as Record<string, string>;
    const listed = (value: string | undefined): string[] => (value ?? '').split(',');

    it.each(Object.keys(ORIGINS))('%s names every website sign-in var, empty where it has none yet', (name) => {
      for (const key of ['WEB_GOOGLE_CLIENT_ID', 'WEB_APPLE_SERVICES_ID', 'APPLE_TEAM_ID', 'APPLE_WEB_KEY_ID'])
        expect.soft(typeof vars(name)[key], key).toBe('string');
    });

    it.each(Object.keys(ORIGINS))('%s accepts tokens for its own website ids', (name) => {
      const { WEB_GOOGLE_CLIENT_ID: google = '', WEB_APPLE_SERVICES_ID: apple = '' } = vars(name);
      if (google !== '') expect.soft(listed(vars(name)['GOOGLE_CLIENT_IDS'])).toContain(google);
      if (apple !== '') expect.soft(listed(vars(name)['APPLE_AUDIENCES'])).toContain(apple);
    });

    it.each(['test', 'prod'])('%s offers no website sign-in until its release', (name) => {
      expect.soft(vars(name)['WEB_GOOGLE_CLIENT_ID']).toBe('');
      expect.soft(vars(name)['WEB_APPLE_SERVICES_ID']).toBe('');
    });

    it('dev holds its website ids', () => {
      expect.soft(vars('dev')['WEB_GOOGLE_CLIENT_ID']).toBe(DEV_WEB_GOOGLE);
      expect.soft(vars('dev')['WEB_APPLE_SERVICES_ID']).toBe(DEV_WEB_APPLE);
    });
  });

  it.each(Object.keys(ORIGINS))('%s holds no Oracle setting as a var: those are secrets', (name) => {
    expect(Object.keys(environment(name)['vars'] as Config).filter((key) => key.startsWith('OCI_'))).toEqual([]);
  });

  // Shyden 2026-11-29 (shyden-labs/ShyTalk#400): 10 a minute per account on an address, 60 a minute per address.
  // Shyden 2026-12-27 (shyden-labs/ShyTalk#718): at most 30 code mails a minute leave for one address.
  it.each(Object.keys(ORIGINS))(
    '%s limits sign-in to 10 a minute per account and 60 per address, code mails to 30 per address, and closed-testing applications to 5',
    (name) => {
      const [signIn, apply, address, codeMail, ...others] = environment(name)['ratelimits'] as Config[];
      expect(others).toEqual([]);
      expect(signIn).toMatchObject({ name: 'SIGN_IN_LIMIT', simple: { limit: 10, period: 60 } });
      expect(apply).toMatchObject({ name: 'APPLY_LIMIT', simple: { limit: 5, period: 60 } });
      expect(address).toMatchObject({ name: 'SIGN_IN_ADDRESS_LIMIT', simple: { limit: 60, period: 60 } });
      expect(codeMail).toMatchObject({ name: 'CODE_MAIL_LIMIT', simple: { limit: 30, period: 60 } });
    },
  );

  it('gives each environment its own counter: dev and test share an account, so they must not share a namespace', () => {
    const ids = Object.keys(ORIGINS).flatMap((name) => (environment(name)['ratelimits'] as Config[]).map((limit) => limit['namespace_id']));
    expect(new Set(ids).size).toBe(12);
    for (const id of ids) expect(id).toMatch(/^[1-9][0-9]*$/);
  });

  // The live announcement (plan 4 Task 8, shyden-labs/ShyTalk#81). Durable
  // Object bindings are not inherited, so each environment names its own;
  // the Free plan runs only SQLite-backed objects.
  it.each(Object.keys(ORIGINS))('%s binds ANNOUNCER to the Announcer class and ROADMAP to the Roadmap class, and nothing else', (name) => {
    expect(environment(name)['durable_objects']).toEqual({
      bindings: [
        { name: 'ANNOUNCER', class_name: 'Announcer' },
        { name: 'ROADMAP', class_name: 'Roadmap' },
      ],
    });
  });

  it('creates the Announcer, then the Roadmap (shyden-labs/ShyTalk#321), each a SQLite-backed class in its own migration', () => {
    expect(config()['migrations']).toEqual([
      { tag: 'v1', new_sqlite_classes: ['Announcer'] },
      { tag: 'v2', new_sqlite_classes: ['Roadmap'] },
    ]);
  });
});
