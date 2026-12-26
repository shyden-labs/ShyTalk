import { describe, it, expect } from 'vitest';
import {
  checkFloor,
  compareVersions,
  d1FloorStore,
  parseVersion,
  PLATFORMS,
  type FloorDatabase,
  type FloorStore,
} from '../../workers/web/src/app/floor.ts';
import { handleAppApi } from '../../workers/web/src/app/router.ts';
import type { WebEnv } from '../../workers/web/src/web.ts';
import { appHeaders, PLATFORM_HEADER, VERSION_HEADER } from '../support/app-headers.ts';

/**
 * The version floor on every app route (plan 6.1 Task 3, shyden-labs/ShyTalk#77
 * AC1-2): an app names its platform and version on every call, and one below
 * its platform's floor gets one distinct refusal, 426, which the app answers
 * with the sealed update screen. Health alone is exempt; the website names
 * itself `web`, which has no floor, since it deploys with the server.
 */

const floors = (rows: Partial<Record<'android' | 'ios', string>>): FloorStore & { asked: string[] } => {
  const asked: string[] = [];
  return {
    asked,
    floor(platform) {
      asked.push(platform);
      return Promise.resolve(rows[platform] ?? null);
    },
  };
};

const call = (path: string, headers: Record<string, string> = {}): Request => new Request(`https://site.example.test${path}`, { headers });

const refusal = async (answer: Response | null): Promise<{ status: number; body: unknown }> => {
  if (answer === null) throw new Error('the call was let through');
  return { status: answer.status, body: await answer.json() };
};

const UPDATE_ANY = { status: 426, body: { error: 'update_required', floor: '0.0.0' } };

describe('the app headers', () => {
  it('names the platform and the version', () => {
    expect([PLATFORM_HEADER, VERSION_HEADER]).toEqual(['X-ShyTalk-Platform', 'X-ShyTalk-Version']);
    expect(appHeaders('android', '1.0.0')).toEqual({ 'X-ShyTalk-Platform': 'android', 'X-ShyTalk-Version': '1.0.0' });
  });

  it('names the website without a version', () => {
    expect(appHeaders('web')).toEqual({ 'X-ShyTalk-Platform': 'web' });
  });

  it('knows three platforms', () => {
    expect(PLATFORMS).toEqual(['android', 'ios', 'web']);
  });
});

describe('checkFloor (AC1: who must name itself)', () => {
  it('refuses a call naming no platform', async () => {
    expect(await refusal(await checkFloor(call('/api/app/ui'), floors({})))).toEqual(UPDATE_ANY);
  });

  it('refuses an unknown platform', async () => {
    expect(await refusal(await checkFloor(call('/api/app/ui', appHeaders('windows' as 'web')), floors({})))).toEqual(UPDATE_ANY);
  });

  it('refuses an app naming no version', async () => {
    expect(await refusal(await checkFloor(call('/api/app/ui', { [PLATFORM_HEADER]: 'android' }), floors({})))).toEqual(UPDATE_ANY);
  });

  it.each(['1.9', 'v1.9.0', '1.09.0', '1.9.0.1', '', ' 1.9.0', '1.9.-0'])('refuses the malformed version %j', async (version) => {
    expect(await refusal(await checkFloor(call('/api/app/ui', appHeaders('ios', version)), floors({})))).toEqual(UPDATE_ANY);
  });

  it('lets health through with no headers', async () => {
    expect(await checkFloor(call('/api/app/health'), floors({ android: '9.0.0' }))).toBeNull();
  });

  it('holds the deploy announce call to the floor like any other route', async () => {
    expect(await refusal(await checkFloor(call('/api/app/live/announce'), floors({})))).toEqual(UPDATE_ANY);
  });

  it('lets the website through with no version and never reads a floor for it', async () => {
    const store = floors({ android: '9.0.0', ios: '9.0.0' });
    expect(await checkFloor(call('/api/app/ui', appHeaders('web')), store)).toBeNull();
    expect(store.asked).toEqual([]);
  });
});

