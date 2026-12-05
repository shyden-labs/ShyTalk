import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  isReleaseTag,
  ticketsOf,
  storyLine,
  previousTag,
  technicalLog,
  plainLog,
  buildNotes,
  main,
  realDeps,
  type Deps,
} from '../../scripts/changelog.ts';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', () => ({ writeFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const run = vi.mocked(execFileSync);

beforeEach(() => {
  run.mockReset();
  vi.mocked(writeFileSync).mockReset();
});

/**
 * A release's two change logs (shyden-labs/repo-template#234 AC2): the technical one lists each
 * squashed commit since the last release, and the plain-English one gives each ticket's Story
 * line. git and gh are stood in: a unit test starts no process.
 */

const COMMITS = [
  'a'.repeat(40) + '\tA ready check can wait on a selector (Refs #246) (#264)',
  'b'.repeat(40) + '\tchore(deps-dev): Bump eslint from 10.15.0 to 10.16.0 (#262)',
  'c'.repeat(40) + '\tThe smoke copies unchanged (Refs #248) (#251)',
  'd'.repeat(40) + '\tA follow-up on the selector (Refs #246) (#265)',
].join('\n');

const STORIES: Record<number, string> = {
  246: "## Story\nAs Shyden, a partner's smoke waits on a language-proof hook.\n\n## Context\nmore",
  248: '## Story\n\nAs Shyden, the smoke copies into any project unchanged.\n',
};

/** `latestLive: null` stands for no live release yet (undefined would take the default). */
function deps({
  tags = ['v1.0.0', 'v1.1.0', 'v1.2.0'],
  latestLive = 'v1.0.0',
  log = COMMITS,
}: { tags?: string[]; latestLive?: string | null; log?: string } = {}) {
  const calls: string[][] = [];
  const written: [string, string][] = [];
  const lines: string[] = [];
  const d: Deps = {
    git: (args) => {
      calls.push(args);
      if (args[0] === 'tag') return tags.join('\n');
      return log;
    },
    issues: () => {
      calls.push(['issues']);
      return Promise.resolve(
        new Map([
          ...Object.entries(STORIES).map(([n, body]): [number, { title: string; body: string }] => [
            Number(n),
            { title: `Title of #${n}`, body },
          ]),
          [250, { title: 'A ticket filed without a Story heading', body: '**Why:** it matters' }],
        ]),
      );
    },
    latestLive: () => {
      calls.push(['latest-live']);
      return Promise.resolve(latestLive ?? undefined);
    },
    write: (file, text) => written.push([file, text]),
    log: (line) => lines.push(line),
  };
  return { d, calls, written, lines };
}

describe('isReleaseTag', () => {
  it.each(['v0.0.0', 'v1.2.3', 'v10.20.30'])('takes %s', (tag) => {
    expect(isReleaseTag(tag)).toBe(true);
  });

  it.each(['1.2.3', 'v1.2', 'v1.2.3-rc.1', 'v01.2.3', 'v1.2.3 ', 'release/1.2.3', ''])('refuses %j', (tag) => {
    expect(isReleaseTag(tag)).toBe(false);
  });
});

describe('ticketsOf', () => {
  it('reads the ticket a squashed commit refers to', () => {
    expect(ticketsOf('A ready check can wait on a selector (Refs #246) (#264)')).toEqual([246]);
  });

  // shyden-labs/repo-template#269: steadyhand's subjects name several tickets.
  it('reads every ticket a commit names, each once, in the order first seen', () => {
    expect(ticketsOf('Unit runs keep temporary folders in memory (Refs #622, Refs #620) (#624)')).toEqual([622, 620]);
    expect(ticketsOf('Refs #7 and again Refs #7, then Refs #8')).toEqual([7, 8]);
  });

  it('reads none from a commit that refers to no ticket, even with a pull request number', () => {
    expect(ticketsOf('chore(deps-dev): Bump eslint (#262)')).toEqual([]);
  });
});

describe('storyLine', () => {
  it('reads the first line under ## Story, past blank lines', () => {
    expect(storyLine(STORIES[248] ?? '')).toBe('As Shyden, the smoke copies into any project unchanged.');
  });

  it('reads none from a body with no story', () => {
    expect(storyLine('## Context\nsomething')).toBeUndefined();
    expect(storyLine('## Story\n\n## Context')).toBeUndefined();
  });
});

