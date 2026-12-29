import { describe, expect, it } from 'vitest';
import { LOCALES, t } from '../../apps/web/src/i18n/t.ts';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import type { MailMessage, MailResult } from '../../packages/mail/index.ts';
import { addressHash, CODE_TTL_MS, LIMIT_15_MIN, LIMIT_24_H } from '../../workers/web/src/app/email-code.ts';
import { pause } from '../../workers/web/src/api/closed-testing.ts';
import {
  START_ANSWER_FLOOR_MS,
  emailDeps,
  handleEmailStart,
  type EmailDeps,
  type EmailEnv,
} from '../../workers/web/src/app/email-routes.ts';

/** The busy gate (shyden-labs/ShyTalk#428) saying sign-ups are open. */
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);

/**
 * `POST /api/app/email/start` (plan 6 Task 2, shyden-labs/ShyTalk#133). D1,
 * the sender, the clock, the pause and the code are stood in; what the SQL
 * does on a real D1 is tests/integration/email-code.test.ts.
 */

const ORIGIN = 'https://site.example.test';
const SECRET = 'a-unit-secret-long-enough-for-better-auth';
const NOW = 1_800_000_000_000;
const CODE = '402913';

interface Recorded {
  sql: string;
  values: unknown[];
}

interface Answers {
  /** Rows the conditional send insert changes: 0 means the address is over its limit. */
  sendInserted?: number;
  /** The user id the account lookup finds, or none. */
  userId?: string;
}

function setting(answers: Answers = {}, sent: MailResult = { ok: true, messageId: 'm-1' }, limited = false, signUpsOpen = true) {
  const batches: Recorded[][] = [];
  const mails: MailMessage[] = [];
  const pauses: number[] = [];
  const DB = {
    prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
    batch: (statements: unknown[]) => {
      batches.push(statements as Recorded[]);
      return Promise.resolve(
        (statements as Recorded[]).map(({ sql }) => {
          if (sql.startsWith('INSERT INTO email_send')) return { meta: { changes: answers.sendInserted ?? 1 }, results: [] };
          if (sql.startsWith('SELECT id FROM "user"'))
            return { meta: { changes: 0 }, results: answers.userId === undefined ? [] : [{ id: answers.userId }] };
          return { meta: { changes: 1 }, results: [] };
        }),
      );
    },
  };
  const env = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: ORIGIN,
    BETTER_AUTH_SECRET: SECRET,
    SIGNUPS_OPEN: signUpsOpen ? 'true' : 'false',
    GOOGLE_CLIENT_IDS: 'g',
    APPLE_AUDIENCES: 'a',
    DB,
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGN_IN_ADDRESS_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: !limited }) },
  } as unknown as EmailEnv;
  let clock = NOW;
  const deps: EmailDeps = {
    busy: NOT_BUSY,
    now: () => clock,
    pause: (ms) => {
      pauses.push(ms);
      clock += ms;
      return Promise.resolve();
    },
    send: (message) => {
      mails.push(message);
      clock += 400;
      return Promise.resolve(sent);
    },
    code: () => CODE,
    token: () => 'unused-token',
    signIn: () => Promise.reject(new Error('a start signs no one in')),
  };
  return { env, deps, batches, mails, pauses };
}

/** A sign-up body accepts the current terms (shyden-labs/ShyTalk#142) unless it says otherwise: `terms: undefined` sends none. */
const withTerms = (body: unknown): unknown =>
  typeof body === 'object' &&
  body !== null &&
  !Array.isArray(body) &&
  (body as { purpose?: unknown }).purpose === 'sign-up' &&
  !('terms' in body)
    ? { ...body, terms: LEGAL_VERSION }
    : body;

const start = (body: unknown, method = 'POST', type = 'application/json'): Request =>
  new Request(`${ORIGIN}/api/app/email/start`, {
    method,
    headers: { 'content-type': type, 'cf-connecting-ip': '203.0.113.9' },
    ...(method === 'GET' ? {} : { body: typeof body === 'string' ? body : JSON.stringify(withTerms(body)) }),
  });

const answerOf = async (response: Response) => ({ status: response.status, body: await response.json() });

const SENT = { status: 202, body: { sent: true } };

