/**
 * How the account pages reach the app's API (plan 7 Task 7,
 * shyden-labs/ShyTalk#133, #134): JSON in and out with the site's own
 * cookies. A lost connection answers status 0, which every page's answer
 * mapping reads as a failure.
 */
/** The website names itself on every app call; it has no version floor (shyden-labs/ShyTalk#77). */
const PLATFORM = { 'X-ShyTalk-Platform': 'web' };

export interface Answer {
  status: number;
  body: unknown;
}

/** `app` is the member API; `staff` the staff API (plan 6.1 Task 4, #77), which the same site session reaches. */
export type Api = 'app' | 'staff';

export async function call(path: string, body?: unknown, method: 'GET' | 'POST' | 'DELETE' = 'POST', api: Api = 'app'): Promise<Answer> {
  const init: RequestInit =
    method === 'POST'
      ? { method, credentials: 'same-origin', headers: { 'content-type': 'application/json', ...PLATFORM }, body: JSON.stringify(body) }
      : { method, credentials: 'same-origin', headers: PLATFORM };
  let response: Response;
  try {
    response = await fetch(`/api/${api}/${path}`, init);
  } catch {
    return { status: 0, body: null };
  }
  try {
    return { status: response.status, body: await response.json() };
  } catch {
    return { status: response.status, body: null };
  }
}
