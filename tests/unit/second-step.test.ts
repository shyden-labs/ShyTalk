import { describe, expect, it } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { createAuth } from '../../workers/web/src/auth/better-auth.ts';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import {
  SECOND_STEP_COOKIE,
  SECOND_STEP_TTL_MS,
  challengeOf,
  firstStepDone,
  issueChallenge,
  secondStepCookie,
  secondStepsOf,
  spendChallenge,
  spentChallengeCookie,
  takeChallenge,
} from '../../workers/web/src/app/second-step.ts';
import type { SignInEnv } from '../../workers/web/src/app/sign-in.ts';

/**
 * The second step's challenge (shyden-labs/ShyTalk#677 AC2, AC7): which second
 * steps a member holds, a challenge stored only as its hash for 10 minutes and
 * spent once, and the first step's answer: a challenge, or a session when the
 * member holds none. D1 is stood in by recorded statements and scripted rows;
 * tests/integration/second-step.test.ts runs the SQL on a real D1.
 */

interface Bound {
  sql: string;
  values: unknown[];
}

interface Answer {
  results: unknown[];
  meta: { changes: number };
}

const NOW = 1_800_000_000_000;

function world(reply: (statement: Bound) => Partial<Answer> = () => ({}), blocked = false, answersNothing = false) {
  const statements: Bound[] = [];
  const store: Record<string, Record<string, unknown>[]> = {
    user: [{ id: 'u-1', name: 'Member', email: 'm@example.test', emailVerified: true, createdAt: new Date(), updatedAt: new Date() }],
    session: [],
    account: [],
    verification: [],
  };
  const env = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-test-secret-that-is-long-enough-for-better-auth',
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
    DB: {
      prepare: (sql: string) => ({ bind: (...values: unknown[]): Bound => ({ sql, values }) }),
      batch: (given: Bound[]) => {
        statements.push(...given);
        if (answersNothing) return Promise.resolve([]);
        return Promise.resolve(given.map((statement) => ({ results: [], meta: { changes: 0 }, ...reply(statement) })));
      },
    },
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
  } as unknown as SignInEnv;
  const auth = createAuth(env, {
    database: memoryAdapter(store),
    googleKeys: () => Promise.reject(new Error('unused')),
    appleKeys: () => Promise.reject(new Error('unused')),
    blocked: () => Promise.resolve(blocked),
  });
  return { env, auth, store, statements };
}

/** A world whose methods query answers these counts. */
const holding = (passkeys: number, totps: number, codes: number) =>
  world((statement) => (statement.sql.includes('recovery_code') ? { results: [{ passkeys, totps, codes }] } : {}));

describe('secondStepsOf', () => {
  it('lists a passkey, an authenticator and recovery codes, in that order', async () => {
    const { env } = holding(1, 1, 3);
    expect(await secondStepsOf(env, 'u-1')).toEqual(['passkey', 'totp', 'recovery-code']);
  });

  it('lists an authenticator alone when that is all the member holds', async () => {
    const { env } = holding(0, 1, 0);
    expect(await secondStepsOf(env, 'u-1')).toEqual(['totp']);
  });

  it('recovery codes alone ask nothing', async () => {
    const { env } = holding(0, 0, 4);
    expect(await secondStepsOf(env, 'u-1')).toEqual([]);
  });

  it('asks the member’s own rows', async () => {
    const { env, statements } = holding(0, 0, 0);
    await secondStepsOf(env, 'u-1');
    expect(statements).toHaveLength(1);
    expect(statements[0]?.values.every((value) => value === 'u-1')).toBe(true);
  });
});

describe('issueChallenge', () => {
  it('answers the new token and stores only its hash, for this member and address, for 10 minutes', async () => {
    const { env, statements } = world();
    const challenge = await issueChallenge(env, 'u-1', 'm@example.test', NOW, () => 'a-challenge-token');
    expect(challenge).toBe('a-challenge-token');
    expect(SECOND_STEP_TTL_MS).toBe(600_000);
    expect(statements).toHaveLength(1);
    const values = statements[0]?.values ?? [];
    expect(values).toEqual([await tokenHash('a-challenge-token'), 'second-step', 'u-1', 'm@example.test', NOW + 600_000]);
    expect(JSON.stringify(statements)).not.toContain('"a-challenge-token"');
  });
});

describe('takeChallenge', () => {
  const live = (expiresAt: number) =>
    world((statement) =>
      statement.sql.includes('one_time_token') ? { results: [{ user_id: 'u-1', email: 'm@example.test', expires_at: expiresAt }] } : {},
    );

  it('answers the member and address of a live challenge, looked up by its hash', async () => {
    const { env, statements } = live(NOW + 1);
    expect(await takeChallenge(env, 'a-challenge-token', NOW)).toEqual({ userId: 'u-1', email: 'm@example.test' });
    expect(statements[0]?.values).toEqual([await tokenHash('a-challenge-token')]);
    expect(statements[0]?.sql).toMatch(/purpose = 'second-step'/);
    expect(statements[0]?.sql).toMatch(/used_at IS NULL/);
  });

  it('is live until 10 minutes have passed, to the millisecond', async () => {
    expect(await takeChallenge(live(NOW).env, 'a-challenge-token', NOW)).not.toBeNull();
    expect(await takeChallenge(live(NOW - 1).env, 'a-challenge-token', NOW)).toBeNull();
  });

  it('is null when the database answers nothing for its lookup', async () => {
    expect(await takeChallenge(world(undefined, false, true).env, 'a-challenge-token', NOW)).toBeNull();
  });

  it('is null for an unknown or used challenge', async () => {
    expect(await takeChallenge(world().env, 'a-challenge-token', NOW)).toBeNull();
  });

  it.each([undefined, null, 7, '', ['a'], { challenge: 'a' }])('is null for %j, asking nothing', async (given) => {
    const { env, statements } = world();
    expect(await takeChallenge(env, given, NOW)).toBeNull();
    expect(statements).toHaveLength(0);
  });
});

