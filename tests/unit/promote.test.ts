import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { decide, main, realDeps, type Deps } from '../../scripts/promote.ts';

/**
 * After the production deploy (shyden-labs/repo-template#235 AC2; Shyden 2026-11-29): `main`
 * holds only what is live, so it fast-forwards to the deployed tag, never by force, and the
 * tag's release is marked latest with the change logs since the last live release. A rollback
 * deploys an older good tag: `main` never moves back, and an open issue says a rollback is in
 * effect until a fixed tag ships. git and gh are stood in: a unit test starts no process.
 */

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const exec = vi.mocked(execFileSync);

beforeEach(() => {
  exec.mockReset();
});

const TAG_SHA = 'a'.repeat(40);
const MAIN_SHA = 'b'.repeat(40);

describe('decide', () => {
  it('does nothing to main when it already holds the tag', () => {
    expect(decide({ tag: TAG_SHA, main: TAG_SHA, mainBehindTag: true, tagBehindMain: true })).toBe('current');
  });

  it('fast-forwards main when the tag is ahead of it', () => {
    expect(decide({ tag: TAG_SHA, main: MAIN_SHA, mainBehindTag: true, tagBehindMain: false })).toBe('fast-forward');
  });

  it('calls an older tag a rollback, so main stays where it is', () => {
    expect(decide({ tag: TAG_SHA, main: MAIN_SHA, mainBehindTag: false, tagBehindMain: true })).toBe('rollback');
  });

  it('refuses a tag that has diverged from main', () => {
    expect(decide({ tag: TAG_SHA, main: MAIN_SHA, mainBehindTag: false, tagBehindMain: false })).toBe('diverged');
  });
});

function deps({ tagSha = TAG_SHA, mainSha = MAIN_SHA, mainBehindTag = true, tagBehindMain = false } = {}) {
  const ran: string[][] = [];
  const lines: string[] = [];
  const d: Deps = {
    git: (args) => {
      ran.push(['git', ...args]);
      return args[1] === 'origin/main' ? `${mainSha}\n` : `${tagSha}\n`;
    },
    isAncestor: (older, newer) => {
      ran.push(['is-ancestor', older, newer]);
      return older === mainSha ? mainBehindTag : tagBehindMain;
    },
    run: (tool, args) => {
      ran.push([tool, ...args]);
    },
    log: (line) => lines.push(line),
  };
  return { d, ran, lines };
}

const ENV = { GITHUB_REPOSITORY: 'shyden-labs/example' };
const READS = [
  ['git', 'rev-parse', 'refs/tags/v1.2.0^{commit}'],
  ['git', 'rev-parse', 'origin/main'],
  ['is-ancestor', MAIN_SHA, TAG_SHA],
  ['is-ancestor', TAG_SHA, MAIN_SHA],
];
const MARK_LATEST = ['gh', 'release', 'edit', 'v1.2.0', '--prerelease=false', '--latest', '--notes-file', 'live-notes.md'];

