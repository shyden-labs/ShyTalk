/**
 * After the production deploy (issue shyden-labs/repo-template#235; Shyden 2026-11-29, global
 * CLAUDE.md "One release process, every project"): the tag's release is marked latest with the
 * change logs since the last live release (scripts/changelog.ts live). Every merge lands on `main`
 * (shyden-labs/ShyTalk#638), so `main` is usually ahead of the release going live and is never
 * moved here; a tag `main` does not hold is refused, changing nothing.
 *
 * A rollback deploys an older good tag (Shyden's ruling on shyden-labs/repo-template#235): the older
 * release is marked latest, as it is what runs, and an issue says a rollback is in effect until a
 * fixed tag ships. With REHEARSAL=true it reads everything and prints each command it would run,
 * running none.
 *
 *   node scripts/promote.ts <tag> <live notes file>
 *
 * Run by `.github/workflows/deploy-prod.yml` as its last step, with the project's App token.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { compareVersions, isReleaseTag, latestLiveTag } from './changelog.ts';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface Deps {
  git(args: string[]): string;
  /** Whether `older` is an ancestor of (or is) `newer`. */
  isAncestor(older: string, newer: string): boolean;
  /** The release GitHub marks latest, the one live until this deploy, or none before the first. */
  latestLive(): string | undefined;
  run(tool: 'gh', args: string[]): void;
  log(line: string): void;
}

const USAGE = 'node scripts/promote.ts <tag> <live notes file>';

export function main(args: string[], env: Record<string, string | undefined> = process.env, deps: Deps = realDeps()): number {
  const [tag, notes] = args;
  if (args.length !== 2 || tag === undefined || notes === undefined) {
    deps.log(`::error title=Usage::${USAGE}`);
    return 1;
  }
  // Read as refs/tags/<tag> alone, so a branch, an option or a revision expression is never deployed.
  if (!isReleaseTag(tag)) {
    deps.log(`::error title=Not a release tag::${tag} is not a release tag: a release is vMAJOR.MINOR.PATCH`);
    return 1;
  }
  const sha = deps.git(['rev-parse', `refs/tags/${tag}^{commit}`]).trim();
  const short = sha.slice(0, 7);
  if (!deps.isAncestor(sha, 'origin/main')) {
    deps.log(`::error title=Not from main::${tag} is on ${short}, which main does not hold`);
    return 1;
  }
  const act = (toolArgs: string[]) => {
    if (env.REHEARSAL === 'true') deps.log(`Rehearsal, so not run: gh ${toolArgs.join(' ')}`);
    else deps.run('gh', toolArgs);
  };
  const live = deps.latestLive();
  if (live !== undefined && compareVersions(tag, live) < 0) {
    deps.log(`${tag} is older than ${live}, the release that was live: a rollback`);
    act(['release', 'edit', tag, '--latest']);
    act([
      'issue',
      'create',
      '--title',
      `Rollback in effect: production runs ${tag}`,
      '--body',
      `Production was rolled back from ${live} to ${tag} (${short}). Close this issue when a fixed tag is live.`,
    ]);
  } else {
    act(['release', 'edit', tag, '--prerelease=false', '--latest', '--notes-file', notes]);
  }
  deps.log(`${tag} is marked the latest release`);
  return 0;
}

const OPTIONS: ExecFileSyncOptionsWithStringEncoding = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] };

export function realDeps(): Deps {
  return {
    git: (args) => execFileSync(commandPath('git'), args, OPTIONS),
    isAncestor: (older, newer) => {
      try {
        execFileSync(commandPath('git'), ['merge-base', '--is-ancestor', older, newer], OPTIONS);
        return true;
      } catch (error) {
        // git exits 1 for "not an ancestor", and otherwise for a real failure.
        if ((error as { status?: unknown }).status === 1) return false;
        throw error;
      }
    },
    latestLive: latestLiveTag,
    run: (tool, args) => {
      execFileSync(commandPath(tool), args, { stdio: 'inherit' });
    },
    log: (line) => {
      console.log(line);
    },
  };
}

await runIfEntry(import.meta.url, main);