describe('checkFloor (AC2: the floor, compared by number)', () => {
  it('refuses an app under its floor, naming the floor', async () => {
    const answer = await checkFloor(call('/api/app/ui', appHeaders('android', '1.9.0')), floors({ android: '1.10.0' }));
    expect(answer?.headers.get('content-type')).toBe('application/json');
    expect(await refusal(answer)).toEqual({ status: 426, body: { error: 'update_required', floor: '1.10.0' } });
  });

  it('lets an app at its floor through', async () => {
    expect(await checkFloor(call('/api/app/ui', appHeaders('android', '1.10.0')), floors({ android: '1.10.0' }))).toBeNull();
  });

  it('lets an app above its floor through', async () => {
    expect(await checkFloor(call('/api/app/ui', appHeaders('android', '1.10.1')), floors({ android: '1.10.0' }))).toBeNull();
  });

  it('reads the floor of the platform the app names', async () => {
    const store = floors({ android: '9.0.0' });
    expect(await checkFloor(call('/api/app/ui', appHeaders('ios', '1.0.0')), store)).toBeNull();
    expect(store.asked).toEqual(['ios']);
  });

  it('lets an app through when its platform has no floor', async () => {
    expect(await checkFloor(call('/api/app/ui', appHeaders('ios', '0.0.1')), floors({}))).toBeNull();
  });

  it('lets apps through past a floor row that is not MAJOR.MINOR.PATCH, rather than lock every app out', async () => {
    expect(await checkFloor(call('/api/app/ui', appHeaders('android', '0.0.1')), floors({ android: '1.10' }))).toBeNull();
  });
});

describe('parseVersion and compareVersions', () => {
  it('reads MAJOR.MINOR.PATCH as numbers', () => {
    expect(parseVersion('1.10.0')).toEqual([1, 10, 0]);
    expect(parseVersion('0.0.0')).toEqual([0, 0, 0]);
  });

  it.each(['1.9', 'v1.9.0', '1.09.0', '01.9.0', '1.9.00', '1.9.0-beta', 'a.b.c'])('reads %j as no version', (text) => {
    expect(parseVersion(text)).toBeNull();
  });

  it.each([
    [[1, 9, 0], [1, 10, 0], -1],
    [[1, 10, 0], [1, 10, 0], 0],
    [[2, 0, 0], [1, 99, 99], 1],
    [[1, 2, 3], [1, 2, 4], -1],
    [[1, 3, 0], [1, 2, 9], 1],
  ] as const)('compares %j with %j as %i', (a, b, order) => {
    expect(compareVersions(a, b)).toBe(order);
  });
});

describe('d1FloorStore', () => {
  const database = (rows: { min_version: string }[]): FloorDatabase & { sql: string[]; bound: unknown[][] } => {
    const sql: string[] = [];
    const bound: unknown[][] = [];
    return {
      sql,
      bound,
      prepare(text: string) {
        sql.push(text);
        return {
          bind(...values: unknown[]) {
            bound.push(values);
            return { all: () => Promise.resolve({ results: rows }) };
          },
        };
      },
    };
  };

  it('reads the platform row', async () => {
    const db = database([{ min_version: '1.10.0' }]);
    expect(await d1FloorStore(db).floor('android')).toBe('1.10.0');
    expect(db.sql).toEqual(['SELECT min_version FROM app_floor WHERE platform = ?']);
    expect(db.bound).toEqual([['android']]);
  });

  it('reads no row as no floor', async () => {
    expect(await d1FloorStore(database([])).floor('ios')).toBeNull();
  });
});

describe('the app router holds every route to the floor', () => {
  /** A D1 stand-in with no floor rows, recording each statement it is asked for. */
  const d1 = (rows: { min_version: string }[] = []) => {
    const sql: string[] = [];
    const statement = (text: string) => ({
      bind: () => statement(text),
      all: () => Promise.resolve({ results: text.includes('app_floor') ? rows : [] }),
      first: () => Promise.resolve(null),
      run: () => Promise.resolve({}),
    });
    return {
      sql,
      prepare(text: string) {
        sql.push(text);
        return statement(text);
      },
      batch: () => Promise.resolve([]),
      exec: () => Promise.resolve({}),
    };
  };

  it('answers 426 on /api/app/ui before the UI store is read', async () => {
    const db = d1();
    const answer = await handleAppApi(call('/api/app/ui'), { ENVIRONMENT_NAME: 'dev', DB: db } as unknown as WebEnv);
    expect(answer.status).toBe(426);
    expect(db.sql.some((text) => text.includes('ui_documents'))).toBe(false);
  });

  it('answers 426 to an app under its floor, from the floor table', async () => {
    const db = d1([{ min_version: '2.0.0' }]);
    const answer = await handleAppApi(call('/api/app/ui', appHeaders('ios', '1.0.0')), {
      ENVIRONMENT_NAME: 'dev',
      DB: db,
    } as unknown as WebEnv);
    expect(await refusal(answer)).toEqual({ status: 426, body: { error: 'update_required', floor: '2.0.0' } });
  });

  it('goes on to the route when no full D1 is bound, since then no platform has a floor', async () => {
    const answer = await handleAppApi(call('/api/app/ui', appHeaders('android', '1.0.0')), { ENVIRONMENT_NAME: 'dev' } as WebEnv);
    expect(await refusal(answer)).toEqual({ status: 503, body: { error: 'ui_unavailable' } });
  });
});