describe('previousTag', () => {
  it('picks the highest release below the tag, by version, not by text', () => {
    expect(previousTag(['v1.9.0', 'v1.10.0', 'v2.0.0', 'v1.2.0'], 'v2.0.0')).toBe('v1.10.0');
  });

  it('ignores tags that are not releases, and the tag itself', () => {
    expect(previousTag(['v1.0.0', 'v1.1.0-rc.1', 'nightly', 'v1.1.0'], 'v1.1.0')).toBe('v1.0.0');
  });

  it('gives none for the first release', () => {
    expect(previousTag(['v1.0.0'], 'v1.0.0')).toBeUndefined();
    expect(previousTag([], 'v1.0.0')).toBeUndefined();
  });
});

describe('technicalLog', () => {
  it('lists each commit with its short SHA, newest first, as git gives them', () => {
    expect(technicalLog(COMMITS)).toEqual([
      `- A ready check can wait on a selector (Refs #246) (#264) (${'a'.repeat(7)})`,
      `- chore(deps-dev): Bump eslint from 10.15.0 to 10.16.0 (#262) (${'b'.repeat(7)})`,
      `- The smoke copies unchanged (Refs #248) (#251) (${'c'.repeat(7)})`,
      `- A follow-up on the selector (Refs #246) (#265) (${'d'.repeat(7)})`,
    ]);
  });

  it('lists nothing for no commits', () => {
    expect(technicalLog('')).toEqual([]);
  });
});

describe('plainLog', () => {
  it("gives each ticket's story once, and says so for a ticket the listing does not hold", () => {
    expect(
      plainLog([
        { ticket: 246, story: "As Shyden, a partner's smoke waits on a language-proof hook." },
        { ticket: 7, story: undefined },
      ]),
    ).toEqual(["- As Shyden, a partner's smoke waits on a language-proof hook. (#246)", '- #7 (its ticket was not found)']);
  });
});

describe('buildNotes', () => {
  it("builds both logs since the given release, reading every ticket's story in one call", async () => {
    const { d, calls } = deps();
    const notes = await buildNotes('v1.2.0', 'v1.1.0', d);
    expect(calls).toEqual([['log', '--format=%H%x09%s', 'v1.1.0..v1.2.0'], ['issues']]);
    expect(notes).toBe(
      [
        '## What changed since v1.1.0',
        '',
        "- As Shyden, a partner's smoke waits on a language-proof hook. (#246)",
        '- As Shyden, the smoke copies into any project unchanged. (#248)',
        '',
        '## Technical change log since v1.1.0',
        '',
        ...technicalLog(COMMITS),
        '',
      ].join('\n'),
    );
  });

  it('says so for a ticket the listing does not hold, such as a deleted one', async () => {
    const { d } = deps({ log: 'e'.repeat(40) + '\tA change (Refs #999) (#300)' });
    const notes = await buildNotes('v1.2.0', 'v1.1.0', d);
    expect(notes).toContain('- #999 (its ticket was not found)');
  });

  it("names each ticket a commit refers to, and falls back to a ticket's title when it has no Story line", async () => {
    const { d } = deps({ log: 'e'.repeat(40) + '\tTwo tickets at once (Refs #250, Refs #248) (#300)' });
    const notes = await buildNotes('v1.2.0', 'v1.1.0', d);
    expect(notes).toContain(
      ['- A ticket filed without a Story heading (#250)', '- As Shyden, the smoke copies into any project unchanged. (#248)'].join('\n'),
    );
  });

  it('covers the whole history for the first release, and reads no stories when no ticket changed', async () => {
    const { d, calls } = deps({ log: '' });
    const notes = await buildNotes('v1.0.0', undefined, d);
    expect(calls).toEqual([['log', '--format=%H%x09%s', 'v1.0.0']]);
    expect(notes).toBe(
      [
        '## What changed since the start',
        '',
        '- No ticket changed.',
        '',
        '## Technical change log since the start',
        '',
        '- No commit.',
        '',
      ].join('\n'),
    );
  });
});

