/**
 * Installs Microsoft Edge for the msedge end-to-end job (shyden-labs/ShyTalk#774):
 *
 *   node scripts/install-edge.ts
 *
 * Playwright's installer downloads Microsoft's signing key, Edge and Edge's OS packages, so a try that fails, stalls or
 * is killed is a failed download. It is tried again inside this step (global rule, Shyden 2026-12-13): up to 3 tries,
 * 15 s then 30 s apart, all inside 420 s, each failed try named as a warning. A stalled try is killed with its whole
 * process group, so nothing it started holds the apt lock for the next. An installer that cannot start fails at once.
 * It runs before the browsers are installed, so it imports nothing outside node and this folder.
 */
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { runIfEntry } from './cli.ts';

/** A try is killed after this: 10 green runs measured 2027-01-02 installed in 15-21 s, 136-147 s on a cache miss. */
const TRY_LIMIT_MS = 165_000;

/** Every try and pause fits in this, inside the step's 8-minute timeout. */
const STEP_BUDGET_MS = 420_000;

/** 3 tries, the pause before each later one doubling from 15 s. */
const TRIES = 3;
const PAUSE_MS = 15_000;

/** The repository's own Playwright, by its full path, so no command is left to PATH (SonarCloud S4036). */
const PLAYWRIGHT = resolve(import.meta.dirname, '../node_modules/.bin/playwright');

/** How one try ended. */
interface Try {
  status: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
  /** The try ran to its limit and its process group was killed. */
  stalled: boolean;
}

/**
 * Runs the installer once in its own process group, killing the whole group at `limitMs`, so nothing it started (apt-get)
 * lives on holding a lock. Rejects when the installer cannot start.
 */
function runOnce(limitMs: number): Promise<Try> {
  return new Promise((done, fail) => {
    const child = spawn(PLAYWRIGHT, ['install', '--with-deps', 'msedge'], {
      detached: true,
      stdio: ['inherit', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let stalled = false;
    child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
    child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
    // An installer that could not start has no pid and ends by its 'error', so it gets no timer.
    const { pid } = child;
    const timer =
      pid === undefined
        ? undefined
        : setTimeout(() => {
            stalled = true;
            process.kill(-pid, 'SIGKILL');
          }, limitMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      fail(new Error(`the Edge installer did not start: ${error.message}`));
    });
    child.on('close', (status: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      done({ status, signal, stdout, stderr, stalled });
    });
  });
}

/** The last printed line matching `pattern`, if any. */
function lastLine(run: Try, pattern: RegExp): string | undefined {
  return [...run.stdout.split('\n'), ...run.stderr.split('\n')].findLast((line) => pattern.test(line));
}

/** What went wrong with one try, or undefined when it installed. */
function failure(run: Try, limitMs: number): string | undefined {
  const printed = lastLine(run, /\S/) ?? '(nothing printed)';
  if (run.stalled) {
    const download = lastLine(run, /^Get:/);
    const at = `the installer stalled at ${String(limitMs / 1000)} s`;
    return download ? `${at}; its last download was: ${download}` : `${at}; its last line was: ${printed}`;
  }
  if (run.signal === null && run.status === 0) return undefined;
  const exit = run.signal === null ? String(run.status) : `on ${run.signal}`;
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
    if (done > 0) await pause(PAUSE_MS * 2 ** (done - 1));
    const left = STEP_BUDGET_MS - (clock() - started);
    if (left <= 0) break;
    const limitMs = Math.min(TRY_LIMIT_MS, left);
    const run = await runOnce(limitMs);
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
