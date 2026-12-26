import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { handleAppApi } from '../../workers/web/src/app/router.ts';
import type { WebEnv } from '../../workers/web/src/web.ts';
import { appHeaders } from '../support/app-headers.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * The version floor on a real D1 (plan 6.1 Task 3, shyden-labs/ShyTalk#77
 * AC1-2): the table migrations/0014_app_floor.sql makes, read by the app
 * router before any app route answers.
 */

let env: LocalDevEnv;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ env, dispose } = await localDev());
});

afterEach(async () => {
  await env.DB.prepare('DELETE FROM app_floor').run();
});

afterAll(async () => {
  await dispose();
});

const setFloor = (platform: string, version: string) =>
  env.DB.prepare('INSERT INTO app_floor (platform, min_version, set_at, set_by) VALUES (?, ?, ?, ?)')
    .bind(platform, version, Date.now(), 'ci:integration')
    .run();

const ui = (headers: Record<string, string>) =>
  handleAppApi(new Request('https://site.example.test/api/app/ui', { headers }), env as unknown as WebEnv);

describe('the version floor on D1', () => {
  it('refuses an app under its floor on an app route, naming the floor', async () => {
    await setFloor('android', '1.10.0');
    const answer = await ui(appHeaders('android', '1.9.0'));
    expect(answer.status).toBe(426);
    expect(await answer.json()).toEqual({ error: 'update_required', floor: '1.10.0' });
  });

  it('lets an app at its floor through to the route', async () => {
    await setFloor('android', '1.10.0');
    expect((await ui(appHeaders('android', '1.10.0'))).status).not.toBe(426);
  });

  it('refuses a call naming no platform', async () => {
    expect((await ui({})).status).toBe(426);
  });

  it('keeps the website out of the table', async () => {
    await expect(setFloor('web', '1.0.0')).rejects.toThrow(/CHECK constraint failed/);
  });
});