describe('POST /api/app/email/start: refusals', () => {
  it('answers 405 to anything but POST', async () => {
    const { env, deps } = setting();
    const response = await handleEmailStart(start(undefined, 'GET'), env, deps);
    expect(response.status).toBe(405);
    expect(response.headers.get('allow')).toBe('POST');
  });

  it('answers 429 when the connection is over its code-mail limit, before reading the body', async () => {
    const { env, deps, batches } = setting({}, undefined, true);
    expect(await answerOf(await handleEmailStart(start('not json'), env, deps))).toEqual({ status: 429, body: { error: 'slow_down' } });
    expect(batches).toHaveLength(0);
  });

  it.each([
    ['not JSON', 'not json'],
    ['an array', [1]],
    ['null', null],
    ['a bad address', { email: 'nobody', purpose: 'sign-up' }],
    ['an unknown purpose', { email: 'a@example.test', purpose: 'log-in' }],
    ['an unknown locale', { email: 'a@example.test', purpose: 'sign-up', locale: 'fr' }],
  ])('answers 400 to %s, writing nothing', async (_name, body) => {
    const { env, deps, batches, mails } = setting();
    expect(await answerOf(await handleEmailStart(start(body), env, deps))).toEqual({ status: 400, body: { error: 'bad_request' } });
    expect(batches).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it('answers 400 to a body that is not sent as JSON', async () => {
    const { env, deps } = setting();
    const response = await handleEmailStart(start({ email: 'a@example.test', purpose: 'sign-up' }, 'POST', 'text/plain'), env, deps);
    expect(response.status).toBe(400);
  });
});

/**
 * Which limit a start counts against (shyden-labs/ShyTalk#718; Shyden 2026-12-27, "Per-account + 30/min cap"): a
 * sign-in mails a code, so it counts as every sign-in does (#400): against the account on its connection, 10 a minute,
 * and the connection alone, 60 a minute, so a class or a family on one connection is not locked out. Sign-up and
 * recovery mails keep the connection's 10 a minute. And every code mail, whatever its address, counts against the
 * connection's 30 a minute, so one connection cannot flood the mail.
 */
describe('POST /api/app/email/start: the limits a start counts against', () => {
  type Limit = 'SIGN_IN_LIMIT' | 'SIGN_IN_ADDRESS_LIMIT' | 'CODE_MAIL_LIMIT';
  const limitsOf = (env: EmailEnv, refuse: Partial<Record<Limit, (key: string) => boolean>> = {}) => {
    const keys: Record<Limit, string[]> = { SIGN_IN_LIMIT: [], SIGN_IN_ADDRESS_LIMIT: [], CODE_MAIL_LIMIT: [] };
    for (const name of Object.keys(keys) as Limit[])
      Object.assign(env, {
        [name]: {
          limit: ({ key }: { key: string }) => (keys[name].push(key), Promise.resolve({ success: !(refuse[name]?.(key) ?? false) })),
        },
      });
    return keys;
  };
  const SLOW_DOWN = { status: 429, body: { error: 'slow_down' } };

  it('counts a sign-in start against the account on its connection, the connection alone and the code mails', async () => {
    const { env, deps, mails } = setting({ userId: 'u-1' });
    const keys = limitsOf(env);
    expect(await answerOf(await handleEmailStart(start({ email: 'M@Example.test', purpose: 'sign-in' }), env, deps))).toEqual(SENT);
    expect(keys).toEqual({
      SIGN_IN_LIMIT: ['203.0.113.9|m@example.test'],
      SIGN_IN_ADDRESS_LIMIT: ['203.0.113.9'],
      CODE_MAIL_LIMIT: ['203.0.113.9'],
    });
    expect(mails).toHaveLength(1);
  });

  it.each(['sign-up', 'recovery'] as const)(
    "counts a %s start against the connection's 10 a minute and the code mails",
    async (purpose) => {
      const { env, deps } = setting();
      const keys = limitsOf(env);
      expect((await handleEmailStart(start({ email: 'new@example.test', purpose }), env, deps)).status).toBe(202);
      expect(keys).toEqual({ SIGN_IN_LIMIT: ['203.0.113.9'], SIGN_IN_ADDRESS_LIMIT: [], CODE_MAIL_LIMIT: ['203.0.113.9'] });
    },
  );

  it.each([
    ['its account on the connection', 'SIGN_IN_LIMIT'],
    ['the connection', 'SIGN_IN_ADDRESS_LIMIT'],
    ["the connection's code mails", 'CODE_MAIL_LIMIT'],
  ] as const)('answers 429 to a sign-in start when %s is over its limit, writing and mailing nothing', async (_name, limit) => {
    const { env, deps, batches, mails } = setting({ userId: 'u-1' });
    limitsOf(env, { [limit]: () => true });
    expect(await answerOf(await handleEmailStart(start({ email: 'm@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SLOW_DOWN);
    expect(batches).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it("answers 429 to a sign-up start when the connection's 10 a minute is spent, writing and mailing nothing", async () => {
    const { env, deps, batches, mails } = setting();
    limitsOf(env, { SIGN_IN_LIMIT: () => true });
    expect(await answerOf(await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up' }), env, deps))).toEqual(SLOW_DOWN);
    expect(batches).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it('lets a sign-in through while another account on the connection is over its own 10 a minute', async () => {
    const { env, deps, mails } = setting({ userId: 'u-2' });
    limitsOf(env, { SIGN_IN_LIMIT: (key) => key.endsWith('|busy@example.test') });
    expect(await answerOf(await handleEmailStart(start({ email: 'busy@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SLOW_DOWN);
    expect(await answerOf(await handleEmailStart(start({ email: 'other@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(1);
  });
});

/**
 * Joining accepts the terms first (shyden-labs/ShyTalk#142 AC1, AC3; Shyden 2026-12-26, contract basis): a sign-up
 * names the version of the legal pages its page showed, and nothing is read or sent without the current one.
 */
describe('POST /api/app/email/start: the terms', () => {
  it('refuses a sign-up without terms as a bad request, before anything is read or sent', async () => {
    const { env, deps, batches, mails } = setting();
    const body = { email: 'new@example.test', purpose: 'sign-up', terms: undefined };
    expect(await answerOf(await handleEmailStart(start(body), env, deps))).toEqual({ status: 400, body: { error: 'bad_request' } });
    expect(batches).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it.each([
    ['a number', 20261227],
    ['an empty string', ''],
    ['a list', [LEGAL_VERSION]],
  ])('refuses a sign-up whose terms are %s as a bad request', async (_name, terms) => {
    const { env, deps, batches } = setting();
    const answer = await answerOf(await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up', terms }), env, deps));
    expect(answer).toEqual({ status: 400, body: { error: 'bad_request' } });
    expect(batches).toHaveLength(0);
  });

  it('answers terms_changed to a sign-up naming other terms, reading and sending nothing', async () => {
    const { env, deps, batches, mails } = setting();
    const body = { email: 'new@example.test', purpose: 'sign-up', terms: '2026-11-23' };
    expect(await answerOf(await handleEmailStart(start(body), env, deps))).toEqual({ status: 409, body: { error: 'terms_changed' } });
    expect(batches).toHaveLength(0);
    expect(mails).toHaveLength(0);
  });

  it("stores the page's language with the terms on the code", async () => {
    const { env, deps, batches } = setting();
    await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up', locale: 'th' }), env, deps);
    expect(batches[1]?.[1]?.values.slice(5)).toEqual([LEGAL_VERSION, 'th', NOW]);
  });

  it.each(['sign-in', 'recovery'])('needs no terms for a %s', async (purpose) => {
    const { env, deps, mails } = setting({ userId: 'u-1' });
    expect(await answerOf(await handleEmailStart(start({ email: 'old@example.test', purpose }), env, deps))).toEqual(SENT);
    expect(mails[0]?.text).toContain(CODE);
  });
});

describe('POST /api/app/email/start: the per-address limit', () => {
  it('claims the send only while the address has fewer than 3 in 15 minutes and 10 in 24 hours', async () => {
    const { env, deps, batches } = setting();
    await handleEmailStart(start({ email: 'A@example.test', purpose: 'sign-up' }), env, deps);
    const hash = await addressHash(SECRET, 'a@example.test');
    const claim = batches[0]?.find(({ sql }) => sql.startsWith('INSERT INTO email_send'));
    expect(claim?.values).toEqual([hash, NOW, hash, NOW - 15 * 60_000, LIMIT_15_MIN, hash, NOW - 24 * 3_600_000, LIMIT_24_H]);
    // Every address's rows past 24 hours go, not only this one's: an address never used again keeps nothing.
    const pruned = batches[0]?.find(({ sql }) => sql.startsWith('DELETE FROM email_send'));
    expect(pruned).toEqual({ sql: 'DELETE FROM email_send WHERE at < ?', values: [NOW - 24 * 3_600_000] });
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('removes every code past its life on each start', async () => {
    const { env, deps, batches } = setting();
    await handleEmailStart(start({ email: 'a@example.test', purpose: 'sign-up' }), env, deps);
    expect(batches[0]?.find(({ sql }) => sql.startsWith('DELETE FROM email_code'))).toEqual({
      sql: 'DELETE FROM email_code WHERE expires_at < ?',
      values: [NOW],
    });
  });

  it.each([
    ['an address with an account', 'u-1'],
    ['an address without one', undefined],
  ])('answers 429 for %s over its limit, sending nothing', async (_name, userId) => {
    const { env, deps, mails, batches } = setting({ sendInserted: 0, ...(userId === undefined ? {} : { userId }) });
    const answer = await answerOf(await handleEmailStart(start({ email: 'a@example.test', purpose: 'sign-up' }), env, deps));
    expect(answer).toEqual({ status: 429, body: { error: 'slow_down' } });
    expect(mails).toHaveLength(0);
    expect(batches).toHaveLength(1);
  });
});

describe('POST /api/app/email/start: what is mailed', () => {
  it('mails a sign-up code to an address with no account, storing only its hashes', async () => {
    const { env, deps, mails, batches } = setting();
    expect(await answerOf(await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.to).toBe('new@example.test');
    expect(mails[0]?.text).toContain(CODE);
    const stored = batches[1] ?? [];
    expect(stored.map(({ sql }) => sql.split(' (')[0])).toEqual([
      'DELETE FROM email_code WHERE address_hash = ? AND purpose = ?',
      'INSERT INTO email_code',
    ]);
    const hash = await addressHash(SECRET, 'new@example.test');
    expect(stored[0]?.values).toEqual([hash, 'sign-up']);
    // The acceptance travels with the code (shyden-labs/ShyTalk#142 AC3): the version, the page's language, the time.
    expect(stored[1]?.values).toEqual([
      hash,
      'sign-up',
      expect.stringMatching(/^[0-9a-f]{64}$/),
      NOW + CODE_TTL_MS,
      NOW,
      LEGAL_VERSION,
      'en',
      NOW,
    ]);
    // Only the account lookup reads the plain address; no write holds it or the code.
    const writes = batches.flat().filter(({ sql }) => !sql.startsWith('SELECT'));
    expect(JSON.stringify(writes)).not.toContain('new@example.test');
    expect(JSON.stringify(batches)).not.toContain(CODE);
    expect(
      batches
        .flat()
        .filter(({ values }) => values.includes('new@example.test'))
        .map(({ sql }) => sql),
    ).toEqual(['SELECT id FROM "user" WHERE email = ?']);
  });

  it('mails an address that has an account a notice with no code, answering the same', async () => {
    const { env, deps, mails, batches } = setting({ userId: 'u-1' });
    expect(await answerOf(await handleEmailStart(start({ email: 'old@example.test', purpose: 'sign-up' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).not.toMatch(/\d{6}/);
    expect(mails[0]?.text).toContain(`${ORIGIN}/recover/`);
    expect(batches).toHaveLength(1);
  });

  it('mails a recovery code to an address that has an account', async () => {
    const { env, deps, mails, batches } = setting({ userId: 'u-1' });
    expect(await answerOf(await handleEmailStart(start({ email: 'old@example.test', purpose: 'recovery' }), env, deps))).toEqual(SENT);
    expect(mails[0]?.text).toContain(CODE);
    expect(batches[1]?.[1]?.values[1]).toBe('recovery');
    // A recovery accepts nothing: no terms on its code.
    expect(batches[1]?.[1]?.values.slice(5)).toEqual([null, null, null]);
  });

  // An email code signs in (shyden-labs/ShyTalk#677 AC3), under its own purpose.
  it('mails a sign-in code to an address that has an account, stored as a sign-in code', async () => {
    const { env, deps, mails, batches } = setting({ userId: 'u-1' });
    expect(await answerOf(await handleEmailStart(start({ email: 'old@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.text).toContain(CODE);
    expect(mails[0]?.text).toContain(t('en', 'email.signInIntro'));
    expect(batches[1]?.map(({ values }) => values[1])).toEqual(['sign-in', 'sign-in']);
    expect(batches[1]?.[1]?.values.slice(5)).toEqual([null, null, null]);
  });

  it('mails an address with no account a note with no code, answering the same, after the same floor', async () => {
    const { env, deps, mails, batches, pauses } = setting();
    expect(await answerOf(await handleEmailStart(start({ email: 'nobody@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(1);
    expect(mails[0]?.subject).toBe(t('en', 'email.noAccountSubject'));
    expect(mails[0]?.text).toBe(`${t('en', 'email.noAccountBody')}\n${ORIGIN}/sign-up/`);
    expect(batches).toHaveLength(1);
    expect(pauses).toEqual([START_ANSWER_FLOOR_MS - 400]);
  });

  it('mails a sign-in code while sign-ups are closed', async () => {
    const { env, deps, mails } = setting({ userId: 'u-1' }, { ok: true, messageId: 'm-1' }, false, false);
    expect(await answerOf(await handleEmailStart(start({ email: 'old@example.test', purpose: 'sign-in' }), env, deps))).toEqual(SENT);
    expect(mails[0]?.text).toContain(CODE);
  });

  it('sends nothing for a recovery of an address with no account, answering the same', async () => {
    const { env, deps, mails, batches } = setting();
    expect(await answerOf(await handleEmailStart(start({ email: 'nobody@example.test', purpose: 'recovery' }), env, deps))).toEqual(SENT);
    expect(mails).toHaveLength(0);
    expect(batches).toHaveLength(1);
  });

  it('answers 502 when a due send fails, never "sent"', async () => {
    const { env, deps } = setting({}, { ok: false, reason: 'unavailable' });
    const answer = await answerOf(await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up' }), env, deps));
    expect(answer).toEqual({ status: 502, body: { error: 'mail_failed' } });
  });

  it.each(LOCALES)('writes the mail in %s', async (locale) => {
    const { env, deps, mails } = setting();
    await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up', locale }), env, deps);
    expect(mails[0]?.subject).not.toBe('');
  });

  it('removes tokens past their life in the first batch', async () => {
    const { env, deps, batches } = setting();
    await handleEmailStart(start({ email: 'new@example.test', purpose: 'sign-up' }), env, deps);
    expect(batches[0]?.find(({ sql }) => sql === 'DELETE FROM one_time_token WHERE expires_at < ?')?.values).toEqual([NOW]);
  });
});

describe('POST /api/app/email/start: timing', () => {
  it('does not pause when the answer is already later than the floor', async () => {
    const { env, deps, pauses } = setting();
    const slow = {
      ...deps,
      send: async (message: MailMessage) => {
        await deps.send(message);
        for (let i = 0; i < 10; i += 1) await deps.pause(1_000);
        return { ok: true, messageId: 'm-slow' } as const;
      },
    };
    pauses.length = 0;
    await handleEmailStart(start({ email: 'a@example.test', purpose: 'sign-up' }), env, slow);
    expect(pauses).toEqual(Array.from({ length: 10 }, () => 1_000));
  });

  it.each([
    ['a code sent', {}, 'sign-up'],
    ['a notice sent', { userId: 'u-1' }, 'sign-up'],
    ['nothing sent', {}, 'recovery'],
    ['over the limit', { sendInserted: 0 }, 'sign-up'],
  ] as const)('answers no sooner than the floor when %s', async (_name, answers, purpose) => {
    const { env, deps } = setting(answers);
    const before = deps.now();
    await handleEmailStart(start({ email: 'a@example.test', purpose }), env, deps);
    expect(deps.now() - before).toBeGreaterThanOrEqual(START_ANSWER_FLOOR_MS);
  });
});

describe('emailDeps: what the routes use in production', () => {
  it("is the real clock, the closed-testing form's pause, a fresh code and token, and the sender, which answers a failure when mail is not set up", async () => {
    const { env, batches } = setting();
    const signIn = () => Promise.resolve(new Response(null));
    const deps = emailDeps(env, signIn, NOT_BUSY);
    expect(deps.signIn).toBe(signIn);
    expect(deps.busy).toBe(NOT_BUSY);
    expect(deps.now).toBe(Date.now);
    expect(deps.pause).toBe(pause);
    expect(deps.code()).toMatch(/^\d{6}$/);
    expect(deps.token()).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await deps.send({ to: 'a@example.test', subject: 's', text: 't' })).toEqual({ ok: false, reason: 'unavailable' });
    expect(batches.flat().some(({ values }) => values[2] === 'mail.failed')).toBe(true);
  });
});
