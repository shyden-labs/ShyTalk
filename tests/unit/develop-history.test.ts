import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { withoutPinnedShas, withoutYamlComments, withoutYamlQuotes } from './source-text.ts';
import { jobsOf } from './workflow-honesty.ts';
import { judge, main, realDeps, type Deps } from '../../scripts/develop-history.ts';

/**
 * develop takes squashed tickets, and one kind of merge commit alone: one that brings in commits
 * from main that develop lacked, so main's history stays inside develop and a release can keep
 * fast-forwarding main (shyden-labs/repo-template#236; Shyden 2026-12-06: every branch takes main
 * in, and whatever reaches develop from main lands as a merge commit, the git-flow standard). Each
 * commit a push brings to develop is judged. git is stood in: a unit test starts no process.
 */

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const exec = vi.mocked(execFileSync);

beforeEach(() => {
  exec.mockReset();
});

const [A, B, C, D, M] = ['a', 'b', 'c', 'd', 'm'].map((x) => x.repeat(40)) as [string, string, string, string, string];
const ZERO = '0'.repeat(40);

describe('judge', () => {
  it('passes squashed commits, which have one parent', () => {
    expect(judge([[A, B]], () => false)).toEqual([]);
  });

  it('passes a merge commit whose merged side brings in commits from main that develop lacked', () => {
    expect(judge([[A, B, M]], (first, second) => first === B && second === M)).toEqual([]);
  });

  it('names a merge commit that brings nothing from main, such as a ticket merged unsquashed', () => {
    expect(judge([[A, B, C]], () => false)).toEqual([
      `${A.slice(0, 7)} merges ${C.slice(0, 7)}, which brings nothing from main: develop takes a merge commit only when it brings in main`,
    ]);
  });

  it('names a merge of more than two parents', () => {
    expect(judge([[A, B, M, D]], () => true)).toEqual([
      `${A.slice(0, 7)} has 3 parents: develop takes a merge commit only when it brings in main`,
    ]);
  });
});

function deps({ list = `${A} ${B}\n`, bringing = [] as string[] } = {}) {
  const calls: string[][] = [];
  const lines: string[] = [];
  const d: Deps = {
    git: (args) => {
      calls.push(args);
      return list;
    },
    bringsFromMain: (first, second) => {
      calls.push(['brings-from-main', first, second]);
      return bringing.includes(second);
    },
    log: (line) => lines.push(line),
  };
  return { d, calls, lines };
}

describe('main', () => {
  it('judges each commit the push brought, and passes squashed ones', () => {
    const { d, calls, lines } = deps();
    expect(main([B, A], d)).toBe(0);
    expect(calls).toEqual([['rev-list', '--parents', `${B}..${A}`]]);
    expect(lines).toEqual(['Commits judged on develop: 1. Every merge commit brings in main.']);
  });

  it("judges only the pushed commit when there is no earlier one, as on a branch's first push", () => {
    const { d, calls } = deps();
    expect(main([ZERO, A], d)).toBe(0);
    expect(calls).toEqual([['rev-list', '--parents', '-1', A]]);
  });

  it('fails naming each wrong merge', () => {
    const { d, lines } = deps({ list: `${A} ${B} ${C}\n${B} ${D} ${M}\n`, bringing: [M] });
    expect(main([D, A], d)).toBe(1);
    expect(lines).toEqual([
      `::error title=develop took a merge that does not bring in main::${A.slice(0, 7)} merges ${C.slice(0, 7)}, which brings nothing from main: develop takes a merge commit only when it brings in main`,
    ]);
  });

  it.each([[[]], [[A]], [[A, B, C]]])('refuses the arguments %j', (args) => {
    const { d, lines } = deps();
    expect(main(args, d)).toBe(1);
    expect(lines).toEqual(['::error title=Usage::node scripts/develop-history.ts <before sha> <after sha>']);
  });
});

describe('realDeps', () => {
  const OPTIONS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

  it('runs git by its fixed path', () => {
    exec.mockReturnValue('out');
    expect(realDeps().git(['rev-list', 'x'])).toBe('out');
    expect(exec).toHaveBeenCalledWith('/fixed/git', ['rev-list', 'x'], OPTIONS);
  });

  // The main commits the merged side holds are those up to its merge base with origin/main; it
  // brings in main when any of them is missing from the first parent.
  it('reads a merge as bringing in main when main commits it holds are missing from develop', () => {
    exec.mockReturnValueOnce(`${M}\n`).mockReturnValueOnce('2\n');
    expect(realDeps().bringsFromMain(B, C)).toBe(true);
    expect(exec).toHaveBeenNthCalledWith(1, '/fixed/git', ['merge-base', C, 'origin/main'], OPTIONS);
    expect(exec).toHaveBeenNthCalledWith(2, '/fixed/git', ['rev-list', '--count', M, `^${B}`], OPTIONS);
  });

  it('reads a merge as bringing nothing when develop already holds every main commit it has', () => {
    exec.mockReturnValueOnce(`${M}\n`).mockReturnValueOnce('0\n');
    expect(realDeps().bringsFromMain(B, C)).toBe(false);
  });

  it('reads a merge as bringing nothing when its side shares no history with main, from git exiting 1', () => {
    exec.mockImplementationOnce(() => {
      throw Object.assign(new Error('Command failed'), { status: 1 });
    });
    expect(realDeps().bringsFromMain(B, C)).toBe(false);
  });

  it('lets any other git failure through', () => {
    exec.mockImplementation(() => {
      throw Object.assign(new Error('fatal: bad object'), { status: 128 });
    });
    expect(() => realDeps().bringsFromMain(B, C)).toThrow('fatal: bad object');
  });

  it('prints a line', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    realDeps().log('hello');
    expect(print).toHaveBeenCalledWith('hello');
    print.mockRestore();
  });
});

describe('ci.yml', () => {
  const ci = withoutYamlQuotes(withoutYamlComments(withoutPinnedShas(readFileSync('.github/workflows/ci.yml', 'utf8'))));

  it('judges the commits every push to develop brings, and no other branch’s, in build-and-test, reading the whole history', () => {
    const job = jobsOf(ci)['build-and-test'] ?? '';
    expect(job).toContain(
      withoutYamlQuotes(
        [
          '      - name: Refuse a merge commit that does not bring in main',
          "        if: ${{ github.event_name == 'push' && github.ref_name == 'develop' }}",
          '        env:',
          '          BEFORE: ${{ github.event.before }}',
          '          AFTER: ${{ github.sha }}',
          '        run: node scripts/develop-history.ts "$BEFORE" "$AFTER"',
        ].join('\n'),
      ),
    );
    expect(job).toContain(['      - uses: actions/checkout@<sha>', '        with:', '          fetch-depth: 0'].join('\n'));
  });
});
