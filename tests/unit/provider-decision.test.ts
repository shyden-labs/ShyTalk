import { beforeAll, describe, expect, inject, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth, type ShyTalkAuth } from '../../workers/web/src/auth/better-auth.ts';
import { decideProviderSignIn, type SignInEnv } from '../../workers/web/src/app/sign-in.ts';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { APPLE_ID, GOOGLE_IDS, issuer, type Issuer } from '../support/id-tokens.ts';

/**
 * One decision for every Google and Apple sign-in (shyden-labs/ShyTalk#712, plan Task 1): the app's route and the
 * website's return both ask `decideProviderSignIn`, which answers with an outcome rather than a response. Better Auth
 * runs on its memory adapter; D1 is a stand-in that answers the second-step query and can fail the terms write.
 */

let provider: Issuer;

beforeAll(async () => {
  provider = await issuer(inject('idTokenKeys'));
});

interface Bound {
  sql: string;
  values: unknown[];
}

interface World {
  env: SignInEnv;
  auth: ShyTalkAuth;
  store: Record<string, Record<string, unknown>[]>;
  blocked: Set<string>;
  /** Passkeys every member holds, as the second-step query counts them. */
  setPasskeys(count: number): void;
  setTermsWriteFails(fails: boolean): void;
}

function world(signUpsOpen = 'true'): World {
  let passkeys = 0;
  let termsWriteFails = false;
  const blocked = new Set<string>();
  const store: Record<string, Record<string, unknown>[]> = { user: [], session: [], account: [], verification: [] };
  const env: SignInEnv = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: GOOGLE_IDS.join(','),
    APPLE_AUDIENCES: APPLE_ID,
    SIGNUPS_OPEN: signUpsOpen,
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      batch: (statements: Bound[]) => {
        if (statements.some((statement) => statement.sql.includes('FROM recovery_code')))
          return Promise.resolve([{ results: [{ passkeys, totps: 0, codes: 0 }], meta: { changes: 0 } }]);
        if (termsWriteFails && statements.some((statement) => statement.values[2] === 'terms.accept'))
          return Promise.reject(new Error('D1 is down'));
        return Promise.resolve([{ results: [], meta: { changes: 1 } }]);
      },
    },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  };
  const auth = createAuth(env, {
    database: memoryAdapter(store),
    googleKeys: provider.keys,
    appleKeys: provider.keys,
    blocked: (userId) => Promise.resolve(blocked.has(userId)),
  });
  return {
    env,
    auth,
    store,
    blocked,
    setPasskeys: (count) => {
      passkeys = count;
    },
    setTermsWriteFails: (fails) => {
      termsWriteFails = fails;
    },
  };
}

const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);
const BUSY = (): Promise<boolean> => Promise.resolve(true);
const rows = (w: World, model: string): Record<string, unknown>[] => w.store[model] ?? [];

async function googleSignUp(w: World, terms: string | null = LEGAL_VERSION) {
  return decideProviderSignIn(w.env, w.auth, 'google', { idToken: await provider.idToken(), terms, locale: 'en' }, NOT_BUSY);
}

describe('decideProviderSignIn', () => {
  it('signs a new member in with the terms: the outcome carries the session token and user id', async () => {
    const w = world();
    const outcome = await googleSignUp(w);
    const [user] = rows(w, 'user');
    const [session] = rows(w, 'session');
    expect(outcome).toEqual({ kind: 'signedIn', token: session?.['token'], userId: user?.['id'] });
  });

  it('signs an Apple member in with the nonce its token was made for', async () => {
    const w = world();
    const given = {
      idToken: await provider.appleToken('raw-nonce-712'),
      nonce: 'raw-nonce-712',
      terms: LEGAL_VERSION,
      locale: 'en' as const,
    };
    const outcome = await decideProviderSignIn(w.env, w.auth, 'apple', given, NOT_BUSY);
    expect(outcome.kind).toBe('signedIn');
  });

  it('gives a member holding a second step its challenge and methods, and deletes the session Better Auth made', async () => {
    const w = world();
    w.setPasskeys(1);
    const outcome = await googleSignUp(w);
    expect(outcome).toMatchObject({ kind: 'secondStep', methods: ['passkey'] });
    expect(outcome.kind === 'secondStep' && outcome.challenge.length > 0).toBe(true);
    expect(rows(w, 'session')).toEqual([]);
  });

  it('refuses an unknown identity that sent no terms as no_account, and makes no member', async () => {
    const w = world();
    expect(await googleSignUp(w, null)).toEqual({ kind: 'refused', error: 'no_account' });
    expect(rows(w, 'user')).toEqual([]);
  });

  it('refuses terms other than the current ones as terms_changed, and makes no member', async () => {
    const w = world();
    expect(await googleSignUp(w, `${LEGAL_VERSION}-old`)).toEqual({ kind: 'refused', error: 'terms_changed' });
    expect(rows(w, 'user')).toEqual([]);
  });

  it('refuses a sign-up while sign-ups are closed', async () => {
    const w = world('false');
    expect(await googleSignUp(w)).toEqual({ kind: 'refused', error: 'sign_ups_closed' });
    expect(rows(w, 'user')).toEqual([]);
  });

  it('refuses a sign-up as busy while ShyTalk is busy', async () => {
    const w = world();
    const given = { idToken: await provider.idToken(), terms: LEGAL_VERSION, locale: 'en' as const };
    expect(await decideProviderSignIn(w.env, w.auth, 'google', given, BUSY)).toEqual({ kind: 'refused', error: 'busy' });
    expect(rows(w, 'user')).toEqual([]);
  });

  it('refuses a member a blocking punishment holds as member_blocked', async () => {
    const w = world();
    const first = await googleSignUp(w);
    if (first.kind !== 'signedIn') throw new Error(`the sign-up was ${first.kind}`);
    w.blocked.add(first.userId);
    expect(await googleSignUp(w, null)).toEqual({ kind: 'refused', error: 'member_blocked' });
  });

  it('refuses a token made for another app as sign_in_refused', async () => {
    const w = world();
    const given = {
      idToken: await provider.idToken({ aud: 'someone-else.apps.googleusercontent.com' }),
      terms: null,
      locale: 'en' as const,
    };
    expect(await decideProviderSignIn(w.env, w.auth, 'google', given, NOT_BUSY)).toEqual({ kind: 'refused', error: 'sign_in_refused' });
  });

  it('gives failed when the terms cannot be written, and deletes the member and session it made', async () => {
    const w = world();
    w.setTermsWriteFails(true);
    expect(await googleSignUp(w)).toEqual({ kind: 'refused', error: 'failed' });
    expect(rows(w, 'user')).toEqual([]);
    expect(rows(w, 'session')).toEqual([]);
  });
});
