import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { main, realDeps, type Deps } from '../../scripts/promote.ts';

/**
 * After the production deploy (shyden-labs/repo-template#235 AC2; shyden-labs/ShyTalk#638): the tag's release is
 * marked latest with the change logs since the last live release. A rollback deploys an older good tag, and an open
 * issue says one is in effect until a fixed tag ships. git and gh are stood in: a unit test starts no process.
 */

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const exec = vi.mocked(execFileSync);

beforeEach(() => {
  exec.mockReset();
});

const TAG_SHA = 'a'.repeat(40);

/** `live: null` stands for no live release yet (undefined would take the default). */
function deps({ live = 'v1.1.0', onMain = true }: { live?: string | null; onMain?: boolean } = {}) {
  const ran: string[][] = [];
  const lines: string[] = [];
  const d: Deps = {
    git: (args) => {
      ran.push(['git', ...args]);
      return `${TAG_SHA}\n`;
    },
    isAncestor: (older, newer) => {
      ran.push(['is-ancestor', older, newer]);
      return onMain;
    },
    latestLive: () => {
      ran.push(['latest-live']);
      return live ?? undefined;
    },
    run: (tool, args) => {
      ran.push([tool, ...args]);
    },
    log: (line) => lines.push(line),
  };
  return { d, ran, lines };
}

const ENV = { GITHUB_REPOSITORY: 'shyden-labs/example' };
const READS = [['git', 'rev-parse', 'refs/tags/v1.2.0^{commit}'], ['is-ancestor', TAG_SHA, 'origin/main'], ['latest-live']];
const MARK_LATEST = ['gh', 'release', 'edit', 'v1.2.0', '--prerelease=false', '--latest', '--notes-file', 'live-notes.md'];

// Every merge lands on main (shyden-labs/ShyTalk#638), so main is usually ahead of the release going live: what is
// live is the release marked latest, and only going back from that is a rollback.
describe('main', () => {
  it.each([
    ['newer than the live one', 'v1.1.0'],
    ['the first to go live', null],
    ['the live one, deployed again', 'v1.2.0'],
    ['newer by number, not by text', 'v1.1.10'],
  ])('marks a release latest with its live notes when it is %s', (_kind, live) => {
    const { d, ran, lines } = deps({ live });
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(0);
    expect(ran).toEqual([...READS, MARK_LATEST]);
    expect(lines).toEqual(['v1.2.0 is marked the latest release']);
  });

  it('on a rollback, marks the older release latest and opens an issue saying so', () => {
    const { d, ran, lines } = deps({ live: 'v1.10.0' });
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
        `Production was rolled back from v1.10.0 to v1.2.0 (${TAG_SHA.slice(0, 7)}). Close this issue when a fixed tag is live.`,
      ],
    ]);
    expect(lines).toEqual(['v1.2.0 is older than v1.10.0, the release that was live: a rollback', 'v1.2.0 is marked the latest release']);
  });

  it('refuses a tag main does not hold, changing nothing', () => {
    const { d, ran, lines } = deps({ onMain: false });
    expect(main(['v1.2.0', 'live-notes.md'], ENV, d)).toBe(1);
    expect(ran).toEqual(READS.slice(0, 2));
    expect(lines).toEqual([`::error title=Not from main::v1.2.0 is on ${TAG_SHA.slice(0, 7)}, which main does not hold`]);
  });

  it('in a rehearsal, prints each command it would run and runs none', () => {
    const { d, ran, lines } = deps();
    expect(main(['v1.2.0', 'live-notes.md'], { ...ENV, REHEARSAL: 'true' }, d)).toBe(0);
    expect(ran).toEqual(READS);
    expect(lines).toEqual([`Rehearsal, so not run: ${MARK_LATEST.join(' ')}`, 'v1.2.0 is marked the latest release']);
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
