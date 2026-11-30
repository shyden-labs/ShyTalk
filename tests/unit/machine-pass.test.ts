import { afterEach, describe, expect, it, vi } from 'vitest';
import { machinePass, main } from '../../scripts/dev-pass/machine-pass.ts';

/**
 * A machine (CI, a phone run on this Mac) swaps its Cloudflare Access service token for a DEV
 * pass at the sign-in's `POST /machine?for=<host>` (issue #314, AC3; contract in
 * shyden-labs/repo-template docs/dev-pass.md, step 4). The sign-in answers 200 with `{"pass"}`.
 * Hosts here are stand-ins: tests never name a real door host.
 */
const HOST = 'dev.example.test';
const ID = 'client-id-123.access';
const SECRET = 'very-secret-value-456';
const MACHINE_URL = 'https://dev-signin.shyden.co.uk/machine?for=dev.example.test';

interface Call {
  url: string;
  init: RequestInit | undefined;
}

function fakeFetch(response: Response): { fetcher: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetcher = ((input: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: input instanceof Request ? input.url : String(input), init });
    return Promise.resolve(response);
  }) as typeof fetch;
  return { fetcher, calls };
}

const json = (status: number, body: string) => new Response(body, { status, headers: { 'content-type': 'application/json' } });
const refused = (status: number, check?: string) =>
  new Response(null, { status, headers: check === undefined ? {} : { 'x-dev-pass-refused': check } });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('machinePass', () => {
  it('returns the pass on 200', async () => {
    const { fetcher } = fakeFetch(json(200, '{"pass":"header.payload.signature"}'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).resolves.toBe('header.payload.signature');
  });

  it('posts once to the sign-in machine path for the host, following no redirect', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"p"}'));
    await machinePass(HOST, ID, SECRET, fetcher);
    expect(calls.map(({ url }) => url)).toEqual([MACHINE_URL]);
    expect(calls[0]?.init?.method).toBe('POST');
    expect(calls[0]?.init?.redirect).toBe('manual');
  });

  it('sends the token only as the two Access headers', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"p"}'));
    await machinePass(HOST, ID, SECRET, fetcher);
    expect(Object.fromEntries(new Headers(calls[0]?.init?.headers))).toEqual({
      'cf-access-client-id': ID,
      'cf-access-client-secret': SECRET,
    });
    expect(calls[0]?.url).not.toContain(SECRET);
    expect(calls[0]?.init?.body).toBeUndefined();
  });

  it('fails naming the status and the refused check', async () => {
    const { fetcher } = fakeFetch(refused(401, 'audience'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow('the sign-in answered 401 for dev.example.test (audience)');
  });

  it('fails naming the status when the refusal names no check', async () => {
    const { fetcher } = fakeFetch(refused(403));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow(
      'the sign-in answered 403 for dev.example.test (no x-dev-pass-refused header)',
    );
  });

  it('fails when a 200 carries no pass field', async () => {
    const { fetcher } = fakeFetch(json(200, '{"other":"x"}'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow('the sign-in answered 200 for dev.example.test with no pass');
  });

  it('fails when a 200 carries a null body', async () => {
    const { fetcher } = fakeFetch(json(200, 'null'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow('with no pass');
  });

  it('fails when a 200 carries an empty pass', async () => {
    const { fetcher } = fakeFetch(json(200, '{"pass":""}'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow('with no pass');
  });

  it('fails when a 200 carries a pass that is not text', async () => {
    const { fetcher } = fakeFetch(json(200, '{"pass":42}'));
    await expect(machinePass(HOST, ID, SECRET, fetcher)).rejects.toThrow('with no pass');
  });

  it('fails before any request when the id or the secret is empty', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"p"}'));
    await expect(machinePass(HOST, '', SECRET, fetcher)).rejects.toThrow('the service token id is empty');
    await expect(machinePass(HOST, ID, '', fetcher)).rejects.toThrow('the service token secret is empty');
    expect(calls).toHaveLength(0);
  });

  it('never logs, and never puts the token in its error', async () => {
    const logs = (['log', 'error', 'warn', 'info', 'debug'] as const).map((name) => vi.spyOn(console, name));
    const { fetcher } = fakeFetch(refused(401, 'token'));
    const failure = String(await machinePass(HOST, ID, SECRET, fetcher).catch((error: unknown) => error));
    expect(failure).toContain('401');
    expect(failure).not.toContain(SECRET);
    expect(failure).not.toContain(ID);
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  });
});

describe('main', () => {
  const env = { DEV_ACCESS_CLIENT_ID: ID, DEV_ACCESS_CLIENT_SECRET: SECRET };

  it('prints only the pass for the named host, from DEV_ACCESS_CLIENT_ID and DEV_ACCESS_CLIENT_SECRET', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"the.machine.pass"}'));
    const out: string[] = [];
    await expect(main([HOST], env, (text) => out.push(text), fetcher)).resolves.toBe(0);
    expect(out).toEqual(['the.machine.pass']);
    expect(calls.map(({ url }) => url)).toEqual([MACHINE_URL]);
    expect(new Headers(calls[0]?.init?.headers).get('cf-access-client-id')).toBe(ID);
    expect(new Headers(calls[0]?.init?.headers).get('cf-access-client-secret')).toBe(SECRET);
  });

  it('writes the pass to standard output by default, with no newline', async () => {
    const write = vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
    const { fetcher } = fakeFetch(json(200, '{"pass":"the.machine.pass"}'));
    await main([HOST], env, undefined, fetcher);
    expect(write.mock.calls).toEqual([['the.machine.pass']]);
  });

  it('fails naming the usage when no host is given', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"p"}'));
    await expect(main([], env, () => undefined, fetcher)).rejects.toThrow('usage: node scripts/dev-pass/machine-pass.ts <host>');
    await expect(main([''], env, () => undefined, fetcher)).rejects.toThrow('usage: node scripts/dev-pass/machine-pass.ts <host>');
    expect(calls).toHaveLength(0);
  });

  it('fails naming each unset or empty token variable', async () => {
    const { fetcher, calls } = fakeFetch(json(200, '{"pass":"p"}'));
    const fails = (given: Record<string, string>) => main([HOST], given, () => undefined, fetcher);
    await expect(fails({ DEV_ACCESS_CLIENT_SECRET: SECRET })).rejects.toThrow('DEV_ACCESS_CLIENT_ID is unset');
    await expect(fails({ DEV_ACCESS_CLIENT_ID: '', DEV_ACCESS_CLIENT_SECRET: SECRET })).rejects.toThrow('DEV_ACCESS_CLIENT_ID is unset');
    await expect(fails({ DEV_ACCESS_CLIENT_ID: ID })).rejects.toThrow('DEV_ACCESS_CLIENT_SECRET is unset');
    await expect(fails({ DEV_ACCESS_CLIENT_ID: ID, DEV_ACCESS_CLIENT_SECRET: '' })).rejects.toThrow('DEV_ACCESS_CLIENT_SECRET is unset');
    expect(calls).toHaveLength(0);
  });
});
