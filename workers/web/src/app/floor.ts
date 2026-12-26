/**
 * The version floor on every app route (plan 6.1 Task 3, shyden-labs/ShyTalk#77;
 * app-shell design 5.2): every call names its platform, and a phone app its
 * version, which must be at least its platform's floor in `app_floor`. A call
 * under it, or one that names no platform or no valid version, gets one
 * distinct refusal, 426, which the app answers with the sealed update screen.
 */
import { json } from '../http.ts';

export const PLATFORM_HEADER = 'X-ShyTalk-Platform';
export const VERSION_HEADER = 'X-ShyTalk-Version';

/** The website names itself `web`: it deploys with the server, so it needs no version and has no floor. */
export const PLATFORMS = ['android', 'ios', 'web'] as const;
type AppPlatform = 'android' | 'ios';

/** The only route an app reaches without naming itself. */
const EXEMPT = new Set(['/api/app/health']);

export type Version = readonly [number, number, number];

/** MAJOR.MINOR.PATCH, numbers without leading zeros (SemVer 2.0.0, section 2). */
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export function parseVersion(text: string): Version | null {
  const match = SEMVER.exec(text);
  return match === null ? null : [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Numeric order, so 1.9.0 comes before 1.10.0. */
export function compareVersions(a: Version, b: Version): -1 | 0 | 1 {
  for (let at = 0; at < 3; at += 1) {
    if (a[at] !== b[at]) return (a[at] as number) < (b[at] as number) ? -1 : 1;
  }
  return 0;
}

export interface FloorStore {
  floor(platform: AppPlatform): Promise<string | null>;
}

/** The part of D1 the floor reads, in the `bind(...).all()` shape the UI store uses. */
export interface FloorDatabase {
  prepare(sql: string): { bind(...values: unknown[]): { all(): Promise<{ results: { min_version: string }[] }> } };
}

export function d1FloorStore(db: FloorDatabase): FloorStore {
  return {
    async floor(platform) {
      const { results } = await db.prepare('SELECT min_version FROM app_floor WHERE platform = ?').bind(platform).all();
      return results[0]?.min_version ?? null;
    },
  };
}

/** An app too old to name itself has no floor of its own to name, so it is told the lowest. */
const updateRequired = (floor: string): Response => json(426, { error: 'update_required', floor });

/** The refusal for a call under its floor, or null to let it through. */
export async function checkFloor(request: Request, store: FloorStore): Promise<Response | null> {
  if (EXEMPT.has(new URL(request.url).pathname)) return null;
  const platform = request.headers.get(PLATFORM_HEADER);
  if (platform === 'web') return null;
  if (platform !== 'android' && platform !== 'ios') return updateRequired('0.0.0');
  const version = parseVersion(request.headers.get(VERSION_HEADER) ?? '');
  if (version === null) return updateRequired('0.0.0');
  const floorText = await store.floor(platform);
  // Only the staff floor page writes the table, and it validates; a bad row lets apps through rather than lock every one out.
  const floor = floorText === null ? null : parseVersion(floorText);
  return floor !== null && floorText !== null && compareVersions(version, floor) < 0 ? updateRequired(floorText) : null;
}
