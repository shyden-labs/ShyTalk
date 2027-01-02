import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { EventEmitter } from 'node:events';
import { spawn, ChildProcess } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { install, main } from '../../scripts/install-edge.ts';

// The installer is stood in: a unit test starts no process.
vi.mock('node:child_process', async (actual) => ({ ...(await actual<typeof import('node:child_process')>()), spawn: vi.fn() }));
const spawned = vi.mocked(spawn);

/**
 * The msedge end-to-end job installs Edge with Playwright, which downloads Microsoft's signing key, Edge and Edge's OS
 * packages. A failed download is tried again inside its own step, pauses doubling, each failure named, failing only at
 * a stated limit (global rule, Shyden 2026-12-13): 3 tries, 15 s then 30 s apart, all inside 420 s.
 * shyden-labs/ShyTalk#774: one broken download of the key (1,484 bytes, `gpg: no valid OpenPGP data found`) failed
 * develop's run 53249679577. On PR #776 (run 53253057399) a try stalled and was killed, but its apt-get lived on,
 * holding /var/lib/apt/lists/, so both later tries failed at once on the lock: a stall kills the installer's whole
 * process group.
 */

const PID = 4321;

interface Ending {
  status?: number | null;
  signal?: NodeJS.Signals | null;
  stdout?: string;
  stderr?: string;
  /** The installer never ends by itself: only a kill of its group ends it. */
  hangs?: boolean;
  /** The installer cannot start. */
  error?: Error;
}

type Output = EventEmitter & { setEncoding: () => Output };

function output(): Output {
  const out = new EventEmitter() as Output;
  out.setEncoding = () => out;
  return out;
}

/** A stood-in installer that prints `stdout` and `stderr`, then ends as `ending` says. */
function installer(ending: Ending = {}): ChildProcess {
  // A ChildProcess made by its constructor starts nothing: only spawn starts a process.
  const child = new ChildProcess();
  const out = output();
  const err = output();
  Object.assign(child, { pid: ending.error ? undefined : PID, stdout: out, stderr: err });
  queueMicrotask(() => {
    if (ending.error) {
      child.emit('error', ending.error);
      return;
    }
    if (ending.stdout) out.emit('data', ending.stdout);
    if (ending.stderr) err.emit('data', ending.stderr);
    if (!ending.hangs) child.emit('close', ending.status ?? 0, ending.signal ?? null);
  });
  return child;
}

const keyBroken: Ending = {
  status: 1,
  stdout: 'Get:1 https://packages.microsoft.com/keys/microsoft.asc [1484 B]\n',
  stderr: 'gpg: no valid OpenPGP data found.\n',
};

