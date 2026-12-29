import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { tokenHash } from '../../workers/web/src/app/email-code.ts';
import { setupIdentity, type SetupEnv } from '../../workers/web/src/app/setup-identity.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/** The busy gate (shyden-labs/ShyTalk#428) saying sign-ups are open. */
const NOT_BUSY = (): Promise<boolean> => Promise.resolve(false);

/**
 * Who is setting up, on a real D1 (plan 7 Task 2, shyden-labs/ShyTalk#134):
 * one sign-up token used from two tabs at one moment names one member.
 */

let local: LocalDevEnv;
let dispose: () => Promise<void>;
let env: SetupEnv;

beforeAll(async () => {
  ({ env: local, dispose } = await localDev());
  env = { ENVIRONMENT_NAME: 'dev', DB: local.DB, SIGNUPS_OPEN: 'true' } as unknown as SetupEnv;
});

afterAll(async () => {
  await dispose();
});

describe('setupIdentity on D1', () => {
  it('names one member when one sign-up token is used twice at once', async () => {
    // A sign-up token carries the terms its code held (shyden-labs/ShyTalk#142).
    await local.DB.prepare(
      "INSERT INTO one_time_token (token_hash, purpose, user_id, email, expires_at, terms_version, terms_locale, terms_at) VALUES (?, 'sign-up', NULL, ?, ?, '2026-12-27', 'en', ?)",
    )
      .bind(await tokenHash('two-tabs'), 'two-tabs@example.test', Date.now() + 600_000, Date.now())
      .run();
    let made = 0;
    const deps = { now: Date.now, newId: () => `u-tab-${String((made += 1))}`, busy: NOT_BUSY };
    const [first, second] = await Promise.all([setupIdentity(env, null, 'two-tabs', deps), setupIdentity(env, null, 'two-tabs', deps)]);
    expect(first).toMatchObject({ kind: 'sign-up' });
    expect(second).toMatchObject({ kind: 'sign-up' });
    expect((first as { userId: string }).userId).toBe((second as { userId: string }).userId);
  });
});
