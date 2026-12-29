/**
 * Every dependency install in CI, failing on any warning npm prints (issue
 * shyden-labs/repo-template#140; global rule: warnings are build failures):
 *
 *   node scripts/npm-ci.ts
 *
 * Runs `npm ci`, passes its output through, then fails naming each warning
 * line (`npm warn`, `npm WARN`, deprecations, node's own warnings). A failing
 * install, a stalled or a killed npm is a failed download: it is tried again up to 3 times, 15 s
 * apart, each failed try named as a warning with its last line. A warning, or an npm that never
 * started, fails at once.
 * It runs before the install, so it imports nothing outside node.
 */
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { commandPath } from './command-path.ts';
import { runIfEntry } from './cli.ts';

/**
 * npm is stopped after this long, and the stall named (global rule 2026-11-26: a download step runs inside a timeout and
 * names what it was doing; shyden-labs/ShyTalk#375). 53 CI installs measured 2026-11-26 took 4-33 s, median 7.
 */
const LIMIT_SECONDS = 120;

/**
 * A failed download is tried again within its step, a pause apart, each failure named, failing only at this limit
 * (global rule, Shyden 2026-12-13; the same 3 tries 15 s apart as shyden-labs/repo-template#351).
 */
const TRIES = 3;
const PAUSE_MS = 15_000;

const WARNING = [/^npm warn\b/i, /^\(node:\d+\) (?:\[\w+\] )?\w*Warning\b/];

/** Each line of npm's output that is a warning. */
export function warnings(output: string): string[] {
  return output.split('\n').filter((line) => WARNING.some((w) => w.test(line)));
}

/** npm ran and failed, stalled or was killed: the download did not finish, so it is tried again. */
class InstallFailed extends Error {}

/** The last line npm printed, to name where a failed try stopped. */
function lastLine(run: SpawnSyncReturns<string>): string {
  return (
    `${run.stdout}\n${run.stderr}`
      .split('\n')
      .filter((line) => line.trim() !== '')
      .at(-1) ?? '(nothing printed)'
  );
}

/** One `npm ci`, its output passed through. */
function once(): number {
  const run = spawnSync(commandPath('npm'), ['ci'], {
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'pipe'],
    timeout: LIMIT_SECONDS * 1000,
    killSignal: 'SIGKILL',
  });
  const stalled = (run.error as NodeJS.ErrnoException | undefined)?.code === 'ETIMEDOUT';
  if (run.error && !stalled) throw new Error(`npm ci did not run: ${run.error.message}`);
  process.stdout.write(run.stdout);
  process.stderr.write(run.stderr);
  if (stalled) throw new InstallFailed(`npm ci stalled at ${String(LIMIT_SECONDS)} s; its last line was: ${lastLine(run)}`);
  if (run.status !== 0) {
    throw new InstallFailed(`npm ci exited ${run.status ?? 'on ' + String(run.signal)}; its last line was: ${lastLine(run)}`);
  }
  const found = warnings(`${run.stdout}\n${run.stderr}`);
  if (found.length > 0) throw new Error(`npm ci printed ${found.length} warning(s):\n${found.join('\n')}`);
  return 0;
}

/** Installs, trying a failed download again after `pause`, up to TRIES times. */
export async function install(pause: (ms: number) => Promise<unknown>): Promise<number> {
  let last = '';
  for (let attempt = 1; attempt <= TRIES; attempt++) {
    if (attempt > 1) await pause(PAUSE_MS);
    try {
      return once();
    } catch (error) {
      if (!(error instanceof InstallFailed)) throw error;
      last = error.message;
      process.stdout.write(`::warning::npm ci try ${attempt} of ${TRIES} failed: ${last}\n`);
    }
  }
  throw new Error(`npm ci failed in ${TRIES} tries: ${last}`);
}

/** Waits `ms` milliseconds. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function main(): Promise<number> {
  return install(sleep);
}

await runIfEntry(import.meta.url, main);
