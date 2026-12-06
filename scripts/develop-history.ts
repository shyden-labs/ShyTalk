/**
 * develop takes squashed tickets, and one kind of merge commit alone: one whose merged side brings
 * in commits from main that develop lacked, so main's history stays inside develop and a release
 * can keep fast-forwarding main (issue shyden-labs/repo-template#236; Shyden 2026-12-06: every
 * branch takes main in, and whatever reaches develop from main lands as a merge commit, the
 * git-flow standard). Each commit a push brings to develop is judged.
 *
 *   node scripts/develop-history.ts <before sha> <after sha>
 *
 * Run by `.github/workflows/ci.yml` on every push to develop. A branch's first push has no
 * earlier commit (GitHub sends forty zeros), so only the pushed commit is judged.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface Deps {
  git(args: string[]): string;
  /** Whether `second` holds commits of origin/main that `first` lacks. */
  bringsFromMain(first: string, second: string): boolean;
  log(line: string): void;
}

const RULE = 'develop takes a merge commit only when it brings in main';

/** Each wrong merge among `commits`, each given as its SHA then its parents. */
export function judge(commits: string[][], bringsFromMain: (first: string, second: string) => boolean): string[] {
  return commits.flatMap((commit) => {
    const short = String(commit[0]).slice(0, 7);
    const parents = commit.slice(1);
    if (parents.length < 2) return [];
    if (parents.length > 2) return [`${short} has ${parents.length} parents: ${RULE}`];
    // Exactly two parents: the first is develop, the second what was merged in.
    const [first, merged] = parents.map(String) as [string, string];
    return bringsFromMain(first, merged) ? [] : [`${short} merges ${merged.slice(0, 7)}, which brings nothing from main: ${RULE}`];
  });
}

const NO_COMMIT = /^0{40}$/;
const USAGE = 'node scripts/develop-history.ts <before sha> <after sha>';

export function main(args: string[], deps: Deps = realDeps()): number {
  const [before, after] = args;
  if (args.length !== 2 || before === undefined || after === undefined) {
    deps.log(`::error title=Usage::${USAGE}`);
    return 1;
  }
  const range = NO_COMMIT.test(before) ? ['-1', after] : [`${before}..${after}`];
  const commits = deps
    .git(['rev-list', '--parents', ...range])
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => line.split(' '));
  const problems = judge(commits, (first, second) => deps.bringsFromMain(first, second));
  for (const problem of problems) deps.log(`::error title=develop took a merge that does not bring in main::${problem}`);
  if (problems.length > 0) return 1;
  deps.log(`Commits judged on develop: ${commits.length}. Every merge commit brings in main.`);
  return 0;
}

const OPTIONS: ExecFileSyncOptionsWithStringEncoding = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

export function realDeps(): Deps {
  return {
    git: (args) => execFileSync(commandPath('git'), args, OPTIONS),
    bringsFromMain: (first, second) => {
      // The main commits `second` holds are those up to its merge base with origin/main.
      let base: string;
      try {
        base = execFileSync(commandPath('git'), ['merge-base', second, 'origin/main'], OPTIONS).trim();
      } catch (error) {
        // git exits 1 when the two share no history, and otherwise for a real failure.
        if ((error as { status?: unknown }).status === 1) return false;
        throw error;
      }
      return Number(execFileSync(commandPath('git'), ['rev-list', '--count', base, `^${first}`], OPTIONS).trim()) > 0;
    },
    log: (line) => {
      console.log(line);
    },
  };
}

await runIfEntry(import.meta.url, main);
