/**
 * Installs Microsoft Edge for the msedge end-to-end job (shyden-labs/ShyTalk#774):
 *
 *   node scripts/install-edge.ts
 *
 * Playwright's installer downloads Microsoft's signing key, Edge and Edge's OS packages, so a try that fails, stalls or
 * is killed is a failed download. It is tried again inside this step (global rule, Shyden 2026-12-13): up to 3 tries,
 * 15 s apart, all inside 210 s, each failed try named as a warning. An installer that cannot start fails at once.
 * It runs before the browsers are installed, so it imports nothing outside node and this folder.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { resolve } from 'node:path';
import { runIfEntry } from './cli.ts';

/** A try is killed after this: 10 green runs measured 2027-01-02 installed in 15-21 s, 136-147 s on a cache miss. */
const TRY_LIMIT_MS = 165_000;

/** Every try and pause fits in this, inside the step's 4-minute timeout. */
const STEP_BUDGET_MS = 210_000;

/** The same 3 tries 15 s apart as scripts/npm-ci.ts. */
const TRIES = 3;
const PAUSE_MS = 15_000;

/** The repository's own Playwright, by its full path, so no command is left to PATH (SonarCloud S4036). */
const PLAYWRIGHT = resolve(import.meta.dirname, '../node_modules/.bin/playwright');

/** The last printed line matching `pattern`, if any. */
function lastLine(run: SpawnSyncReturns<string>, pattern: RegExp): string | undefined {
  return [...run.stdout.split('\n'), ...run.stderr.split('\n')].findLast((line) => pattern.test(line));
}

/** What went wrong with one try, or undefined when it installed. Throws when the installer never started. */
function failure(run: SpawnSyncReturns<string>, limitMs: number): string | undefined {
  const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
  if (run.error && code !== 'ETIMEDOUT') throw new Error(`the Edge installer did not start: ${run.error.message}`);
  const printed = lastLine(run, /\S/) ?? '(nothing printed)';
  if (code === 'ETIMEDOUT') {
    const download = lastLine(run, /^Get:/);
    const at = `the installer stalled at ${String(limitMs / 1000)} s`;
    return download ? `${at}; its last download was: ${download}` : `${at}; its last line was: ${printed}`;
  }
  if (run.status === 0) return undefined;
  const exit = run.status === null ? `on ${String(run.signal)}` : String(run.status);
  return `the installer exited ${exit}; its last line was: ${printed}`;
}

/**
 * Runs the installer until one try works, pausing with `pause` before each later try, and giving each try what is left
 * of the step's budget by `clock`, at most TRY_LIMIT_MS.
 */
export async function install(pause: (ms: number) => Promise<unknown>, clock: () => number): Promise<number> {
  const started = clock();
  let done = 0;
  let cause = '';
  while (done < TRIES) {
    if (done > 0) await pause(PAUSE_MS);
    const left = STEP_BUDGET_MS - (clock() - started);
    if (left <= 0) break;
    const limitMs = Math.min(TRY_LIMIT_MS, left);
    const run = spawnSync(PLAYWRIGHT, ['install', '--with-deps', 'msedge'], {
      encoding: 'utf8',
      stdio: ['inherit', 'pipe', 'pipe'],
      timeout: limitMs,
      killSignal: 'SIGKILL',
    });
    const failed = failure(run, limitMs);
    process.stdout.write(run.stdout);
    process.stderr.write(run.stderr);
    done++;
    if (failed === undefined) return 0;
    cause = failed;
    process.stdout.write(`::warning::Edge install try ${done} of ${TRIES} failed: ${cause}\n`);
  }
  throw new Error(`Edge install failed in ${done} tries: ${cause}`);
}

/** Waits `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function main(): Promise<number> {
  return install(sleep, Date.now);
}

await runIfEntry(import.meta.url, main);
