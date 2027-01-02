import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { install, main } from '../../scripts/install-edge.ts';

// Playwright's installer is stood in: a unit test starts no process.
vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
const spawn = vi.mocked(spawnSync);

/**
 * CI's Edge install is a download (Microsoft's signing key, Edge and its OS packages), so a failed one is tried again
 * within its step, 15 s apart, each failure named, failing only after 3 tries or when the step's 210 s are spent
 * (global rule, Shyden 2026-12-13; shyden-labs/ShyTalk#774: one broken download of Microsoft's key failed develop).
 */

const result = (over: Partial<SpawnSyncReturns<string>>): SpawnSyncReturns<string> => ({
  pid: 1,
  output: [],
  stdout: '',
  stderr: '',
  status: 0,
  signal: null,
  ...over,
});

const OPTIONS = { encoding: 'utf8', stdio: ['inherit', 'pipe', 'pipe'], killSignal: 'SIGKILL' };

describe('install', () => {
  const out = vi.spyOn(process.stdout, 'write');
  const err = vi.spyOn(process.stderr, 'write');
  // The pause between tries and the clock are stood in, so no test waits.
  const pause = vi.fn<(ms: number) => Promise<unknown>>();
  const now = vi.fn<() => number>();

  beforeEach(() => {
    spawn.mockReset();
    pause.mockReset().mockResolvedValue(undefined);
    now.mockReset().mockReturnValue(0);
    out.mockReset().mockReturnValue(true);
    err.mockReset().mockReturnValue(true);
  });

  afterAll(() => {
    out.mockRestore();
    err.mockRestore();
  });

  const badKey = result({
    status: 1,
    stdout: 'Get:1 https://packages.microsoft.com/keys/microsoft.asc [1484 B]\n',
    stderr: 'gpg: no valid OpenPGP data found.\n',
  });
  const timedOut = Object.assign(new Error('spawnSync node_modules/.bin/playwright ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const stalled = result({
    status: null,
    signal: 'SIGKILL',
    error: timedOut,
    stdout: 'Get:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libnss3 [1,445 kB]\nReading package lists...\n',
  });
  const warned = (): string[] => out.mock.calls.map(([text]) => String(text)).filter((t) => t.startsWith('::warning::'));

  it('runs Playwright installer for Edge with its output passed through, and tries a clean install only once', async () => {
    spawn.mockReturnValue(result({ stdout: 'msedge installed\n', stderr: 'apt notice\n' }));
    await expect(install(pause, now)).resolves.toBe(0);
    // Each try is killed after 165 s: 10 green runs took 15-21 s, 136-147 s on a cache miss.
    expect(spawn).toHaveBeenCalledExactlyOnceWith('node_modules/.bin/playwright', ['install', '--with-deps', 'msedge'], {
      ...OPTIONS,
      timeout: 165_000,
    });
    expect(out).toHaveBeenCalledWith('msedge installed\n');
    expect(err).toHaveBeenCalledWith('apt notice\n');
    expect(pause).not.toHaveBeenCalled();
    expect(warned()).toEqual([]);
  });

  it('tries a failed download again after 15 s, naming the failed try and its last line', async () => {
    spawn.mockReturnValueOnce(badKey).mockReturnValueOnce(result({}));
    await expect(install(pause, now)).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(warned()).toEqual([
      '::warning::Edge install try 1 of 3 failed: the installer exited 1; its last line was: gpg: no valid OpenPGP data found.\n',
    ]);
    expect(err).toHaveBeenCalledWith('gpg: no valid OpenPGP data found.\n');
  });

  it('tries a stalled install again, naming its last download', async () => {
    spawn.mockReturnValueOnce(stalled).mockReturnValueOnce(result({}));
    await expect(install(pause, now)).resolves.toBe(0);
    expect(warned()).toEqual([
      '::warning::Edge install try 1 of 3 failed: the installer stalled at 165 s; its last download was: Get:7 http://azure.archive.ubuntu.com/ubuntu noble/main amd64 libnss3 [1,445 kB]\n',
    ]);
  });

  it('names a stall with no download by its last line', async () => {
    spawn.mockReturnValueOnce(result({ ...stalled, stdout: '', stderr: 'Downloading Edge\n' })).mockReturnValueOnce(result({}));
    await expect(install(pause, now)).resolves.toBe(0);
    expect(warned()).toEqual([
      '::warning::Edge install try 1 of 3 failed: the installer stalled at 165 s; its last line was: Downloading Edge\n',
    ]);
  });

  it('tries a killed install again, naming the signal and an empty output', async () => {
    spawn.mockReturnValueOnce(result({ status: null, signal: 'SIGKILL' })).mockReturnValueOnce(result({}));
    await expect(install(pause, now)).resolves.toBe(0);
    expect(warned()).toEqual([
      '::warning::Edge install try 1 of 3 failed: the installer exited on SIGKILL; its last line was: (nothing printed)\n',
    ]);
  });

  it('fails after 3 tries, naming the last cause, with two pauses between them', async () => {
    spawn.mockReturnValueOnce(badKey).mockReturnValueOnce(badKey).mockReturnValueOnce(badKey);
    await expect(install(pause, now)).rejects.toThrow(
      'Edge install failed in 3 tries: the installer exited 1; its last line was: gpg: no valid OpenPGP data found.',
    );
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[15_000], [15_000]]);
    expect(warned()).toHaveLength(3);
  });

  it('gives a later try only what is left of the 210 s step, and stops when none is left', async () => {
    // Try 1 stalls at 165 s; after the 15 s pause 30 s are left; try 2 stalls with them, leaving nothing.
    now.mockReturnValueOnce(1_000).mockReturnValueOnce(1_000).mockReturnValueOnce(181_000).mockReturnValue(211_000);
    spawn.mockReturnValue(stalled);
    await expect(install(pause, now)).rejects.toThrow('Edge install failed in 2 tries: the installer stalled at 30 s;');
    expect(spawn.mock.calls.map(([, , options]) => options?.timeout)).toEqual([165_000, 30_000]);
    expect(pause).toHaveBeenCalledTimes(2);
  });

  it('still tries with the last millisecond of the budget', async () => {
    now.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(209_999);
    spawn.mockReturnValueOnce(badKey).mockReturnValueOnce(result({}));
    await expect(install(pause, now)).resolves.toBe(0);
    expect(spawn.mock.calls.map(([, , options]) => options?.timeout)).toEqual([165_000, 1]);
  });

  it('fails at once when the installer cannot start, which is no failed download', async () => {
    spawn.mockReturnValue(result({ status: null, error: new Error('spawnSync node_modules/.bin/playwright ENOENT') }));
    await expect(install(pause, now)).rejects.toThrow('the Edge installer did not run: spawnSync node_modules/.bin/playwright ENOENT');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });
});

describe('main', () => {
  it('installs with the real 15 s pause and the real clock', async () => {
    vi.useFakeTimers({ now: 0 });
    vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    spawn
      .mockReset()
      .mockReturnValueOnce(result({ status: 1 }))
      .mockReturnValueOnce(result({}));
    const done = main();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(spawn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(done).resolves.toBe(0);
    // 15 s of the 210 s are spent, so the second try still gets its full 165 s.
    expect(spawn.mock.calls.map(([, , options]) => options?.timeout)).toEqual([165_000, 165_000]);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});
