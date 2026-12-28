import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { d1StaffFloorStore, handleStaffApi, type StaffDeps } from '../../workers/web/src/staff/floor-route.ts';
import { checkFloor, d1FloorStore } from '../../workers/web/src/app/floor.ts';
import { appHeaders } from '../support/app-headers.ts';
import { localDev, type LocalDevEnv } from './d1.ts';

/**
 * The staff floor API on a real D1 (plan 6.1 Task 4, shyden-labs/ShyTalk#77
 * AC3): the floor staff set is the one every app route reads, a lower floor
 * waits for `force`, a member is refused, and each move leaves its audit row.
 * The session is stood in, as tests/integration/methods.test.ts does; the
 * staff list is the environment's.
 */

let env: LocalDevEnv;
let dispose: () => Promise<void>;

beforeAll(async () => {
  ({ env, dispose } = await localDev());
  await env.DB.prepare('DELETE FROM app_floor').run();
});

afterAll(async () => {
  await env.DB.prepare('DELETE FROM app_floor').run();
  await dispose();
});

const ADMIN = 'u-staff-floor-admin';
const deps = (userId: string): StaffDeps => ({
  sessionOf: () => Promise.resolve({ sessionId: 's', userId, email: `${userId}@example.test`, createdAt: Date.now() }),
  staff: { STAFF_ADMINS: ADMIN },
  floors: d1StaffFloorStore({ ENVIRONMENT_NAME: env.ENVIRONMENT_NAME, DB: env.DB }),
  now: Date.now,
});
const post = (userId: string, body: unknown) =>
  handleStaffApi(
    new Request('https://site.example.test/api/staff/floor', {
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
    deps(userId),
  );
const read = async () => (await handleStaffApi(new Request('https://site.example.test/api/staff/floor'), deps(ADMIN))).json();
const appCall = (version: string) =>
  checkFloor(new Request('https://site.example.test/api/app/ui', { headers: appHeaders('android', version) }), d1FloorStore(env.DB));

describe('the staff floor on D1', () => {
  it('sets, reads, refuses a lower floor until forced, refuses a member, and audits each move', async () => {
    expect.soft((await post(ADMIN, { platform: 'android', version: '1.10.0' })).status).toBe(200);
    expect.soft(await read()).toEqual({ android: '1.10.0', ios: null });
    expect.soft((await appCall('1.9.0'))?.status).toBe(426);
    expect.soft(await appCall('1.10.0')).toBeNull();

    const lower = await post(ADMIN, { platform: 'android', version: '1.9.0' });
    expect.soft(lower.status).toBe(409);
    expect.soft(await lower.json()).toEqual({ error: 'floor_lower', current: '1.10.0' });
    expect.soft((await post(ADMIN, { platform: 'android', version: '1.9.0', force: true })).status).toBe(200);
    expect.soft(await appCall('1.9.0')).toBeNull();

    expect.soft((await post('u-staff-floor-member', { platform: 'android', version: '9.0.0' })).status).toBe(403);
    expect.soft(await read()).toEqual({ android: '1.9.0', ios: null });

    const { results } = await env.DB.prepare(
      "SELECT actor, action, subject, detail, environment FROM audit WHERE action = 'floor.set' AND actor = ? ORDER BY rowid",
    )
      .bind(`staff:${ADMIN}`)
      .all<{ actor: string; action: string; subject: string; detail: string; environment: string }>();
    expect.soft(results.map((row) => ({ ...row, detail: JSON.parse(row.detail) as unknown }))).toEqual([
      {
        actor: `staff:${ADMIN}`,
        action: 'floor.set',
        subject: 'app_floor',
        detail: { platform: 'android', from: null, to: '1.10.0', force: false },
        environment: 'dev',
      },
      {
        actor: `staff:${ADMIN}`,
        action: 'floor.set',
        subject: 'app_floor',
        detail: { platform: 'android', from: '1.10.0', to: '1.9.0', force: true },
        environment: 'dev',
      },
    ]);
  });
});
