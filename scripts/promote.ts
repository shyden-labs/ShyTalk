/**
 * After the production deploy (issue shyden-labs/repo-template#235; Shyden 2026-11-29, global
 * CLAUDE.md "One release process, every project"): `main` holds only what is live, so it moves to
 * the deployed tag by fast-forward, with a plain push (never force), and the tag's release is
 * marked latest with the change logs since the last live release (scripts/changelog.ts live).
 *
 * A rollback deploys an older good tag (Shyden's ruling on shyden-labs/repo-template#235):
 * `main` never moves back. The older release is marked latest, as it is what runs, and an issue
 * says a rollback is in effect until a fixed tag ships. A tag that has diverged from `main` is
 * refused, changing nothing. With REHEARSAL=true it reads everything and prints each command it
 * would run, running none.
 *
 *   node scripts/promote.ts <tag> <live notes file>
 *
 * Run by `.github/workflows/deploy-prod.yml` as its last step, with the project's App token, as
 * main takes a fast-forward from the App alone.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { isReleaseTag } from './changelog.ts';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface Deps {
  git(args: string[]): string;
  /** Whether `older` is an ancestor of (or is) `newer`. */
  isAncestor(older: string, newer: string): boolean;
  run(tool: 'git' | 'gh', args: string[]): void;
  log(line: string): void;
}

export interface Facts {
  tag: string;
  main: string;
  mainBehindTag: boolean;
  tagBehindMain: boolean;
}

export type Decision = 'current' | 'fast-forward' | 'rollback' | 'diverged';

export function decide(facts: Facts): Decision {
  if (facts.tag === facts.main) return 'current';
  if (facts.mainBehindTag) return 'fast-forward';
  return facts.tagBehindMain ? 'rollback' : 'diverged';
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
  const mainSha = deps.git(['rev-parse', 'origin/main']).trim();
  const decision = decide({
    tag: sha,
    main: mainSha,
    mainBehindTag: deps.isAncestor(mainSha, sha),
    tagBehindMain: deps.isAncestor(sha, mainSha),
  });
  const [short, mainShort] = [sha.slice(0, 7), mainSha.slice(0, 7)];
  if (decision === 'diverged') {
    deps.log(
      `::error title=main cannot fast-forward::${tag} (${short}) and main (${mainShort}) have diverged: main only ever fast-forwards to a released tag`,
    );
    return 1;
  }
  const act = (tool: 'git' | 'gh', toolArgs: string[]) => {
    if (env.REHEARSAL === 'true') deps.log(`Rehearsal, so not run: ${tool} ${toolArgs.join(' ')}`);
    else deps.run(tool, toolArgs);
  };
  if (decision === 'rollback') {
    deps.log(`${tag} is older than main (${mainShort}): a rollback, so main stays where it is`);
    act('gh', ['release', 'edit', tag, '--latest']);
    act('gh', [
      'issue',
      'create',
      '--title',
      `Rollback in effect: production runs ${tag}`,
      '--body',
      `Production was rolled back to ${tag} (${short}). main stays at ${mainShort} and never moves back. Close this issue when a fixed tag is live.`,
    ]);
  } else {
    if (decision === 'current') deps.log(`main already holds ${tag} (${short})`);
    else {
      deps.log(`main moves from ${mainShort} to ${tag} (${short})`);
      act('git', ['push', 'origin', `${sha}:refs/heads/main`]);
    }
    act('gh', ['release', 'edit', tag, '--prerelease=false', '--latest', '--notes-file', notes]);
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
    run: (tool, args) => {
      execFileSync(commandPath(tool), args, { stdio: 'inherit' });
    },
    log: (line) => {
      console.log(line);
    },
  };
}

await runIfEntry(import.meta.url, main);