describe('spendChallenge', () => {
  it('is true only for the call that marked it used', async () => {
    const spent = world((statement) => (statement.sql.startsWith('UPDATE') ? { meta: { changes: 1 } } : {}));
    expect(await spendChallenge(spent.env, 'a-challenge-token', NOW)).toBe(true);
    expect(spent.statements[0]?.values).toEqual([NOW, await tokenHash('a-challenge-token')]);
    expect(spent.statements[0]?.sql).toMatch(/used_at IS NULL/);
    expect(await spendChallenge(world().env, 'a-challenge-token', NOW)).toBe(false);
  });
});

describe('firstStepDone', () => {
  it('answers a challenge and makes no session when the member holds a second step', async () => {
    const { env, auth, store } = holding(0, 1, 10);
    const answer = await firstStepDone(
      env,
      auth,
      { id: 'u-1', email: 'm@example.test' },
      { method: 'email' },
      NOW,
      () => 'a-challenge-token',
    );
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ secondStep: { challenge: 'a-challenge-token', methods: ['totp', 'recovery-code'] } });
    expect(store['session']).toHaveLength(0);
  });

  it('answers 403 member_blocked to a member a ShyDesk punishment blocks, making no session', async () => {
    const blockedWorld = world(
      (statement) => (statement.sql.includes('recovery_code') ? { results: [{ passkeys: 0, totps: 0, codes: 0 }] } : {}),
      true,
    );
    const answer = await firstStepDone(
      blockedWorld.env,
      blockedWorld.auth,
      { id: 'u-1', email: 'm@example.test' },
      { method: 'email' },
      NOW,
      () => 'unused',
    );
    expect(answer.status).toBe(403);
    expect(await answer.json()).toEqual({ error: 'member_blocked' });
    expect(blockedWorld.store['session']).toHaveLength(0);
  });

  it('starts a session when the member holds none', async () => {
    const { env, auth, store } = holding(0, 0, 0);
    const answer = await firstStepDone(env, auth, { id: 'u-1', email: 'm@example.test' }, { method: 'email' }, NOW, () => 'unused');
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { token: string; userId: string };
    expect(body.userId).toBe('u-1');
    expect(store['session']).toHaveLength(1);
    expect(store['session']?.[0]?.['token']).toBe(body.token);
  });
});

// The website's second step (shyden-labs/ShyTalk#712 Task 2b, RFC 9700): the challenge rides a cookie the page cannot read.
describe('secondStepCookie and spentChallengeCookie', () => {
  it('sets the challenge for 600 s, HttpOnly, Secure, Strict, on the /api/app routes only', () => {
    expect(SECOND_STEP_COOKIE).toBe('__Secure-shytalk-second-step');
    expect(secondStepCookie('c')).toBe('__Secure-shytalk-second-step=c; HttpOnly; Secure; Path=/api/app; SameSite=Strict; Max-Age=600');
  });

  it('lives exactly as long as the challenge it carries', () => {
    expect(secondStepCookie('c')).toContain(`Max-Age=${SECOND_STEP_TTL_MS / 1000}`);
  });

  it('spends it with the same name, path and attributes, and no value', () => {
    expect(spentChallengeCookie).toBe('__Secure-shytalk-second-step=; HttpOnly; Secure; Path=/api/app; SameSite=Strict; Max-Age=0');
  });
});

describe('challengeOf', () => {
  const sent = (cookie?: string): Request =>
    new Request('https://site.example.test/api/app/sign-in/totp', { method: 'POST', headers: cookie === undefined ? {} : { cookie } });

  it("answers the body's challenge when it is a non-empty string, as the app sends it", () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=from-cookie`), { challenge: 'from-body' })).toBe('from-body');
  });

  it("answers the cookie's when the body has none", () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=from-cookie`), {})).toBe('from-cookie');
  });

  it("answers the cookie's when the body's is empty", () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=from-cookie`), { challenge: '' })).toBe('from-cookie');
  });

  it("answers the cookie's when there is no body", () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=from-cookie`), null)).toBe('from-cookie');
  });

  it("answers the cookie's when the body's is not a string", () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=from-cookie`), { challenge: 7 })).toBe('from-cookie');
  });

  it('answers undefined for a body challenge that is not a string, with no cookie', () => {
    expect(challengeOf(sent(), { challenge: 7 })).toBeUndefined();
  });

  it('answers undefined with neither', () => {
    expect(challengeOf(sent(), {})).toBeUndefined();
  });

  it('answers undefined for an empty cookie', () => {
    expect(challengeOf(sent(`${SECOND_STEP_COOKIE}=`), {})).toBeUndefined();
  });

  it('finds its cookie among several, with spaces round the semicolons', () => {
    expect(challengeOf(sent(`a=1 ;  ${SECOND_STEP_COOKIE}=mine ;b=2`), {})).toBe('mine');
  });

  it('never takes a cookie whose name only ends with its name', () => {
    expect(challengeOf(sent(`x${SECOND_STEP_COOKIE}=theirs`), {})).toBeUndefined();
  });
});
