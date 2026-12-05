import { describe, it, expect, vi } from 'vitest';
import { appendFileSync, readFileSync } from 'node:fs';
import { addressOf, behindDevDoor, LIVE, main, mintPass, type PassDeps } from '../../scripts/smoke-pass.ts';

/**
 * The smoke's DEV pass (shyden-labs/repo-template#243 AC2). Before the smoke checks a DEV door,
 * this step swaps the environment's Access service token for a 1-hour machine pass for that
 * host alone (docs/dev-pass.md). It imports nothing installed, so the long-lived service token
 * never shares a step with a dependency's code (the shyden-labs/repo-template#193 rule); the
 * pass is masked, then handed to the checks step alone as this step's output. Every request is stood in.
 */

const HOST = 'dev.example.com';
const PASS = 'v1.2026-11.payload.signature';
const SECRET = 'service-token-secret';
const SIGNIN = 'https://dev-signin.shyden.co.uk';
const MACHINE = `${SIGNIN}/machine?for=${HOST}`;

function fakeFetch(answer: () => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchFn = vi.fn((input: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    return Promise.resolve().then(answer);
  });
  return { fetchFn: fetchFn as unknown as typeof fetch, calls };
}

function deps(answer: () => Response = () => Response.json({ pass: PASS })) {
  const { fetchFn, calls } = fakeFetch(answer);
  const lines: string[] = [];
  const written: [string, string][] = [];
  const d: PassDeps = {
    fetch: fetchFn,
    log: (line) => lines.push(line),
    appendFile: (file, text) => written.push([file, text]),
  };
  return { d, calls, lines, written };
}

const ENV = {
  SMOKE_ADDRESS: `https://${HOST}`,
  SMOKE_DEV_DOOR: 'true',
  DEV_PASS_SIGNIN: SIGNIN,
  DEV_PASS_CLIENT_ID: 'client-id',
  DEV_PASS_CLIENT_SECRET: SECRET,
  GITHUB_OUTPUT: '/runner/output',
};

describe('addressOf', () => {
  it('takes an https address', () => {
    expect(addressOf('https://dev.example.com')).toEqual(new URL('https://dev.example.com'));
  });

  it('takes plain http on 127.0.0.1, where the rehearsal serves its fixture site', () => {
    expect(addressOf('http://127.0.0.1:8080')).toEqual(new URL('http://127.0.0.1:8080'));
  });

  it.each([[undefined], ['']])('names a missing address (%j)', (text) => {
    expect(addressOf(text)).toBe(
      'SMOKE_ADDRESS is not set: the deploy step writes address=<the https address it deployed> to $GITHUB_OUTPUT',
    );
  });

  it.each([['not a url'], ['http://dev.example.com'], ['ftp://example.com']])('refuses %s', (text) => {
    expect(addressOf(text)).toBe(`SMOKE_ADDRESS must be an https address (or http on 127.0.0.1), not "${text}"`);
  });
});

// The deploy says whether its address sits behind a DEV door; the host name is never read for
// it (shyden-labs/repo-template#247: ShyDesk's door is a workers.dev host with no `dev.`).
describe('behindDevDoor', () => {
  it.each([
    ['true', true],
    ['false', false],
    ['', false],
    [undefined, false],
    ['TRUE', false],
  ])('SMOKE_DEV_DOOR=%j is behind a DEV door: %s', (flag, door) => {
    expect(behindDevDoor({ SMOKE_DEV_DOOR: flag })).toBe(door);
  });
});

describe('mintPass', () => {
  it('posts the service token to /machine for the host, following no redirect, and returns the pass', async () => {
    const { fetchFn, calls } = fakeFetch(() => Response.json({ pass: PASS }));
    expect(await mintPass(fetchFn, SIGNIN, HOST, 'client-id', SECRET)).toBe(PASS);
    expect(
      calls.map((c) => ({
        url: c.url,
        method: c.init.method,
        redirect: c.init.redirect,
        headers: Object.fromEntries(new Headers(c.init.headers)),
      })),
    ).toEqual([
      {
        url: MACHINE,
        method: 'POST',
        redirect: 'manual',
        headers: { 'cf-access-client-id': 'client-id', 'cf-access-client-secret': SECRET },
      },
    ]);
  });

  it('names a refusal by its status, never the secret', async () => {
    const { fetchFn } = fakeFetch(() => new Response('no', { status: 403 }));
    await expect(mintPass(fetchFn, SIGNIN, HOST, 'client-id', SECRET)).rejects.toThrow(
      new Error(`the sign-in refused a machine pass for ${HOST}: 403`),
    );
  });

  it.each([[{}], [{ pass: '' }], [{ pass: 7 }]])('names an answer holding no pass (%j)', async (body) => {
    const { fetchFn } = fakeFetch(() => Response.json(body));
    await expect(mintPass(fetchFn, SIGNIN, HOST, 'client-id', SECRET)).rejects.toThrow(
      new Error(`the sign-in answered with no machine pass for ${HOST}`),
    );
  });
});

