import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { isAbsolute, resolve } from 'node:path';
import { install, main } from '../../scripts/install-edge.ts';

// The installer is stood in: a unit test starts no process.
vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
const spawn = vi.mocked(spawnSync);

/**
 * The msedge end-to-end job installs Edge with Playwright, which downloads Microsoft's signing key, Edge and Edge's OS
 * packages. A failed download is tried again inside its own step, a pause apart, each failure named, failing only at a
 * stated limit (global rule, Shyden 2026-12-13): 3 tries, 15 s apart, all inside 210 s. shyden-labs/ShyTalk#774: one
 * broken download of the key (1,484 bytes, `gpg: no valid OpenPGP data found`) failed develop's run 53249679577.
 */

function ran(over: Partial<SpawnSyncReturns<string>> = {}): SpawnSyncReturns<string> {
  return { pid: 7, output: [], stdout: '', stderr: '', status: 0, signal: null, ...over };
}

const etimedout = (): NodeJS.ErrnoException =>
  Object.assign(new Error('spawnSync node_modules/.bin/playwright ETIMEDOUT'), { code: 'ETIMEDOUT' });

const keyBroken = ran({
  status: 1,
  stdout: 'Get:1 https://packages.microsoft.com/keys/microsoft.asc [1484 B]\n',
  stderr: 'gpg: no valid OpenPGP data found.\n',
});

