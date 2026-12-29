/**
 * Serves one folder's files on 127.0.0.1, for the smoke job's rehearsal site (shyden-labs/ShyTalk#734). The smoke job
 * runs in Microsoft's Playwright image, which has no python3, so `python3 -m http.server` gave way to this.
 *
 *   node scripts/serve-static.ts <folder> <port>
 *
 * A folder's address (ending in `/`) serves its index.html. Nothing outside the folder is ever served, and only GET
 * and HEAD are answered. It runs until the server closes.
 */
import { createServer as httpCreateServer, type RequestListener, type ServerResponse } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join, relative, resolve, sep } from 'node:path';
import { runIfEntry } from './cli.ts';

const USAGE = 'usage: node scripts/serve-static.ts <folder> <port 1-65535>';

/** The content type each served extension is sent with; any other file goes as bytes. */
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
};

/** Ends a response with a short plain-text answer. */
function answer(response: ServerResponse, status: number, text: string): void {
  response.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }).end(text);
}

/** Whether the path names a file that is there. */
/** Whether the path names a folder that is there. */
function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** A request listener serving the files under `root`. */
export function serveStatic(root: string): RequestListener {
  const base = resolve(root);
  // Every file the folder holds, by the address that asks for it, listed once: a request only picks from this list,
  // so nothing it says reaches the file system and no address can climb out of the folder (SonarCloud S2083).
  const files = new Map<string, string>(
    readdirSync(base, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const file = join(entry.parentPath, entry.name);
        return [`/${relative(base, file).split(sep).join('/')}`, file] as const;
      }),
  );
  return (request, response) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      answer(response, 405, 'Method not allowed');
      return;
    }
    let path: string;
    try {
      // The part before any query: split with a limit of 1 always gives exactly that one piece.
      path = decodeURIComponent((request.url ?? '').split('?', 1).join(''));
    } catch {
      path = '';
    }
    if (!path.startsWith('/')) {
      answer(response, 400, 'Bad request');
      return;
    }
    const asked = path.endsWith('/') ? `${path}index.html` : path;
    const file = files.get(asked);
    if (file === undefined) {
      answer(response, 404, 'Not found');
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    response.end(request.method === 'HEAD' ? undefined : readFileSync(file));
  };
}

/** The part of a server main uses. */
export interface Server {
  listen(port: number, host: string, ready: () => void): unknown;
  on(event: 'close', done: () => void): unknown;
}

export interface Deps {
  createServer: (listener: RequestListener) => Server;
  log: (line: string) => void;
}

/** The real server and log, for a run from the command line. */
const REAL_DEPS: Deps = {
  createServer: httpCreateServer,
  log: (line) => {
    console.log(line);
  },
};

/** Serves the folder at the port until the server closes, then ends 0; ends 2 on a wrong folder or port. */
export function main(args: string[], deps: Deps = REAL_DEPS): Promise<number> {
  const root = String(args[0]);
  const port = String(args[1]);
  if (args.length !== 2 || !isFolder(root) || !/^\d{1,5}$/.test(port)) {
    deps.log(USAGE);
    return Promise.resolve(2);
  }
  const number = Number(port);
  if (number < 1 || number > 65_535) {
    deps.log(USAGE);
    return Promise.resolve(2);
  }
  return new Promise((done) => {
    const server = deps.createServer(serveStatic(root));
    server.on('close', () => {
      done(0);
    });
    server.listen(number, '127.0.0.1', () => {
      deps.log(`Serving ${root} on http://127.0.0.1:${String(number)}/`);
    });
  });
}

await runIfEntry(import.meta.url, main);
