import { describe, expect, it } from 'vitest';
import { LEGAL_VERSION } from '../../apps/web/src/legal/legal.ts';
import { busyAnswer, SIGN_UPS_BUSY, signUpsOpen } from '../../workers/web/src/app/signups.ts';
import { secondsToReset } from '../../workers/web/src/app/busy.ts';
import { handleEmailStart, type EmailDeps, type EmailEnv } from '../../workers/web/src/app/email-routes.ts';
import { setupIdentityByHash, type SetupEnv } from '../../workers/web/src/app/setup-identity.ts';
import { startMessage } from '../../apps/web/src/account/answers.ts';
import { LOCALES, t } from '../../apps/web/src/i18n/t.ts';

/**
 * The sign-up switch (shyden-labs/ShyTalk#314; Shyden 2026-11-27, "Setting in GitHub"): each environment's
 * SIGNUPS_OPEN, set at deploy, turns organic sign-ups off and on. With it off, starting a sign-up and finishing
 * one are both refused with `sign_ups_closed`, and recovery and sign-in keep working. D1, the sender and the
 * clock are stood in.
 */

const NOW = 1_800_000_000_000;

interface Recorded {
  sql: string;
  values: unknown[];
}

/** A D1 stand-in: the account lookup finds `userId` when given; every other statement changes one row. */
function database(userId?: string) {
  const statements: Recorded[] = [];
  const DB = {
    prepare: (sql: string) => ({ bind: (...values: unknown[]) => ({ sql, values }) }),
    batch: (batch: unknown[]) => {
      statements.push(...(batch as Recorded[]));
      return Promise.resolve(
        (batch as Recorded[]).map(({ sql }) => {
          if (sql.startsWith('SELECT id FROM "user"'))
            return { meta: { changes: 0 }, results: userId === undefined ? [] : [{ id: userId }] };
          if (sql.startsWith('SELECT purpose'))
            return {
              meta: { changes: 0 },
              results: [
                {
                  purpose: 'sign-up',
                  user_id: null,
                  email: 'new@example.test',
                  expires_at: NOW + 60_000,
                  used_at: null,
                  // The terms its code carried (shyden-labs/ShyTalk#142).
                  terms_version: LEGAL_VERSION,
                  terms_locale: 'en',
                  terms_at: NOW - 1_000,
                },
              ],
            };
          if (sql.startsWith('SELECT id, completes_at')) return { meta: { changes: 0 }, results: [{ id: 7, completes_at: NOW - 1 }] };
          if (sql.startsWith('SELECT user_id FROM one_time_token')) return { meta: { changes: 0 }, results: [{ user_id: 'u-new' }] };
          return { meta: { changes: 1 }, results: [] };
        }),
      );
    },
  };
  return { DB, statements };
}

/** The busy gate stood in (shyden-labs/ShyTalk#428): answers `busy` and counts its calls. */
function gateSays(busy: boolean) {
  let asked = 0;
  return {
    busy: () => {
      asked += 1;
      return Promise.resolve(busy);
    },
    asked: () => asked,
  };
}

function start(
  purpose: 'sign-up' | 'recovery',
  SIGNUPS_OPEN: string | undefined,
  userId?: string,
  gate: ReturnType<typeof gateSays> = gateSays(false),
) {
  const { DB, statements } = database(userId);
  const mails: unknown[] = [];
  const env = {
    ENVIRONMENT_NAME: 'dev',
    SITE_ORIGIN: 'https://site.example.test',
    BETTER_AUTH_SECRET: 'a-unit-secret-long-enough-for-better-auth',
    DB,
    SIGN_IN_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    CODE_MAIL_LIMIT: { limit: () => Promise.resolve({ success: true }) },
    SIGNUPS_OPEN,
  } as unknown as EmailEnv;
  const deps: EmailDeps = {
    now: () => NOW,
    pause: () => Promise.resolve(),
    send: (message) => {
      mails.push(message);
      return Promise.resolve({ ok: true, messageId: 'm-1' });
    },
    code: () => '402913',
    signIn: () => Promise.reject(new Error('the switch signs no one in')),
    token: () => 'unused-token',
    busy: gate.busy,
  };
  const request = new Request('https://site.example.test/api/app/email/start', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'new@example.test', purpose, locale: 'en', ...(purpose === 'sign-up' ? { terms: LEGAL_VERSION } : {}) }),
  });
  return { answer: handleEmailStart(request, env, deps), mails, statements };
}

describe('signUpsOpen', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['TRUE', false],
    ['', false],
    [' true', false],
    [undefined, false],
  ] as const)('reads %j as %s', (value, open) => {
    expect(signUpsOpen({ SIGNUPS_OPEN: value })).toBe(open);
  });
});

describe('starting a sign-up', () => {
  it('answers 403 sign_ups_closed while sign-ups are closed, sending no mail and touching no table', async () => {
    const { answer, mails, statements } = start('sign-up', 'false');
    const response = await answer;
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'sign_ups_closed' });
    expect(mails).toEqual([]);
    expect(statements).toEqual([]);
  });

  it('sends a code while sign-ups are open', async () => {
    const { answer, mails } = start('sign-up', 'true');
    expect((await answer).status).toBe(202);
    expect(mails).toHaveLength(1);
  });

  it('recovery still sends a code while sign-ups are closed', async () => {
    const { answer, mails } = start('recovery', 'false', 'u-member');
    expect((await answer).status).toBe(202);
    expect(mails).toHaveLength(1);
  });
});