describe('install', () => {
  // Stood in so no test waits between tries or reads the real clock.
  const pause = vi.fn<(ms: number) => Promise<unknown>>();
  const clock = vi.fn<() => number>();
  let stdout: MockInstance<typeof process.stdout.write>;
  let stderr: MockInstance<typeof process.stderr.write>;
  let kill: MockInstance<typeof process.kill>;
  /** The stood-in installers, in the order they were started. */
  let children: ChildProcess[];

  /** Each try starts the next of `endings`, the last one repeating. */
  const tries = (...endings: Ending[]): void => {
    spawned.mockImplementation(() => {
      const child = installer(endings[Math.min(children.length, endings.length - 1)]);
      children.push(child);
      return child;
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    children = [];
    spawned.mockReset();
    pause.mockReset().mockResolvedValue(undefined);
    clock.mockReset().mockReturnValue(0);
    stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    // A kill of the group ends the hung installer, as its closed pipes would.
    kill = vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      const child = children.at(-1);
      if (pid === -PID && child) child.emit('close', null, signal);
      return true;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const warnings = (): string[] => stdout.mock.calls.map(([t]) => String(t)).filter((t) => t.startsWith('::warning::'));

  /** Runs `install` to its end, moving the fake clock on so a hung try reaches its limit. */
  const run = async (): Promise<number> => {
    const done = install(pause, clock);
    done.catch(() => undefined);
    await vi.runAllTimersAsync();
    return done;
  };

  it("runs the repository's own Playwright by its full path, never one found on PATH (SonarCloud S4036)", async () => {
    tries({});
    await run();
    const command = spawned.mock.calls[0]?.[0] ?? '';
    expect(isAbsolute(command)).toBe(true);
    expect(command).toBe(resolve(import.meta.dirname, '../../node_modules/.bin/playwright'));
  });

  it('installs Edge once with its OS packages in its own process group, passing the output through', async () => {
    tries({ stdout: 'Edge is installed\n', stderr: 'debconf: delaying package configuration\n' });
    await expect(run()).resolves.toBe(0);
    expect(spawned).toHaveBeenCalledExactlyOnceWith(
      resolve(import.meta.dirname, '../../node_modules/.bin/playwright'),
      ['install', '--with-deps', 'msedge'],
      { detached: true, stdio: ['inherit', 'pipe', 'pipe'] },
    );
    expect(stdout).toHaveBeenCalledWith('Edge is installed\n');
    expect(stderr).toHaveBeenCalledWith('debconf: delaying package configuration\n');
    expect(pause).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it('kills a try that runs 165 s with its whole process group, so nothing it started holds the apt lock', async () => {
    tries({ hangs: true }, {});
    const done = install(pause, clock);
    // 10 green runs took 15-21 s to install, 136-147 s when the cache missed.
    await vi.advanceTimersByTimeAsync(164_999);
    expect(kill).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(kill).toHaveBeenCalledExactlyOnceWith(-PID, 'SIGKILL');
    await expect(done).resolves.toBe(0);
    expect(spawned).toHaveBeenCalledTimes(2);
  });

  it.each<[string, Ending, string]>([
    ['a failed exit by its last line', keyBroken, 'the installer exited 1; its last line was: gpg: no valid OpenPGP data found.'],
    ['a failed exit that printed nothing', { status: 2 }, 'the installer exited 2; its last line was: (nothing printed)'],
    [
      'an installer killed from outside by its signal',
      { status: null, signal: 'SIGTERM', stderr: 'Unpacking libnss3\n' },
      'the installer exited on SIGTERM; its last line was: Unpacking libnss3',
    ],
    [
      'a stall by its last download',
      {
        hangs: true,
        stdout:
          'Get:6 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libnss3 [1,445 kB]\nGet:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxss1 [8,882 B]\nReading package lists...\n',
      },
      'the installer stalled at 165 s; its last download was: Get:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxss1 [8,882 B]',
    ],
    [
      'a stall with no download by its last line',
      { hangs: true, stderr: 'Downloading Microsoft Edge\n' },
      'the installer stalled at 165 s; its last line was: Downloading Microsoft Edge',
    ],
    ['a stall that printed nothing', { hangs: true }, 'the installer stalled at 165 s; its last line was: (nothing printed)'],
  ])('tries again after 15 s, naming %s', async (_, failed, cause) => {
    tries(failed, {});
    await expect(run()).resolves.toBe(0);
    expect(spawned).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(warnings()).toEqual([`::warning::Edge install try 1 of 3 failed: ${cause}\n`]);
  });

  it('passes a failed try’s output through before trying again', async () => {
    tries(keyBroken, {});
    await run();
    expect(stdout).toHaveBeenCalledWith('Get:1 https://packages.microsoft.com/keys/microsoft.asc [1484 B]\n');
    expect(stderr).toHaveBeenCalledWith('gpg: no valid OpenPGP data found.\n');
  });

  it('fails after 3 failed tries, naming the last, with a pause before each later try, doubling', async () => {
    tries(keyBroken);
    await expect(run()).rejects.toThrow(
      new Error('Edge install failed in 3 tries: the installer exited 1; its last line was: gpg: no valid OpenPGP data found.'),
    );
    expect(spawned).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[15_000], [30_000]]);
    expect(warnings().map((w) => w.slice(0, 35))).toEqual([
      '::warning::Edge install try 1 of 3 ',
      '::warning::Edge install try 2 of 3 ',
      '::warning::Edge install try 3 of 3 ',
    ]);
  });

  it('gives a later try only what is left of 420 s', async () => {
    // The clock is read at the start and before each try. Started at 5 s; tries 1 and 2 stall at 165 s, so after the
    // second pause 45 s are left for try 3.
    clock.mockReturnValueOnce(5_000).mockReturnValueOnce(5_000).mockReturnValueOnce(185_000).mockReturnValueOnce(380_000);
    tries({ hangs: true });
    await expect(run()).rejects.toThrow(
      new Error('Edge install failed in 3 tries: the installer stalled at 45 s; its last line was: (nothing printed)'),
    );
    expect(kill).toHaveBeenCalledTimes(3);
  });

  it('tries no more once the budget is spent, naming the last failure', async () => {
    clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(420_000);
    tries(keyBroken);
    await expect(run()).rejects.toThrow(
      new Error('Edge install failed in 1 tries: the installer exited 1; its last line was: gpg: no valid OpenPGP data found.'),
    );
    expect(spawned).toHaveBeenCalledTimes(1);
  });

  it('still tries with the last millisecond left', async () => {
    // Try 2 starts with 1 ms left and stalls at it; the budget is then spent, so no third try.
    clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValueOnce(419_999).mockReturnValue(420_000);
    tries(keyBroken, { hangs: true });
    await expect(run()).rejects.toThrow(
      new Error('Edge install failed in 2 tries: the installer stalled at 0.001 s; its last line was: (nothing printed)'),
    );
    expect(spawned).toHaveBeenCalledTimes(2);
  });

  it('fails at once when the installer cannot start, which is no failed download', async () => {
    tries({ error: new Error('spawn node_modules/.bin/playwright ENOENT') });
    await expect(run()).rejects.toThrow(new Error('the Edge installer did not start: spawn node_modules/.bin/playwright ENOENT'));
    expect(spawned).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
    expect(kill).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  });
});

describe('main', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('pauses a real 15 s between tries and reads the real clock', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    spawned
      .mockReset()
      .mockImplementationOnce(() => installer({ status: 1 }))
      .mockImplementationOnce(() => installer());
    const done = main();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(spawned).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBe(0);
    expect(spawned).toHaveBeenCalledTimes(2);
  });
});
