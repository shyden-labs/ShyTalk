/**
 * A release's two change logs (shyden-labs/ShyTalk#597, from shyden-labs/repo-template#234; Shyden 2026-11-29, global
 * CLAUDE.md "One release process, every project"): a technical one, listing each squashed commit
 * since the previous release with its ticket, and one in plain English, giving each ticket's
 * Story line. `pre` counts from the previous release tag, for the tag's TEST pre-release; `live`
 * counts from the release that is live now, for the production release.
 *
 *   node scripts/changelog.ts <pre|live> <vX.Y.Z tag> <notes file>
 *
 * Run by `.github/workflows/deploy-test.yml`, which reads the tickets with the workflow's own
 * token. A tag that is not `vX.Y.Z` is refused before anything is written.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface Deps {
  git(args: string[]): string;
  /** Every ticket's body, open and closed, by number. */
  issueBodies(): Promise<Map<number, string>>;
  /** The release GitHub marks latest, the one live now, or none before the first. */
  latestLive(): Promise<string | undefined>;
  write(file: string, text: string): void;
  log(line: string): void;
}

const RELEASE_TAG = /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

export const isReleaseTag = (tag: string): boolean => RELEASE_TAG.test(tag);

/** The ticket a squashed commit refers to, by its `(Refs #N)`. */
export function ticketOf(subject: string): number | undefined {
  const found = /\(Refs #(\d+)\)/.exec(subject);
  return found ? Number(found[1]) : undefined;
}

/** The first line under a ticket's `## Story` heading. */
export function storyLine(body: string): string | undefined {
  const lines = body.split('\n');
  const start = lines.findIndex((line) => line.trim() === '## Story');
  if (start === -1) return undefined;
  const line = lines.slice(start + 1).find((each) => each.trim() !== '');
  return line === undefined || line.startsWith('#') ? undefined : line.trim();
}

const versionOf = (tag: string): number[] => tag.slice(1).split('.').map(Number);

function compareVersions(a: string, b: string): number {
  const y = versionOf(b);
  // Both are release tags, so each has three parts.
  return (
    versionOf(a)
      .map((part, i) => part - Number(y[i]))
      .find((difference) => difference !== 0) ?? 0
  );
}

/** The highest release below `tag` among `tags`, by version. */
export function previousTag(tags: string[], tag: string): string | undefined {
  return tags
    .filter((each) => isReleaseTag(each) && compareVersions(each, tag) < 0)
    .sort(compareVersions)
    .at(-1);
}

/** One line per commit, as `git log --format=%H%x09%s` lists them. */
export function technicalLog(log: string): string[] {
  return log
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [sha = '', subject = ''] = line.split('\t');
      return `- ${subject} (${sha.slice(0, 7)})`;
    });
}

export function plainLog(entries: { ticket: number; story: string | undefined }[]): string[] {
  return entries.map(({ ticket, story }) =>
    story === undefined ? `- #${ticket} (its ticket has no story line)` : `- ${story} (#${ticket})`,
  );
}

/** Both logs for `tag`, counted from `since`, or from the start when there is none. */
export async function buildNotes(tag: string, since: string | undefined, deps: Deps): Promise<string> {
  const log = deps.git(['log', '--format=%H%x09%s', since === undefined ? tag : `${since}..${tag}`]);
  const tickets = [...new Set(technicalLog(log).flatMap((line) => ticketOf(line) ?? []))];
  const bodies = tickets.length > 0 ? await deps.issueBodies() : new Map<number, string>();
  const plain = plainLog(tickets.map((ticket) => ({ ticket, story: storyLine(bodies.get(ticket) ?? '') })));
  const technical = technicalLog(log);
  const from = since ?? 'the start';
  return [
    `## What changed since ${from}`,
    '',
    ...(plain.length > 0 ? plain : ['- No ticket changed.']),
    '',
    `## Technical change log since ${from}`,
    '',
    ...(technical.length > 0 ? technical : ['- No commit.']),
    '',
  ].join('\n');
}

const USAGE = 'node scripts/changelog.ts <pre|live> <vX.Y.Z tag> <notes file>';

export async function main(args: string[], deps: Deps = realDeps()): Promise<number> {
  const [mode, tag, file] = args;
  if (args.length !== 3 || (mode !== 'pre' && mode !== 'live') || tag === undefined || file === undefined) {
    deps.log(`::error title=Usage::${USAGE}`);
    return 1;
  }
  if (!isReleaseTag(tag)) {
    deps.log(`::error title=Not a release tag::${tag} is not a release tag: a release is vMAJOR.MINOR.PATCH`);
    return 1;
  }
  const since =
    mode === 'pre' ? previousTag(deps.git(['tag', '--merged', tag, '--list', 'v*.*.*']).split('\n'), tag) : await deps.latestLive();
  deps.write(file, await buildNotes(tag, since, deps));
  deps.log(`Change logs for ${tag} since ${since ?? 'the start'} written to ${file}`);
  return 0;
}

const OPTIONS: ExecFileSyncOptionsWithStringEncoding = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

function latestLiveTag(): string | undefined {
  try {
    return execFileSync(commandPath('gh'), ['release', 'view', '--json', 'tagName', '--jq', '.tagName'], OPTIONS).trim();
  } catch (error) {
    // gh says this when the repository has no release marked latest yet.
    if (String((error as { stderr?: unknown }).stderr).includes('release not found')) return undefined;
    throw error;
  }
}

export function realDeps(): Deps {
  return {
    git: (args) => execFileSync(commandPath('git'), args, OPTIONS),
    issueBodies: () => {
      const listed = execFileSync(commandPath('gh'), ['issue', 'list', '--state', 'all', '--limit', '100000', '--json', 'number,body'], {
        ...OPTIONS,
        maxBuffer: 256 * 1024 * 1024,
      });
      const issues = JSON.parse(listed) as { number: number; body: string }[];
      return Promise.resolve(new Map(issues.map((issue) => [issue.number, issue.body])));
    },
    latestLive: () => Promise.resolve().then(latestLiveTag),
    write: (file, text) => {
      writeFileSync(file, text);
    },
    log: (line) => {
      console.log(line);
    },
  };
}

await runIfEntry(import.meta.url, main);
