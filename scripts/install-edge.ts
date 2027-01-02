/** Stub for shyden-labs/ShyTalk#774's red tests: it compiles and installs nothing. */
import { runIfEntry } from './cli.ts';

export async function install(pause: (ms: number) => Promise<unknown>, clock: () => number): Promise<number> {
  await pause(clock());
  return 1;
}

export function main(): Promise<number> {
  return install(() => Promise.resolve(), Date.now);
}

await runIfEntry(import.meta.url, main);