describe('install', () => {
  const stdout = vi.spyOn(process.stdout, 'write');
  const stderr = vi.spyOn(process.stderr, 'write');
  // Stood in so no test waits or reads the real clock.
  const pause = vi.fn<(ms: number) => Promise<unknown>>();
  const clock = vi.fn<() => number>();

  beforeEach(() => {
    spawn.mockReset();
    pause.mockReset().mockResolvedValue(undefined);
    clock.mockReset().mockReturnValue(0);
    stdout.mockReset().mockReturnValue(true);
    stderr.mockReset().mockReturnValue(true);
  });

  afterAll(() => {
    stdout.mockRestore();
    stderr.mockRestore();
  });

  const warnings = (): string[] => stdout.mock.calls.map(([t]) => String(t)).filter((t) => t.startsWith('::warning::'));
  const timeouts = (): unknown[] => spawn.mock.calls.map((call) => call[2]?.timeout);

  it("runs the repository's own Playwright by its full path, never one found on PATH (SonarCloud S4036)", async () => {
    spawn.mockReturnValue(ran());
    await install(pause, clock);
    const command = spawn.mock.calls[0]?.[0] ?? '';
    expect(isAbsolute(command)).toBe(true);
    expect(command).toBe(resolve(import.meta.dirname, '../../node_modules/.bin/playwright'));
  });

  it('installs Edge once with its OS packages, passing the output through, each try killed after 165 s', async () => {
    spawn.mockReturnValue(ran({ stdout: 'Edge is installed\n', stderr: 'debconf: delaying package configuration\n' }));
    await expect(install(pause, clock)).resolves.toBe(0);
    // 10 green runs took 15-21 s to install, 136-147 s when the cache missed.
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      resolve(import.meta.dirname, '../../node_modules/.bin/playwright'),
      ['install', '--with-deps', 'msedge'],
      {
        encoding: 'utf8',
        stdio: ['inherit', 'pipe', 'pipe'],
        timeout: 165_000,
        killSignal: 'SIGKILL',
      },
    );
    expect(stdout).toHaveBeenCalledWith('Edge is installed\n');
    expect(stderr).toHaveBeenCalledWith('debconf: delaying package configuration\n');
    expect(pause).not.toHaveBeenCalled();
    expect(warnings()).toEqual([]);
  });

  it.each([
    ['a failed exit by its last line', keyBroken, 'the installer exited 1; its last line was: gpg: no valid OpenPGP data found.'],
    ['a failed exit that printed nothing', ran({ status: 2 }), 'the installer exited 2; its last line was: (nothing printed)'],
    [
      'a killed installer by its signal',
      ran({ status: null, signal: 'SIGKILL', stderr: 'Unpacking libnss3\n' }),
      'the installer exited on SIGKILL; its last line was: Unpacking libnss3',
    ],
    [
      'a stall by its last download',
      ran({
        status: null,
        signal: 'SIGKILL',
        error: etimedout(),
        stdout:
          'Get:6 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libnss3 [1,445 kB]\nGet:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxss1 [8,882 B]\nReading package lists...\n',
      }),
      'the installer stalled at 165 s; its last download was: Get:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libxss1 [8,882 B]',
    ],
    [
      'a stall with no download by its last line',
      ran({ status: null, signal: 'SIGKILL', error: etimedout(), stderr: 'Downloading Microsoft Edge\n' }),
      'the installer stalled at 165 s; its last line was: Downloading Microsoft Edge',
    ],
    [
      'a stall that printed nothing',
      ran({ status: null, signal: 'SIGKILL', error: etimedout() }),
      'the installer stalled at 165 s; its last line was: (nothing printed)',
    ],
  ])('tries again after 15 s, naming %s', async (_, failed, cause) => {
    spawn.mockReturnValueOnce(failed).mockReturnValueOnce(ran());
    await expect(install(pause, clock)).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(warnings()).toEqual([`::warning::Edge install try 1 of 3 failed: ${cause}\n`]);
  });

  it('passes a failed try’s output through before trying again', async () => {
    spawn.mockReturnValueOnce(keyBroken).mockReturnValueOnce(ran());
    await install(pause, clock);
    expect(stdout).toHaveBeenCalledWith('Get:1 https://packages.microsoft.com/keys/microsoft.asc [1484 B]\n');
    expect(stderr).toHaveBeenCalledWith('gpg: no valid OpenPGP data found.\n');
  });

  it('fails after 3 failed tries, naming the last, with a pause before each later try', async () => {
    spawn.mockReturnValue(keyBroken);
    await expect(install(pause, clock)).rejects.toThrow(
      new Error('Edge install failed in 3 tries: the installer exited 1; its last line was: gpg: no valid OpenPGP data found.'),
    );
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[15_000], [15_000]]);
    expect(warnings().map((w) => w.slice(0, 35))).toEqual([
      '::warning::Edge install try 1 of 3 ',
      '::warning::Edge install try 2 of 3 ',
      '::warning::Edge install try 3 of 3 ',
    ]);
  });

  it('gives a later try only what is left of 210 s, and tries no more once it is spent', async () => {
    // The clock is read at the start and before each try. Started at 5 s; try 1 stalls at 165 s, so after its pause 30 s are left; try 2 spends them.
    clock.mockReturnValueOnce(5_000).mockReturnValueOnce(5_000).mockReturnValueOnce(185_000).mockReturnValue(215_000);
    spawn.mockReturnValue(ran({ status: null, signal: 'SIGKILL', error: etimedout() }));
    await expect(install(pause, clock)).rejects.toThrow(
      new Error('Edge install failed in 2 tries: the installer stalled at 30 s; its last line was: (nothing printed)'),
    );
    expect(timeouts()).toEqual([165_000, 30_000]);
  });

  it('still tries with the last millisecond left', async () => {
    clock.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(209_999);
    spawn.mockReturnValueOnce(keyBroken).mockReturnValueOnce(ran());
    await expect(install(pause, clock)).resolves.toBe(0);
    expect(timeouts()).toEqual([165_000, 1]);
  });

  it('fails at once when the installer cannot start, which is no failed download', async () => {
    spawn.mockReturnValue(ran({ status: null, error: new Error('spawnSync node_modules/.bin/playwright ENOENT') }));
    await expect(install(pause, clock)).rejects.toThrow(
      new Error('the Edge installer did not start: spawnSync node_modules/.bin/playwright ENOENT'),
    );
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
    expect(stdout).not.toHaveBeenCalled();
  });
});

describe('main', () => {
  it('pauses a real 15 s between tries and reads the real clock', async () => {
    vi.useFakeTimers({ now: 1_000_000 });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    spawn
      .mockReset()
      .mockReturnValueOnce(ran({ status: 1 }))
      .mockReturnValueOnce(ran());
    const done = main();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBe(0);
    // 15 s of the 210 s gone, so the second try still has its full 165 s.
    expect(spawn.mock.calls.map((call) => call[2]?.timeout)).toEqual([165_000, 165_000]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
