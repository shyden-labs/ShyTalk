/**
 * CI's Edge install, for the msedge end-to-end job (shyden-labs/ShyTalk#774):
 *
 *   node scripts/install-edge.ts
 *
 * Runs `playwright install --with-deps msedge`, passing its output through. It downloads Microsoft's signing key, Edge
 * and Edge's OS packages, so a failed, stalled or killed install is a failed download: it is tried again up to 3 times,
 * 15 s apart, each failed try named as a warning with its last line (a stall with its last `Get:` download), inside one
 * 210 s budget for the whole step. An installer that never started fails at once.
 * It runs before the browsers are installed, so it imports nothing outside node and this folder.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { runIfEntry } from './cli.ts';

const INSTALLER = 'node_modules/.bin/playwright';
const ARGS = ['install', '--with-deps', 'msedge'];

/** One try is stopped after this long: 10 green runs measured 2027-01-02 took 15-21 s, 136-147 s on a cache miss. */
const TRY_MS = 165_000;

/** Every try and pause fits in this, inside the step's 4-minute timeout. */
const BUDGET_MS = 210_000;

/**
 * A failed download is tried again within its step, a pause apart, each failure named, failing only at this limit
 * (global rule, Shyden 2026-12-13; the same 3 tries 15 s apart as scripts/npm-ci.ts).
 */
const TRIES = 3;
const PAUSE_MS = 15_000;

/** The installer ran and failed, stalled or was killed: the download did not finish, so it is tried again. */
class InstallFailed extends Error {}

/** The last non-empty line printed that matches `pattern`, if any. */
function last(run: SpawnSyncReturns<string>, pattern = /\S/): string | undefined {
  return `${run.stdout}\n${run.stderr}`
    .split('\n')
    .filter((line) => pattern.test(line))
    .at(-1);
}

/** One install with `timeout` ms to run, its output passed through. */
function once(timeout: number): number {
  const run = spawnSync(INSTALLER, ARGS, {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
    timeout,
    killSignal: 'SIGKILL',
  });
  const stalled = (run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (run.error && !stalled) throw new Error(`the Edge installer did not run: ${run.error.message}`);
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (stalled) {
    const download = last(run, /^Get:/);
    const where = download ? `its last download was: ${download}` : `its last line was: ${last(run) ?? '(nothing printed)'}`;
    throw new InstallFailed(`the installer stalled at ${String(timeout / 1000)} s; ${where}`);
  }
  if (run.status !== 0) {
    throw new InstallFailed(
      `the installer exited ${run.status ?? 'on ' + String(run.signal)}; its last line was: ${last(run) ?? '(nothing printed)'}`,
    );
  }
  return 0;
}

/** Installs Edge, trying a failed download again after `pause`, up to TRIES times or until the budget, read from `now`, is spent. */
export async function install(pause: (ms: number) => Promise<unknown>, now: () => number): Promise<number> {
  const start = now();
  let cause = '';
  let tries = 0;
  while (tries < TRIES) {
    if (tries > 0) await pause(PAUSE_MS);
    const left = BUDGET_MS - (now() - start);
    if (left <= 0) break;
    tries++;
    try {
      return once(Math.min(TRY_MS, left));
    } catch (error) {
      if (!(error instanceof InstallFailed)) throw error;
      cause = error.message;
      process.stdout.write(`::warning::Edge install try ${tries} of ${TRIES} failed: ${cause}\n`);
    }
  }
  throw new Error(`Edge install failed in ${tries} tries: ${cause}`);
}

/** Waits `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function main(): Promise<number> {
  return install(sleep, Date.now);
}

await runIfEntry(import.meta.url, main);
