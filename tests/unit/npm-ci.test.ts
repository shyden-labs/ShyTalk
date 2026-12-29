import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { install, main, warnings } from '../../scripts/npm-ci.ts';
import { withoutYamlComments } from './source-text.ts';

// npm is stood in: a unit test starts no process.
vi.mock('node:child_process', () => ({ spawnSync: vi.fn() }));
// Each command runs by its full path (shyden-labs/ShyTalk#353), stood in here as /resolved/<name>.
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/resolved/${name}` }));
const spawn = vi.mocked(spawnSync);

/**
 * Every dependency install in CI fails on any warning npm prints (issue shyden-labs/repo-template#140;
 * global rule: warnings are build failures). `scripts/npm-ci.ts` runs `npm ci`,
 * passes its output through, and fails naming each warning line, or naming
 * npm's exit when the install itself failed.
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

describe('warnings', () => {
  it.each([
    ['npm warn', 'npm warn config production Use `--omit=dev` instead.'],
    ['npm WARN', 'npm WARN EBADENGINE Unsupported engine'],
    ['a deprecation', 'npm warn deprecated inflight@1.0.6: This module is not supported'],
    ['a node warning', '(node:4242) [DEP0040] DeprecationWarning: The `punycode` module is deprecated.'],
  ])('finds %s', (_, line) => {
    expect(warnings(`added 1 package\n${line}\n`)).toEqual([line]);
  });

  it('finds nothing in a clean install', () => {
    expect(warnings('\nadded 212 packages, and audited 213 packages in 3s\n\nfound 0 vulnerabilities\n')).toEqual([]);
  });

  it('does not take a package named after a warning for one', () => {
    expect(warnings('added npm-warn-checker@1.0.0\n')).toEqual([]);
  });
});

describe('install', () => {
  const out = vi.spyOn(process.stdout, 'write');
  const err = vi.spyOn(process.stderr, 'write');
  // The pause between tries is stood in, so no test waits 15 s.
  const pause = vi.fn<(ms: number) => Promise<unknown>>();

  beforeEach(() => {
    spawn.mockReset();
    pause.mockReset().mockResolvedValue(undefined);
    out.mockReset().mockReturnValue(true);
    err.mockReset().mockReturnValue(true);
  });

  afterAll(() => {
    out.mockRestore();
    err.mockRestore();
  });

  const reset = result({ status: 1, stderr: 'npm error code ECONNRESET\nnpm error network aborted\n' });
  const timedOut = Object.assign(new Error('spawnSync npm ETIMEDOUT'), { code: 'ETIMEDOUT' });
  const stalled = result({
    status: null,
    signal: 'SIGKILL',
    error: timedOut,
    stderr: 'npm http fetch GET 200 https://registry.npmjs.org/a\nnpm http fetch GET https://registry.npmjs.org/stuck\n',
  });
  const warned = (): string[] => out.mock.calls.map(([text]) => String(text)).filter((t) => t.startsWith('::warning::'));

  it('runs npm ci with its output captured, passes a clean install, and tries it only once', async () => {
    spawn.mockReturnValue(result({ stdout: 'added 212 packages\n' }));
    await expect(install(pause)).resolves.toBe(0);
    // Killed after 120 s (shyden-labs/ShyTalk#375): 53 CI installs measured 2026-11-26 took 4-33 s, median 7.
    expect(spawn).toHaveBeenCalledExactlyOnceWith('/resolved/npm', ['ci'], {
      encoding: 'utf8',
      stdio: ['inherit', 'pipe', 'pipe'],
      timeout: 120_000,
      killSignal: 'SIGKILL',
    });
    expect(out).toHaveBeenCalledWith('added 212 packages\n');
    expect(pause).not.toHaveBeenCalled();
    expect(warned()).toEqual([]);
  });

  it('tries a failed download again after 15 s, naming the failed try and its last line', async () => {
    spawn.mockReturnValueOnce(reset).mockReturnValueOnce(result({ stdout: 'added 212 packages\n' }));
    await expect(install(pause)).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(pause).toHaveBeenCalledExactlyOnceWith(15_000);
    expect(warned()).toEqual(['::warning::npm ci try 1 of 3 failed: npm ci exited 1; its last line was: npm error network aborted\n']);
    expect(err).toHaveBeenCalledWith('npm error code ECONNRESET\nnpm error network aborted\n');
  });

  it('tries a stalled install again, naming the stall', async () => {
    spawn.mockReturnValueOnce(stalled).mockReturnValueOnce(result({}));
    await expect(install(pause)).resolves.toBe(0);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(warned()).toEqual([
      '::warning::npm ci try 1 of 3 failed: npm ci stalled at 120 s; its last line was: npm http fetch GET https://registry.npmjs.org/stuck\n',
    ]);
  });

  it('tries a killed install again', async () => {
    spawn.mockReturnValueOnce(result({ status: null, signal: 'SIGKILL' })).mockReturnValueOnce(result({}));
    await expect(install(pause)).resolves.toBe(0);
    expect(warned()).toEqual(['::warning::npm ci try 1 of 3 failed: npm ci exited on SIGKILL; its last line was: (nothing printed)\n']);
  });

  it('fails after 3 tries, naming the last cause, with two pauses between them', async () => {
    spawn.mockReturnValueOnce(reset).mockReturnValueOnce(stalled).mockReturnValueOnce(reset);
    await expect(install(pause)).rejects.toThrow('npm ci failed in 3 tries: npm ci exited 1; its last line was: npm error network aborted');
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(pause.mock.calls).toEqual([[15_000], [15_000]]);
    expect(warned()).toHaveLength(3);
  });

  it('fails a warning on stderr at once, naming each line, and never tries again', async () => {
    spawn.mockReturnValue(result({ stderr: 'npm warn deprecated a@1: gone\nnpm WARN b\n' }));
    await expect(install(pause)).rejects.toThrow('npm ci printed 2 warning(s):\nnpm warn deprecated a@1: gone\nnpm WARN b');
    expect(err).toHaveBeenCalledWith('npm warn deprecated a@1: gone\nnpm WARN b\n');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it('fails a warning on stdout at once', async () => {
    spawn.mockReturnValue(result({ stdout: 'npm warn x\n' }));
    await expect(install(pause)).rejects.toThrow('npm ci printed 1 warning(s):\nnpm warn x');
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('fails at once when npm cannot start, which is no failed download', async () => {
    spawn.mockReturnValue(result({ status: null, error: new Error('spawn npm ENOENT') }));
    await expect(install(pause)).rejects.toThrow('npm ci did not run: spawn npm ENOENT');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(pause).not.toHaveBeenCalled();
  });

  it('names a stall with no output at all', async () => {
    spawn.mockReturnValue(result({ status: null, signal: 'SIGKILL', error: timedOut }));
    await expect(install(pause)).rejects.toThrow('npm ci failed in 3 tries: npm ci stalled at 120 s; its last line was: (nothing printed)');
  });
});

describe('main', () => {
  it('installs with the real 15 s pause', async () => {
    vi.useFakeTimers();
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
    expect(spawn).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
});

const WORKFLOWS = '.github/workflows';
const INSTALL = 'node scripts/npm-ci.ts';

/** Each `<file>:<line> <text>` that installs with npm other than through the script. */
function plainInstalls(file: string, text: string): string[] {
  return withoutYamlComments(text)
    .split('\n')
    .flatMap((line, i) => (/\bnpm\s+(?:ci|install|i)\b/.test(line) ? [`${file}:${i + 1} ${line.trim()}`] : []));
}

describe('every workflow installs through the script', () => {
  const workflows = readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));

  it('finds no plain npm install in any workflow', () => {
    expect(workflows.flatMap((f) => plainInstalls(f, readFileSync(`${WORKFLOWS}/${f}`, 'utf8')))).toEqual([]);
  });

  it.each([
    ['npm ci', '      - run: npm ci\n'],
    ['npm install', '      - run: npm install\n'],
    ['npm i', '      - run: npm i --no-audit\n'],
    ['a multi-line run', '      - run: |\n          npm ci\n'],
  ])('refuses %s', (_, text) => {
    expect(plainInstalls('ci.yml', text)).toHaveLength(1);
  });

  it('allows the script and a comment naming npm ci', () => {
    expect(plainInstalls('ci.yml', `      # was npm ci\n      - run: ${INSTALL}\n`)).toEqual([]);
  });
});
