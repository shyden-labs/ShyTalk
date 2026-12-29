import { afterEach, describe, expect, it, vi } from 'vitest';
import { readUsage } from '../../workers/web/src/app/cloudflare-usage.ts';

/**
 * Reading today's usage from Cloudflare's GraphQL Analytics API (shyden-labs/ShyTalk#428). fetch is stood in. Any
 * failure answers null, named in the log: unknown usage never pauses sign-ups.
 */

const ENV = { CF_ACCOUNT_ID: 'account-1', CF_ANALYTICS_TOKEN: 'token-1' };
const NOW = new Date('2026-12-29T13:00:00Z');

const ANSWER = {
  data: {
    viewer: {
      accounts: [
        {
          workersInvocationsAdaptive: [{ sum: { requests: 10 } }, { sum: { requests: 5 } }],
          d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 100, rowsWritten: 7 } }, { sum: { rowsRead: 1, rowsWritten: 1 } }],
          durableObjectsInvocationsAdaptiveGroups: [{ sum: { requests: 3 } }, { sum: { requests: 4 } }],
        },
      ],
    },
  },
};

function fetcherAnswering(outcome: Response | Error) {
  return vi.fn<typeof fetch>(() => (outcome instanceof Error ? Promise.reject(outcome) : Promise.resolve(outcome)));
}

function quietWarnings() {
  return vi.spyOn(console, 'warn').mockImplementation(() => undefined);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('readUsage', () => {
  it("adds up the day's usage across every group", async () => {
    expect(await readUsage(ENV, NOW, fetcherAnswering(Response.json(ANSWER)))).toEqual({
      workersRequests: 15,
      d1RowsRead: 101,
      d1RowsWritten: 8,
      doRequests: 7,
    });
  });

  it("asks once, with the token, for the account's whole UTC day", async () => {
    const fetcher = fetcherAnswering(Response.json(ANSWER));
    await readUsage(ENV, NOW, fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(url).toBe('https://api.cloudflare.com/client/v4/graphql');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer token-1');
    const sent = JSON.parse(init?.body as string) as { query: string; variables: Record<string, string> };
    expect(sent.variables).toEqual({
      account: 'account-1',
      start: '2026-12-29T00:00:00.000Z',
      end: '2026-12-30T00:00:00.000Z',
      date: '2026-12-29',
    });
    expect(sent.query).toContain('workersInvocationsAdaptive');
    expect(sent.query).toContain('d1AnalyticsAdaptiveGroups');
    expect(sent.query).toContain('durableObjectsInvocationsAdaptiveGroups');
  });

  it('gives up after 5 s', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const fetcher = fetcherAnswering(Response.json(ANSWER));
    await readUsage(ENV, NOW, fetcher);
    expect(timeout).toHaveBeenCalledWith(5000);
    expect(fetcher.mock.calls[0]?.[1]?.signal).toBe(timeout.mock.results[0]?.value);
  });

  it.each([{ CF_ACCOUNT_ID: 'account-1' }, { CF_ANALYTICS_TOKEN: 'token-1' }, { CF_ACCOUNT_ID: '', CF_ANALYTICS_TOKEN: 'token-1' }])(
    'answers null without asking when the account or token is missing (%j)',
    async (env) => {
      const fetcher = fetcherAnswering(Response.json(ANSWER));
      expect(await readUsage(env, NOW, fetcher)).toBeNull();
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it('answers null on HTTP 401, naming it', async () => {
    const warn = quietWarnings();
    expect(await readUsage(ENV, NOW, fetcherAnswering(new Response('refused', { status: 401 })))).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'HTTP 401');
  });

  it('adds up the usage when the answer says its errors are null (shyden-labs/ShyTalk#746)', async () => {
    const fetcher = fetcherAnswering(Response.json({ ...ANSWER, errors: null }));
    expect(await readUsage(ENV, NOW, fetcher)).toEqual({ workersRequests: 15, d1RowsRead: 101, d1RowsWritten: 8, doRequests: 7 });
  });

  it('answers null on GraphQL errors, naming them', async () => {
    const warn = quietWarnings();
    const fetcher = fetcherAnswering(Response.json({ data: null, errors: [{ message: 'unknown field' }] }));
    expect(await readUsage(ENV, NOW, fetcher)).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'GraphQL: unknown field');
  });

  it('answers null when fetch throws, naming it', async () => {
    const warn = quietWarnings();
    expect(await readUsage(ENV, NOW, fetcherAnswering(new TypeError('network down')))).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'TypeError: network down');
  });

  it('answers null when the 5 s run out, naming it', async () => {
    const warn = quietWarnings();
    const fetcher = fetcherAnswering(new DOMException('The operation timed out.', 'TimeoutError'));
    expect(await readUsage(ENV, NOW, fetcher)).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'TimeoutError: The operation timed out.');
  });

  it('answers null when the answer holds no account, naming it', async () => {
    const warn = quietWarnings();
    const fetcher = fetcherAnswering(Response.json({ data: { viewer: { accounts: [] } } }));
    expect(await readUsage(ENV, NOW, fetcher)).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'no account in the answer');
  });

  it('answers null when the body is not JSON, naming it', async () => {
    const warn = quietWarnings();
    expect(await readUsage(ENV, NOW, fetcherAnswering(new Response('<html>')))).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', expect.stringMatching(/^SyntaxError: /));
  });

  it('answers null when fetch throws something that is not an Error, naming it', async () => {
    const warn = quietWarnings();
    // A thenable that rejects with a bare string, as some fetch polyfills do; the gate must still name it.
    const rejectsWithText = {
      then: (_resolve: unknown, reject: (reason: unknown) => void) => {
        reject('socket closed');
      },
    };
    const fetcher = vi.fn<typeof fetch>(() => rejectsWithText as unknown as Promise<Response>);
    expect(await readUsage(ENV, NOW, fetcher)).toBeNull();
    expect(warn).toHaveBeenCalledWith('busy: analytics unreadable', 'socket closed');
  });

  it('counts a product with no groups today as zero use', async () => {
    const fetcher = fetcherAnswering(Response.json({ data: { viewer: { accounts: [{}] } } }));
    expect(await readUsage(ENV, NOW, fetcher)).toEqual({
      workersRequests: 0,
      d1RowsRead: 0,
      d1RowsWritten: 0,
      doRequests: 0,
    });
  });
});
