import { readFileSync } from 'node:fs';
import type { IncomingMessage, RequestListener, ServerResponse } from 'node:http';
import { describe, it, expect, vi } from 'vitest';
import { main, serveStatic } from '../../scripts/serve-static.ts';

/**
 * The rehearsal site's server (shyden-labs/ShyTalk#734): the smoke job runs in Microsoft's Playwright image, which has
 * no python3, so the rehearsal site is served by Node. The listener is driven with stand-in request and response
 * objects, and createServer is handed in, so no socket opens.
 */

const ROOT = 'tests/fixtures/smoke-site';

interface Answer {
  status: number;
  type: string | undefined;
  body: string;
}

/** Sends one request through the listener and reads its answer. */
function send(listener: RequestListener, method: string, url: string | undefined): Answer {
  const answer: Answer = { status: 0, type: undefined, body: '' };
  const response = {
    writeHead(status: number, headers: Record<string, string> = {}) {
      answer.status = status;
      answer.type = headers['content-type'];
      return response;
    },
    end(body: Buffer | string = '') {
      answer.body = body.toString();
    },
  } as unknown as ServerResponse;
  listener({ method, url } as unknown as IncomingMessage, response);
  return answer;
}

const listener = serveStatic(ROOT);

describe('serveStatic', () => {
  it('serves a folder’s index.html as HTML', () => {
    expect(send(listener, 'GET', '/')).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: readFileSync(`${ROOT}/index.html`, 'utf8'),
    });
    expect(send(listener, 'GET', '/sign-in/')).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: readFileSync(`${ROOT}/sign-in/index.html`, 'utf8'),
    });
  });

  it('serves the page a query string follows, the query left out of the path', () => {
    expect(send(listener, 'GET', '/sign-in/?from=smoke&next=/?x')).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: readFileSync(`${ROOT}/sign-in/index.html`, 'utf8'),
    });
  });

  it('serves a script as JavaScript and a plan as JSON', () => {
    expect(send(listener, 'GET', '/drawn/piece.js')).toEqual({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      body: readFileSync(`${ROOT}/drawn/piece.js`, 'utf8'),
    });
    expect(send(listener, 'GET', '/smoke-checks.json')).toEqual({
      status: 200,
      type: 'application/json; charset=utf-8',
      body: readFileSync(`${ROOT}/smoke-checks.json`, 'utf8'),
    });
  });

  it('serves any other file as bytes', () => {
    expect(send(serveStatic('tests/fixtures'), 'GET', '/smoke-site/tsconfig.json').type).toBe('application/json; charset=utf-8');
    expect(send(serveStatic('.'), 'GET', '/LICENSE')).toEqual({
      status: 200,
      type: 'application/octet-stream',
      body: readFileSync('LICENSE', 'utf8'),
    });
  });

  it('answers a HEAD like a GET, with no body', () => {
    expect(send(listener, 'HEAD', '/')).toEqual({ status: 200, type: 'text/html; charset=utf-8', body: '' });
  });

  it('leaves the query out when finding the file', () => {
    expect(send(listener, 'GET', '/sign-in/?from=smoke').status).toBe(200);
  });

  it('answers 404 for a file or folder that is not there', () => {
    expect(send(listener, 'GET', '/missing/')).toEqual({ status: 404, type: 'text/plain; charset=utf-8', body: 'Not found' });
    expect(send(listener, 'GET', '/missing.html').status).toBe(404);
    // A folder asked for without its slash has no index of its own.
    expect(send(listener, 'GET', '/sign-in').status).toBe(404);
  });

  it('never serves a file outside its folder', () => {
    for (const url of [
      '/../../../package.json',
      '/%2e%2e/%2e%2e/%2e%2e/package.json',
      '/drawn/../../../../package.json',
      '/%2E%2E%2F%2E%2E%2F%2E%2E%2Fpackage.json',
    ]) {
      expect(send(listener, 'GET', url), url).toEqual({ status: 404, type: 'text/plain; charset=utf-8', body: 'Not found' });
    }
  });

  it('answers 400 for an address it cannot read', () => {
    expect(send(listener, 'GET', '/%E0%A4%A')).toEqual({ status: 400, type: 'text/plain; charset=utf-8', body: 'Bad request' });
    expect(send(listener, 'GET', undefined).status).toBe(400);
  });

  it('refuses every method but GET and HEAD', () => {
    expect(send(listener, 'POST', '/')).toEqual({ status: 405, type: 'text/plain; charset=utf-8', body: 'Method not allowed' });
    expect(send(listener, undefined as unknown as string, '/').status).toBe(405);
  });
});

describe('main', () => {
  /** A stand-in server that records where it listens and closes when told. */
  function standIn() {
    const closers: (() => void)[] = [];
    const server = {
      listen: vi.fn((_port: number, _host: string, ready: () => void) => {
        ready();
      }),
      on: vi.fn((event: string, done: () => void) => {
        if (event === 'close') closers.push(done);
        return server;
      }),
    };
    const createServer = vi.fn(() => server);
    return {
      server,
      createServer,
      close: () => {
        for (const done of closers) done();
      },
    };
  }

  it('listens on 127.0.0.1 alone, at the port given, and ends 0 once the server closes', async () => {
    const log = vi.fn();
    const { server, createServer, close } = standIn();
    const ended = main([ROOT, '8080'], { createServer, log });
    expect(createServer).toHaveBeenCalledTimes(1);
    expect(server.listen).toHaveBeenCalledWith(8080, '127.0.0.1', expect.any(Function));
    expect(log).toHaveBeenCalledWith(`Serving ${ROOT} on http://127.0.0.1:8080/`);
    close();
    await expect(ended).resolves.toBe(0);
  });

  it('hands createServer a listener that serves the folder given', async () => {
    const { createServer, close } = standIn();
    const ended = main([ROOT, '8080'], { createServer, log: vi.fn() });
    const given = (createServer.mock.calls[0] as unknown as [RequestListener])[0];
    expect(send(given, 'GET', '/').body).toBe(readFileSync(`${ROOT}/index.html`, 'utf8'));
    close();
    await ended;
  });

  it('logs to the console when no logger is handed in', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await expect(main([])).resolves.toBe(2);
    expect(log).toHaveBeenCalledWith('usage: node scripts/serve-static.ts <folder> <port 1-65535>');
    log.mockRestore();
  });

  it('ends 2, naming its usage, when the folder or port is missing or wrong', async () => {
    for (const args of [
      [],
      [ROOT],
      [ROOT, 'eighty'],
      [ROOT, '0'],
      [ROOT, '65536'],
      [ROOT, '8080', 'extra'],
      ['tests/fixtures/no-such-site', '8080'],
    ]) {
      const log = vi.fn();
      const { createServer } = standIn();
      await expect(main(args, { createServer, log }), args.join(' ')).resolves.toBe(2);
      expect(log).toHaveBeenCalledWith('usage: node scripts/serve-static.ts <folder> <port 1-65535>');
      expect(createServer).not.toHaveBeenCalled();
    }
  });
});