describe('main', () => {
  it("mints the pass, masks it, and hands it on as this step's output alone, never into every later step's environment", async () => {
    const { d, lines, written } = deps();
    expect(await main([], ENV, d)).toBe(0);
    expect({ lines, written }).toEqual({
      lines: [`::add-mask::${PASS}`, `Minted a machine pass for ${HOST}.`],
      written: [['/runner/output', `pass=${PASS}\n`]],
    });
    expect(lines.join('\n')).not.toContain(SECRET);
  });

  it('mints a pass for a door whose host has no dev. prefix', async () => {
    const door = 'shydesk.shydesk-non-prod.workers.dev';
    const { d, calls, lines } = deps();
    expect(await main([], { ...ENV, SMOKE_ADDRESS: `https://${door}` }, d)).toBe(0);
    expect(calls.map((c) => c.url)).toEqual([`${SIGNIN}/machine?for=${door}`]);
    expect(lines).toEqual([`::add-mask::${PASS}`, `Minted a machine pass for ${door}.`]);
  });

  it.each([['false'], [undefined]])('mints nothing for a dev. host when SMOKE_DEV_DOOR is %j', async (flag) => {
    const { d, calls, lines, written } = deps();
    expect(await main([], { ...ENV, SMOKE_DEV_DOOR: flag }, d)).toBe(0);
    expect({ calls, lines, written }).toEqual({
      calls: [],
      lines: [`The deploy says ${HOST} is not behind a DEV door, so the smoke needs no pass.`],
      written: [],
    });
  });

  it('fails naming each missing setting, sending nothing', async () => {
    const { d, calls, lines } = deps();
    expect(await main([], { SMOKE_ADDRESS: `https://${HOST}`, SMOKE_DEV_DOOR: 'true', DEV_PASS_CLIENT_ID: 'client-id' }, d)).toBe(1);
    expect(lines).toEqual([
      `::error title=Smoke check failed::${HOST} is a DEV door, so the smoke needs DEV_PASS_SIGNIN, DEV_PASS_CLIENT_SECRET, GITHUB_OUTPUT to mint its machine pass (docs/dev-pass.md)`,
    ]);
    expect(calls).toEqual([]);
  });

  it('fails naming a bad address', async () => {
    const { d, lines } = deps();
    expect(await main([], { ...ENV, SMOKE_ADDRESS: 'http://dev.example.com' }, d)).toBe(1);
    expect(lines).toEqual([
      '::error title=Smoke check failed::SMOKE_ADDRESS must be an https address (or http on 127.0.0.1), not "http://dev.example.com"',
    ]);
  });

  it('fails naming a refused pass, writing nothing', async () => {
    const { d, lines, written } = deps(() => new Response('no', { status: 401 }));
    expect(await main([], ENV, d)).toBe(1);
    expect({ lines, written }).toEqual({
      lines: [`::error title=Smoke check failed::the sign-in refused a machine pass for ${HOST}: 401`],
      written: [],
    });
  });
});

describe('the pass step', () => {
  it('imports nothing installed, so the service token never runs beside a dependency', () => {
    const imports = [...readFileSync('scripts/smoke-pass.ts', 'utf8').matchAll(/^import .* from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).toEqual(['node:fs', './cli.ts']);
  });
});

describe('LIVE', () => {
  it('is the real network and $GITHUB_OUTPUT file', () => {
    expect({ fetch: LIVE.fetch, appendFile: LIVE.appendFile }).toEqual({ fetch: globalThis.fetch, appendFile: appendFileSync });
  });

  it('prints to the real output', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    LIVE.log('Minted a machine pass.');
    expect(print.mock.calls).toEqual([['Minted a machine pass.']]);
    print.mockRestore();
  });
});
