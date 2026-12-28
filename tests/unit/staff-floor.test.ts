import { describe, it, expect } from 'vitest';
import {
  d1StaffFloorStore,
  handleStaffApi,
  type FloorChange,
  type StaffDeps,
  type StaffFloorStore,
} from '../../workers/web/src/staff/floor-route.ts';
import type { AppSession } from '../../workers/web/src/app/session.ts';
import { AUDIT_SQL } from '../../workers/web/src/audit.ts';

/**
 * The staff floor API (plan 6.1 Task 4, shyden-labs/ShyTalk#77 AC3): staff with
 * `floor.manage` read and move each phone platform's version floor; lowering
 * one needs `force: true`, since it lets back apps the floor shut out; every
 * move is audited in the same batch as the change.
 */

const ADMIN = 'u-admin';
const MEMBER = 'u-member';
const session = (userId: string): AppSession => ({ sessionId: `s-${userId}`, userId, email: `${userId}@example.test`, createdAt: 1 });

function memoryFloors(start: { android?: string; ios?: string } = {}): StaffFloorStore & { changes: FloorChange[] } {
  const rows: { android: string | null; ios: string | null } = { android: start.android ?? null, ios: start.ios ?? null };
  const changes: FloorChange[] = [];
  return {
    changes,
    read: () => Promise.resolve({ ...rows }),
    set(change) {
      changes.push(change);
      rows[change.platform] = change.to;
      return Promise.resolve();
    },
  };
}

const deps = (who: string | null, floors = memoryFloors()): StaffDeps & { floors: ReturnType<typeof memoryFloors> } => ({
  sessionOf: () => Promise.resolve(who === null ? null : session(who)),
  staff: { STAFF_ADMINS: ADMIN },
  floors,
  now: () => 1_700_000_000_000,
});

const request = (path: string, method = 'GET', body?: unknown, type = 'application/json'): Request =>
  new Request(`https://site.example.test${path}`, {
    method,
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body), headers: { 'content-type': type } }),
  });

const answer = async (response: Response): Promise<{ status: number; body: unknown }> => ({
  status: response.status,
  body: response.status === 405 ? response.headers.get('allow') : await response.json(),
});

describe('GET /api/staff/me', () => {
  it('lists an admin’s permissions', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/me'), deps(ADMIN)))).toEqual({
      status: 200,
      body: { permissions: ['floor.manage', 'docs.read'] },
    });
  });

  it('lists none for a member', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/me'), deps(MEMBER)))).toEqual({ status: 200, body: { permissions: [] } });
  });

  it('answers 401 signed out', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/me'), deps(null)))).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
  });

  it('answers 405 to a POST, naming GET', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/me', 'POST', {}), deps(ADMIN)))).toEqual({ status: 405, body: 'GET' });
  });
});

describe('GET /api/staff/floor', () => {
  it('reads both floors', async () => {
    const d = deps(ADMIN, memoryFloors({ android: '1.10.0' }));
    expect(await answer(await handleStaffApi(request('/api/staff/floor'), d))).toEqual({
      status: 200,
      body: { android: '1.10.0', ios: null },
    });
  });

  it('answers 403 without floor.manage', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/floor'), deps(MEMBER)))).toEqual({
      status: 403,
      body: { error: 'forbidden' },
    });
  });

  it('answers 401 signed out', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/floor'), deps(null)))).toEqual({
      status: 401,
      body: { error: 'signed_out' },
    });
  });

  it('answers 405 to a DELETE, naming GET and POST', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/floor', 'DELETE'), deps(ADMIN)))).toEqual({
      status: 405,
      body: 'GET, POST',
    });
  });
});

