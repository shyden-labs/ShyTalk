/**
 * Today's usage of the Cloudflare account, read from its GraphQL Analytics API (shyden-labs/ShyTalk#428;
 * developers.cloudflare.com/analytics/graphql-api/). The free limits are per account, so the whole account is summed.
 * Any failure answers `null` ("unknown"), named in the log: unknown usage never pauses sign-ups.
 */
import { utcDay, type Usage } from './busy.ts';

export interface UsageEnv {
  CF_ACCOUNT_ID?: string | undefined;
  CF_ANALYTICS_TOKEN?: string | undefined;
}

const ENDPOINT = 'https://api.cloudflare.com/client/v4/graphql';
const TIMEOUT_MS = 5000;
const DAY_MS = 86_400_000;

const QUERY = `query Usage($account: string!, $start: Time!, $end: Time!, $date: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_lt: $end }) { sum { requests } }
    d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date: $date }) { sum { rowsRead rowsWritten } }
    durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date: $date }) { sum { requests } }
  } }
}`;

interface AccountUsage {
  workersInvocationsAdaptive?: { sum: { requests: number } }[];
  d1AnalyticsAdaptiveGroups?: { sum: { rowsRead: number; rowsWritten: number } }[];
  durableObjectsInvocationsAdaptiveGroups?: { sum: { requests: number } }[];
}

interface Answer {
  data?: { viewer?: { accounts?: AccountUsage[] } } | null;
  errors?: { message: string }[];
}

const sumOf = <T>(groups: T[] | undefined, pick: (group: T) => number): number =>
  (groups ?? []).reduce((total, group) => total + pick(group), 0);

function unreadable(reason: string): null {
  console.warn('busy: analytics unreadable', reason);
  return null;
}

async function ask(env: { CF_ACCOUNT_ID: string; CF_ANALYTICS_TOKEN: string }, now: Date, fetcher: typeof fetch): Promise<Answer | string> {
  const date = utcDay(now);
  const start = new Date(`${date}T00:00:00.000Z`);
  const end = new Date(start.getTime() + DAY_MS);
  try {
    const response = await fetcher(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: QUERY,
        variables: { account: env.CF_ACCOUNT_ID, start: start.toISOString(), end: end.toISOString(), date },
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) return `HTTP ${String(response.status)}`;
    return (await response.json()) as Answer;
  } catch (error) {
    return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  }
}

export async function readUsage(env: UsageEnv, now: Date, fetcher: typeof fetch = fetch): Promise<Usage | null> {
  const { CF_ACCOUNT_ID, CF_ANALYTICS_TOKEN } = env;
  if (!CF_ACCOUNT_ID || !CF_ANALYTICS_TOKEN) return null;
  const answer = await ask({ CF_ACCOUNT_ID, CF_ANALYTICS_TOKEN }, now, fetcher);
  if (typeof answer === 'string') return unreadable(answer);
  if (answer.errors !== undefined && answer.errors.length > 0) {
    return unreadable(`GraphQL: ${answer.errors.map((error) => error.message).join('; ')}`);
  }
  const account = answer.data?.viewer?.accounts?.[0];
  if (account === undefined) return unreadable('no account in the answer');
  return {
    workersRequests: sumOf(account.workersInvocationsAdaptive, (group) => group.sum.requests),
    d1RowsRead: sumOf(account.d1AnalyticsAdaptiveGroups, (group) => group.sum.rowsRead),
    d1RowsWritten: sumOf(account.d1AnalyticsAdaptiveGroups, (group) => group.sum.rowsWritten),
    doRequests: sumOf(account.durableObjectsInvocationsAdaptiveGroups, (group) => group.sum.requests),
  };
}