describe('main', () => {
  it('fast-forwards main to the tag with a plain push, then marks the release latest with the live notes', () => {
    const { d, ran, lines } = deps();
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(0);
    expect(ran).toEqual([...READS, ['git', 'push', 'origin', `${TAG_SHA}:refs/heads/main`], MARK_LATEST]);
    expect(lines).toEqual([
      `main moves from ${MAIN_SHA.slice(0, 7)} to v1.2.0 (${TAG_SHA.slice(0, 7)})`,
      'v1.2.0 is marked the latest release',
    ]);
  });

  it('leaves main alone when it already holds the tag, and still marks the release latest', () => {
    const { d, ran, lines } = deps({ mainSha: TAG_SHA });
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(0);
    expect(ran.filter((call) => call[1] === 'push')).toEqual([]);
    expect(ran.at(-1)).toEqual(MARK_LATEST);
    expect(lines[0]).toBe(`main already holds v1.2.0 (${TAG_SHA.slice(0, 7)})`);
  });

  it('on a rollback, never moves main back: it marks the older release latest and opens an issue saying so', () => {
    const { d, ran, lines } = deps({ mainBehindTag: false, tagBehindMain: true });
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(0);
    expect(ran.slice(READS.length)).toEqual([
      ['gh', 'release', 'edit', 'v1.2.0', '--latest'],
      [
        'gh',
        'issue',
        'create',
        '--title',
        'Rollback in effect: production runs v1.2.0',
        '--body',
        `Production was rolled back to v1.2.0 (${TAG_SHA.slice(0, 7)}). main stays at ${MAIN_SHA.slice(0, 7)} and never moves back. Close this issue when a fixed tag is live.`,
      ],
    ]);
    expect(lines).toEqual([
      `v1.2.0 is older than main (${MAIN_SHA.slice(0, 7)}): a rollback, so main stays where it is`,
      'v1.2.0 is marked the latest release',
    ]);
  });

  it('refuses a tag that has diverged from main, changing nothing', () => {
    const { d, ran, lines } = deps({ mainBehindTag: false, tagBehindMain: false });
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(1);
    expect(ran).toEqual(READS);
    expect(lines).toEqual([
      `::error title=main cannot fast-forward::v1.2.0 (${TAG_SHA.slice(0, 7)}) and main (${MAIN_SHA.slice(0, 7)}) have diverged: main only ever fast-forwards to a released tag`,
    ]);
  });

  it('in a rehearsal, prints each command it would run and runs none', () => {
    const { d, ran, lines } = deps();
    expect(main(['v1.2.0', 'live-notes.md'], { ...ENV, REHEARSAL: 'true' }, d)).toBe(0);
    expect(ran).toEqual(READS);
    expect(lines).toEqual([
      `main moves from ${MAIN_SHA.slice(0, 7)} to v1.2.0 (${TAG_SHA.slice(0, 7)})`,
      `Rehearsal, so not run: git push origin ${TAG_SHA}:refs/heads/main`,
      `Rehearsal, so not run: ${MARK_LATEST.join(' ')}`,
      'v1.2.0 is marked the latest release',
    ]);
  });

  it.each(['v1.2', 'main', '--force', 'v1.2.0^'])('refuses %j, which is not a release tag, reading nothing', (tag) => {
    const { d, ran, lines } = deps();
    expect(main([tag, 'live-notes.md'], ENV, d)).toBe(1);
    expect(ran).toEqual([]);
    expect(lines).toEqual([`::error title=Not a release tag::${tag} is not a release tag: a release is vMAJOR.MINOR.PATCH`]);
  });

  it.each([[[]], [['v1.2.0']], [['v1.2.0', 'notes.md', 'extra']]])('refuses the arguments %j', (args) => {
    const { d, lines } = deps();
    expect(main(args, ENV, d)).toBe(1);
    expect(lines).toEqual(['::error title=Usage::node scripts/promote.ts <tag> <live notes file>']);
  });
});

describe('realDeps', () => {
  const OPTIONS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

  it('runs git by its fixed path', () => {
    exec.mockReturnValue('out');
    expect(realDeps().git(['rev-parse', 'origin/main'])).toBe('out');
    expect(exec).toHaveBeenCalledWith('/fixed/git', ['rev-parse', 'origin/main'], OPTIONS);
  });

  it('reads one commit as an ancestor of another from git merge-base', () => {
    exec.mockReturnValue('');
    expect(realDeps().isAncestor('x', 'y')).toBe(true);
    expect(exec).toHaveBeenCalledWith('/fixed/git', ['merge-base', '--is-ancestor', 'x', 'y'], OPTIONS);
  });

  it('reads "not an ancestor" from git exiting 1', () => {
    exec.mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), { status: 1 });
    });
    expect(realDeps().isAncestor('x', 'y')).toBe(false);
  });

  it('lets any other git failure through', () => {
    exec.mockImplementation(() => {
      throw Object.assign(new Error('fatal: Not a valid commit name'), { status: 128 });
    });
    expect(() => realDeps().isAncestor('x', 'y')).toThrow('fatal: Not a valid commit name');
  });

  it('runs a tool by its fixed path, its output shown in the log', () => {
    exec.mockReturnValue('');
    realDeps().run('gh', ['release', 'edit', 'v1']);
    expect(exec).toHaveBeenCalledWith('/fixed/gh', ['release', 'edit', 'v1'], { stdio: 'inherit' });
  });

  it('prints a line', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    realDeps().log('hello');
    expect(print).toHaveBeenCalledWith('hello');
    print.mockRestore();
  });
});