describe('POST /api/staff/floor', () => {
  it('sets a floor and audits who moved it, from what to what', async () => {
    const d = deps(ADMIN, memoryFloors({ android: '1.9.0' }));
    expect(await answer(await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'android', version: '1.10.0' }), d))).toEqual({
      status: 200,
      body: { platform: 'android', version: '1.10.0' },
    });
    expect(d.floors.changes).toEqual([
      { platform: 'android', from: '1.9.0', to: '1.10.0', force: false, by: ADMIN, at: 1_700_000_000_000 },
    ]);
  });

  it('sets a first floor where none was', async () => {
    const d = deps(ADMIN);
    await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'ios', version: '1.0.0' }), d);
    expect(d.floors.changes).toEqual([{ platform: 'ios', from: null, to: '1.0.0', force: false, by: ADMIN, at: 1_700_000_000_000 }]);
  });

  it('refuses to lower a floor without force, naming the current one, and changes nothing', async () => {
    const d = deps(ADMIN, memoryFloors({ android: '1.10.0' }));
    expect(await answer(await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'android', version: '1.9.0' }), d))).toEqual({
      status: 409,
      body: { error: 'floor_lower', current: '1.10.0' },
    });
    expect(d.floors.changes).toEqual([]);
  });

  it('lowers a floor with force: true, and audits the force', async () => {
    const d = deps(ADMIN, memoryFloors({ android: '1.10.0' }));
    const body = { platform: 'android', version: '1.9.0', force: true };
    expect((await handleStaffApi(request('/api/staff/floor', 'POST', body), d)).status).toBe(200);
    expect(d.floors.changes).toEqual([{ platform: 'android', from: '1.10.0', to: '1.9.0', force: true, by: ADMIN, at: 1_700_000_000_000 }]);
  });

  it('sets the same floor again without force', async () => {
    const d = deps(ADMIN, memoryFloors({ ios: '2.0.0' }));
    expect((await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'ios', version: '2.0.0' }), d)).status).toBe(200);
  });

  it('answers 403 without floor.manage, and changes nothing', async () => {
    const d = deps(MEMBER);
    expect(await answer(await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'ios', version: '9.0.0' }), d))).toEqual({
      status: 403,
      body: { error: 'forbidden' },
    });
    expect(d.floors.changes).toEqual([]);
  });

  it('answers 401 signed out', async () => {
    expect((await handleStaffApi(request('/api/staff/floor', 'POST', { platform: 'ios', version: '1.0.0' }), deps(null))).status).toBe(401);
  });

  it.each([
    ['the website', { platform: 'web', version: '1.0.0' }],
    ['an unknown platform', { platform: 'windows', version: '1.0.0' }],
    ['a version that is not MAJOR.MINOR.PATCH', { platform: 'ios', version: '1.0' }],
    ['a version with a leading zero', { platform: 'ios', version: '1.01.0' }],
    ['a version given as a number', { platform: 'ios', version: 1 }],
    ['force given as text', { platform: 'ios', version: '1.0.0', force: 'yes' }],
    ['an unknown field', { platform: 'ios', version: '1.0.0', note: 'x' }],
  ])('answers 400 to %s', async (_what, body) => {
    const d = deps(ADMIN);
    expect(await answer(await handleStaffApi(request('/api/staff/floor', 'POST', body), d))).toEqual({
      status: 400,
      body: { error: 'bad_floor' },
    });
    expect(d.floors.changes).toEqual([]);
  });

  it('answers 400 to a body that is not JSON, so a form on another site cannot post it', async () => {
    const d = deps(ADMIN);
    const form = request('/api/staff/floor', 'POST', 'platform=ios&version=1.0.0', 'application/x-www-form-urlencoded');
    expect(await answer(await handleStaffApi(form, d))).toEqual({ status: 400, body: { error: 'bad_floor' } });
    expect(d.floors.changes).toEqual([]);
  });
});

describe('POST /api/staff/floor from another site', () => {
  it('answers 400 to JSON sent as text/plain, which a form on another site can send without a preflight', async () => {
    const d = deps(ADMIN);
    const plain = request('/api/staff/floor', 'POST', { platform: 'ios', version: '1.0.0' }, 'text/plain');
    expect(await answer(await handleStaffApi(plain, d))).toEqual({ status: 400, body: { error: 'bad_floor' } });
    expect(d.floors.changes).toEqual([]);
  });
});

describe('the staff API', () => {
  it('answers 404 to a path it does not serve', async () => {
    expect(await answer(await handleStaffApi(request('/api/staff/other'), deps(ADMIN)))).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
  });
});

describe('d1StaffFloorStore', () => {
  const database = (rows: { platform: string; min_version: string }[]) => {
    const calls: { sql: string; values: unknown[] }[] = [];
    const batches: { sql: string; values: unknown[] }[][] = [];
    const statement = (sql: string, values: unknown[] = []) => ({
      sql,
      values,
      bind: (...bound: unknown[]) => {
        calls.push({ sql, values: bound });
        return statement(sql, bound);
      },
      all: () => Promise.resolve({ results: rows }),
    });
    return {
      calls,
      batches,
      prepare: (sql: string) => statement(sql),
      batch(statements: { sql: string; values: unknown[] }[]) {
        batches.push(statements.map(({ sql, values }) => ({ sql, values })));
        return Promise.resolve([]);
      },
    };
  };

  it('reads both platforms, a missing one as null', async () => {
    const db = database([{ platform: 'ios', min_version: '2.0.0' }]);
    expect(await d1StaffFloorStore({ ENVIRONMENT_NAME: 'dev', DB: db }).read()).toEqual({ android: null, ios: '2.0.0' });
  });

  it('writes the floor and its audit row in one batch', async () => {
    const db = database([]);
    const change: FloorChange = { platform: 'android', from: '1.9.0', to: '1.10.0', force: false, by: ADMIN, at: 5 };
    await d1StaffFloorStore({ ENVIRONMENT_NAME: 'dev', DB: db }).set(change);
    expect(db.batches).toHaveLength(1);
    const [upsert, audited] = db.batches[0] ?? [];
    expect(upsert?.sql).toMatch(
      /^INSERT INTO app_floor \(platform, min_version, set_at, set_by\) VALUES \(\?, \?, \?, \?\) ON CONFLICT\(platform\) DO UPDATE/,
    );
    expect(upsert?.values).toEqual(['android', '1.10.0', 5, `staff:${ADMIN}`]);
    expect(audited?.sql).toBe(AUDIT_SQL);
    expect(audited?.values.slice(1, 6)).toEqual([
      `staff:${ADMIN}`,
      'floor.set',
      'app_floor',
      JSON.stringify({ platform: 'android', from: '1.9.0', to: '1.10.0', force: false }),
      'dev',
    ]);
  });
});