describe('main', () => {
  it('writes the pre-release notes since the previous release tag on the tag', async () => {
    const { d, calls, written, lines } = deps();
    expect(await main(['pre', 'v1.2.0', 'notes.md'], d)).toBe(0);
    expect(calls.slice(0, 2)).toEqual([
      ['tag', '--merged', 'v1.2.0', '--list', 'v*.*.*'],
      ['log', '--format=%H%x09%s', 'v1.1.0..v1.2.0'],
    ]);
    expect(written.map(([file, text]) => [file, text.split('\n')[0]])).toEqual([['notes.md', '## What changed since v1.1.0']]);
    expect(lines).toEqual(['Change logs for v1.2.0 since v1.1.0 written to notes.md']);
  });

  it('writes the live notes since the previous live release', async () => {
    const { d, calls, written } = deps();
    expect(await main(['live', 'v1.2.0', 'notes.md'], d)).toBe(0);
    expect(calls.slice(0, 2)).toEqual([['latest-live'], ['log', '--format=%H%x09%s', 'v1.0.0..v1.2.0']]);
    expect(written[0]?.[1].split('\n')[0]).toBe('## What changed since v1.0.0');
  });

  it('writes the live notes since the start when nothing is live yet', async () => {
    const { d, calls } = deps({ latestLive: null });
    expect(await main(['live', 'v1.0.0', 'notes.md'], d)).toBe(0);
    expect(calls[1]).toEqual(['log', '--format=%H%x09%s', 'v1.0.0']);
  });

  it('refuses a tag that is not a release, writing nothing', async () => {
    const { d, written, lines } = deps();
    expect(await main(['pre', 'v1.2', 'notes.md'], d)).toBe(1);
    expect(written).toEqual([]);
    expect(lines).toEqual(['::error title=Not a release tag::v1.2 is not a release tag: a release is vMAJOR.MINOR.PATCH']);
  });

  it.each([[[]], [['pre', 'v1.2.0']], [['next', 'v1.2.0', 'notes.md']], [['pre', 'v1.2.0', 'notes.md', 'extra']]])(
    'refuses the arguments %j, naming the usage',
    async (args) => {
      const { d, lines } = deps();
      expect(await main(args, d)).toBe(1);
      expect(lines).toEqual(['::error title=Usage::node scripts/changelog.ts <pre|live> <vX.Y.Z tag> <notes file>']);
    },
  );
});

describe('realDeps', () => {
  const OPTIONS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

  it('runs git by its fixed path', () => {
    run.mockReturnValue('out');
    expect(realDeps().git(['tag', '--list'])).toBe('out');
    expect(run).toHaveBeenCalledWith('/fixed/git', ['tag', '--list'], OPTIONS);
  });

  it("reads every ticket's title and body through gh in one listing, open and closed", async () => {
    run.mockReturnValue(JSON.stringify([{ number: 246, title: 'T', body: '## Story\nAs Shyden, x.' }]));
    expect(await realDeps().issues()).toEqual(new Map([[246, { title: 'T', body: '## Story\nAs Shyden, x.' }]]));
    expect(run).toHaveBeenCalledWith('/fixed/gh', ['issue', 'list', '--state', 'all', '--limit', '100000', '--json', 'number,title,body'], {
      ...OPTIONS,
      maxBuffer: 256 * 1024 * 1024,
    });
  });

  it('reads the latest live release through gh', async () => {
    run.mockReturnValue('v1.0.0\n');
    expect(await realDeps().latestLive()).toBe('v1.0.0');
    expect(run).toHaveBeenCalledWith('/fixed/gh', ['release', 'view', '--json', 'tagName', '--jq', '.tagName'], OPTIONS);
  });

  it('reads no live release when there is none yet', async () => {
    run.mockImplementation(() => {
      throw Object.assign(new Error('Command failed'), { stderr: 'release not found\n' });
    });
    expect(await realDeps().latestLive()).toBeUndefined();
  });

  it('lets any other gh failure through', async () => {
    run.mockImplementation(() => {
      throw Object.assign(new Error('HTTP 401'), { stderr: 'HTTP 401: Bad credentials\n' });
    });
    await expect(realDeps().latestLive()).rejects.toThrow('HTTP 401');
  });

  it('prints a line', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    realDeps().log('hello');
    expect(print).toHaveBeenCalledWith('hello');
    print.mockRestore();
  });

  it('writes the notes file', () => {
    realDeps().write('notes.md', 'text');
    expect(writeFileSync).toHaveBeenCalledWith('notes.md', 'text');
  });
});
