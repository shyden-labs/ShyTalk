/**
 * What the staff floor page says for each staff API answer (plan 6.1 Task 4,
 * shyden-labs/ShyTalk#77 AC4). Only a 200 may say a floor was set; a lower
 * floor names the current one, so the page can offer "Set it anyway";
 * anything unexpected, a lost connection (status 0) included, reads as a failure.
 */

/** The one permission this page needs (`workers/web/src/staff/permissions.ts`). */
const FLOOR_MANAGE = 'floor.manage';

export type AccessState = 'allowed' | 'notAllowed' | 'signedOut' | 'failed';

export type FloorAnswer = { message: 'saved' | 'invalid' | 'signedOut' | 'notAllowed' | 'failed' } | { message: 'lower'; current: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Who may use the page, from `GET /api/staff/me`'s answer. */
export function accessState(status: number, body: unknown): AccessState {
  if (status === 401) return 'signedOut';
  if (status === 403) return 'notAllowed';
  if (status !== 200 || !isRecord(body) || !Array.isArray(body.permissions)) return 'failed';
  return body.permissions.includes(FLOOR_MANAGE) ? 'allowed' : 'notAllowed';
}

/** What `POST /api/staff/floor`'s answer means for the person who set it. */
export function floorMessage(status: number, body: unknown): FloorAnswer {
  if (status === 200) return { message: 'saved' };
  if (status === 400) return { message: 'invalid' };
  if (status === 401) return { message: 'signedOut' };
  if (status === 403) return { message: 'notAllowed' };
  if (status === 409 && isRecord(body) && typeof body.current === 'string') return { message: 'lower', current: body.current };
  return { message: 'failed' };
}
