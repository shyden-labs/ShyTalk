/**
 * The staff floor API (plan 6.1 Task 4, shyden-labs/ShyTalk#77 AC3): staff with
 * `floor.manage` read and move each phone platform's version floor, which
 * every app route holds callers to (`../app/floor.ts`). Lowering a floor needs
 * `force: true`, since it lets back apps the floor shut out; every move is
 * audited in the same batch as the change.
 *
 *   GET  /api/staff/me     -> { permissions }
 *   GET  /api/staff/floor  -> { android, ios }
 *   POST /api/staff/floor  { platform, version, force? } -> { platform, version }
 */
import { json } from '../http.ts';
import { audit, type AuditEnv } from '../audit.ts';
import { compareVersions, parseVersion } from '../app/floor.ts';
import { signedOut, type AppSession } from '../app/session.ts';
import { objectBody } from '../app/email-routes.ts';
import { can, permissionsOf, type StaffEnv } from './permissions.ts';

type Platform = 'android' | 'ios';

/** One move of a floor, as the store writes it and audits it. */
export interface FloorChange {
  platform: Platform;
  from: string | null;
  to: string;
  force: boolean;
  /** The staff member's user id. */
  by: string;
  at: number;
}

export interface StaffFloorStore {
  read(): Promise<{ android: string | null; ios: string | null }>;
  set(change: FloorChange): Promise<void>;
}

export interface StaffDeps {
  sessionOf: (request: Request) => Promise<AppSession | null>;
  staff: StaffEnv;
  floors: StaffFloorStore;
  now: () => number;
}

const ME = '/api/staff/me';
const FLOOR = '/api/staff/floor';

/** Every path the staff API answers (shyden-labs/ShyTalk#100). */
export const STAFF_ROUTES: readonly string[] = [ME, FLOOR];

const notAllowed = (allow: string): Response => new Response(null, { status: 405, headers: { allow } });
const forbidden = (): Response => json(403, { error: 'forbidden' });
const badFloor = (): Response => json(400, { error: 'bad_floor' });

export async function handleStaffApi(request: Request, deps: StaffDeps): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (pathname === ME) {
    if (request.method !== 'GET') return notAllowed('GET');
    const session = await deps.sessionOf(request);
    return session === null ? signedOut() : json(200, { permissions: permissionsOf(session.userId, deps.staff) });
  }
  if (pathname !== FLOOR) return json(404, { error: 'not_found' });
  if (request.method !== 'GET' && request.method !== 'POST') return notAllowed('GET, POST');
  const session = await deps.sessionOf(request);
  if (session === null) return signedOut();
  if (!can(session.userId, 'floor.manage', deps.staff)) return forbidden();
  if (request.method === 'GET') return json(200, await deps.floors.read());
  return setFloor(request, session.userId, deps);
}

const FIELDS = new Set(['platform', 'version', 'force']);

/** The move a body asks for, or null when it is not exactly `{ platform, version, force? }`. */
function wanted(body: Record<string, unknown> | null): { platform: Platform; version: string; force: boolean } | null {
  if (body === null || Object.keys(body).some((key) => !FIELDS.has(key))) return null;
  const { platform, version, force = false } = body;
  if (platform !== 'android' && platform !== 'ios') return null;
  if (typeof version !== 'string' || parseVersion(version) === null || typeof force !== 'boolean') return null;
  return { platform, version, force };
}

async function setFloor(request: Request, by: string, deps: StaffDeps): Promise<Response> {
  // JSON only: a form on another site cannot send it without a CORS preflight.
  const move = wanted(await objectBody(request));
  if (move === null) return badFloor();
  const current = (await deps.floors.read())[move.platform];
  const currentVersion = current === null ? null : parseVersion(current);
  const target = parseVersion(move.version) as readonly [number, number, number];
  if (currentVersion !== null && current !== null && compareVersions(target, currentVersion) < 0 && !move.force)
    return json(409, { error: 'floor_lower', current });
  await deps.floors.set({ platform: move.platform, from: current, to: move.version, force: move.force, by, at: deps.now() });
  return json(200, { platform: move.platform, version: move.version });
}

/** The part of D1 the store uses. */
export interface StaffFloorDatabase<Statement = unknown> {
  prepare(sql: string): {
    bind(...values: unknown[]): Statement;
    all(): Promise<{ results: { platform: string; min_version: string }[] }>;
  };
  batch(statements: Statement[]): Promise<unknown>;
}

const UPSERT =
  'INSERT INTO app_floor (platform, min_version, set_at, set_by) VALUES (?, ?, ?, ?) ' +
  'ON CONFLICT(platform) DO UPDATE SET min_version = excluded.min_version, set_at = excluded.set_at, set_by = excluded.set_by';

export function d1StaffFloorStore<Statement>(env: { DB: StaffFloorDatabase<Statement> } & AuditEnv<Statement>): StaffFloorStore {
  return {
    async read() {
      const { results } = await env.DB.prepare('SELECT platform, min_version FROM app_floor').all();
      const of = (platform: Platform) => results.find((row) => row.platform === platform)?.min_version ?? null;
      return { android: of('android'), ios: of('ios') };
    },
    async set(change) {
      const actor = `staff:${change.by}`;
      await env.DB.batch([
        env.DB.prepare(UPSERT).bind(change.platform, change.to, change.at, actor),
        audit(env, {
          actor,
          action: 'floor.set',
          subject: 'app_floor',
          detail: { platform: change.platform, from: change.from, to: change.to, force: change.force },
        }),
      ]);
    },
  };
}