describe('the busy answer (shyden-labs/ShyTalk#428)', () => {
  it('is 503 busy, retried at 00:00 UTC (RFC 9110 section 10.2.3)', async () => {
    const now = new Date(NOW);
    const answer = busyAnswer(now);
    expect(answer.status).toBe(503);
    expect(answer.headers.get('retry-after')).toBe(String(secondsToReset(now)));
    expect(await answer.json()).toEqual(SIGN_UPS_BUSY);
    expect(SIGN_UPS_BUSY).toEqual({ error: 'busy' });
  });
});

describe('starting a sign-up while ShyTalk is busy (shyden-labs/ShyTalk#428)', () => {
  it('answers 503 busy with Retry-After, sending no mail and touching no table', async () => {
    const gate = gateSays(true);
    const { answer, mails, statements } = start('sign-up', 'true', undefined, gate);
    const response = await answer;
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe(String(secondsToReset(new Date(NOW))));
    expect(await response.json()).toEqual({ error: 'busy' });
    expect(mails).toEqual([]);
    expect(statements).toEqual([]);
    expect(gate.asked()).toBe(1);
  });

  it('sends a code when the gate says not busy', async () => {
    const gate = gateSays(false);
    const { answer, mails } = start('sign-up', 'true', undefined, gate);
    expect((await answer).status).toBe(202);
    expect(mails).toHaveLength(1);
    expect(gate.asked()).toBe(1);
  });

  it('sends a recovery code without asking the gate', async () => {
    const gate = gateSays(true);
    const { answer, mails } = start('recovery', 'true', 'u-member', gate);
    expect((await answer).status).toBe(202);
    expect(mails).toHaveLength(1);
    expect(gate.asked()).toBe(0);
  });

  it('does not ask the gate while sign-ups are closed', async () => {
    const gate = gateSays(true);
    const response = await start('sign-up', 'false', undefined, gate).answer;
    expect(response.status).toBe(403);
    expect(gate.asked()).toBe(0);
  });
});

describe('finishing a sign-up while ShyTalk is busy (shyden-labs/ShyTalk#428)', () => {
  const setupEnv = { ENVIRONMENT_NAME: 'dev', DB: database().DB, SIGNUPS_OPEN: 'true' } as unknown as SetupEnv;

  it('answers 503 busy with Retry-After', async () => {
    const gate = gateSays(true);
    const answer = await setupIdentityByHash(setupEnv, 'a-hash', { now: () => NOW, newId: () => 'u-new', busy: gate.busy });
    if (!(answer instanceof Response)) throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    expect(answer.status).toBe(503);
    expect(answer.headers.get('retry-after')).toBe(String(secondsToReset(new Date(NOW))));
    expect(await answer.json()).toEqual({ error: 'busy' });
    expect(gate.asked()).toBe(1);
  });

  it('finishes when the gate says not busy', async () => {
    const answer = await setupIdentityByHash(setupEnv, 'a-hash', { now: () => NOW, newId: () => 'u-new', busy: gateSays(false).busy });
    expect(answer).toMatchObject({ kind: 'sign-up', userId: 'u-new' });
  });
});

describe('finishing a sign-up', () => {
  const setupEnv = (SIGNUPS_OPEN: string | undefined) =>
    ({ ENVIRONMENT_NAME: 'dev', DB: database().DB, SIGNUPS_OPEN }) as unknown as SetupEnv;
  const deps = { now: () => NOW, newId: () => 'u-new', busy: () => Promise.resolve(false) };

  it('refuses to finish a sign-up while sign-ups are closed', async () => {
    const answer = await setupIdentityByHash(setupEnv('false'), 'a-hash', deps);
    if (!(answer instanceof Response)) throw new Error(`expected a refusal, got ${JSON.stringify(answer)}`);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toEqual({ error: 'sign_ups_closed' });
  });

  it('finishes a sign-up while sign-ups are open', async () => {
    expect(await setupIdentityByHash(setupEnv('true'), 'a-hash', deps)).toEqual({
      kind: 'sign-up',
      userId: 'u-new',
      email: 'new@example.test',
      tokenHash: 'a-hash',
      terms: { version: LEGAL_VERSION, locale: 'en', at: NOW - 1_000 },
    });
  });
});

describe('startMessage', () => {
  it.each([
    [202, 'sent'],
    [400, 'invalid'],
    [403, 'signUpsClosed'],
    // The terms changed since the page opened (shyden-labs/ShyTalk#142): the member reloads to read them.
    [409, 'termsChanged'],
    [429, 'tooMany'],
    [500, 'sendFailed'],
    // ShyTalk is busy (shyden-labs/ShyTalk#428): new sign-ups pause until 00:00 UTC.
    [503, 'busy'],
  ] as const)('answers %i with %s', (status, message) => {
    expect(startMessage(status)).toBe(message);
  });
});

describe('the busy line (shyden-labs/ShyTalk#428)', () => {
  it('says ShyTalk is busy, in English, with no "we"', () => {
    expect(t('en', 'account.busy')).toBe(
      'ShyTalk is busy right now. Please try again later. If you already have an account, you can still sign in.',
    );
  });

  it.each(LOCALES.filter((locale) => locale !== 'en'))('has its own %s line', (locale) => {
    const line = t(locale, 'account.busy');
    expect(line).not.toBe('');
    expect(line).not.toBe(t('en', 'account.busy'));
  });
});

describe('the sign-up page line', () => {
  it('says new sign-ups are closed, in English, with no "we"', () => {
    expect(t('en', 'account.signUpsClosed')).toBe(
      'New sign-ups are closed right now. If you already have an account, you can still sign in.',
    );
  });

  it.each(LOCALES.filter((locale) => locale !== 'en'))('has its own %s line', (locale) => {
    const line = t(locale, 'account.signUpsClosed');
    expect(line).not.toBe('');
    expect(line).not.toBe(t('en', 'account.signUpsClosed'));
  });
});
