/** Red-first stub (shyden-labs/ShyTalk#734): the server is written once its tests are seen failing. */
import type { RequestListener } from 'node:http';

export interface Deps {
  createServer: (listener: RequestListener) => unknown;
  log: (line: string) => void;
}

export function serveStatic(root: string): RequestListener {
  throw new Error(`not written yet: ${root}`);
}

export function main(args: string[], deps: Deps): Promise<number> {
  throw new Error(`not written yet: ${args.join(' ')} ${typeof deps.log}`);
}
