/**
 * The production deploy's gate (issue shyden-labs/repo-template#235; Shyden 2026-11-29, global
 * CLAUDE.md "One release process, every project"): the PROD deploy of a tag waits for Shyden's
 * approval only once EVERY check on the tag's commit is green. Each check the tag's own
 * `release-checks.json` names must have passed there (a skipped check did not run), and no other
 * check or status there may be red or still running. A squash merge is a new commit, so the checks
 * a pull request ran stay on its head: the file's `pullRequest` names those, and each must have
 * passed on the pull request the commit was merged from (shyden-labs/ShyTalk#638). Only the newest run of each check counts, so a re-run that passed
 * replaces one that failed. The production deploy's own jobs are left out: they run while it
 * judges, and an earlier attempt of them may have failed.
 *
 *   GITHUB_REPOSITORY=<owner/repo> node scripts/prod-gate.ts <tag>
 *
 * Run by `.github/workflows/deploy-prod.yml`'s first job, before any environment is reached.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { isReleaseTag } from './changelog.ts';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface CheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
}

export interface CommitStatus {
  id: number;
  context: string;
  state: string;
}

export interface Deps {
  git(args: string[]): string;
  /** Whether `ref` holds the commit `sha`. */
  holds(ref: string, sha: string): boolean;
  /** Hands `value` to the workflow's later jobs as this step's output `name`. */
  output(name: string, value: string): void;
  checkRuns(repo: string, sha: string): CheckRun[];
  statuses(repo: string, sha: string): CommitStatus[];
  /** The head commit of the pull request `sha` was merged from, or undefined when there is none. */
  mergedHead(repo: string, sha: string): string | undefined;
  log(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * A check still running, or not posted yet, may yet turn green: the gate waits this long for it. Longer than CI's
 * longest path, a browser's web-e2e-browser job (15 minutes) then web-e2e (10), with time to queue
 * (shyden-labs/ShyTalk#662).
 */
const WAIT_MS = 30 * 60_000;
const POLL_MS = 30_000;
const STILL_COMING = /is (missing|queued|in_progress|requested|waiting|pending)$/;

/** deploy-prod.yml's own jobs. */
const OWN_JOBS = new Set(['gate', 'deploy-prod']);
/**
 * Dependabot's updater job (shyden-labs/ShyTalk#682, Shyden 2026-12-26: ignored in rehearsal and release). It
 * runs on the branch it updates and checks no commit: a failed update (run 51498241489) sat red on develop's
 * tip and failed every rehearsal, its own fix's included. The Audit step in the required build-and-test
 * still refuses a vulnerable release. A release that names it in release-checks.json still has it judged.
 */
const UPDATER_JOB = 'Dependabot';
/** Conclusions a check other than a required one may end with. */
const NOT_RED = new Set(['success', 'skipped', 'neutral']);

/** The newest of each name, as `nameOf` reads it, in the order they first appear. */
function newestOf<T extends { id: number }>(items: T[], nameOf: (item: T) => string): Map<string, T> {
  const newest = new Map<string, T>();
  for (const item of items) {
    const seen = newest.get(nameOf(item));
    if (seen === undefined || item.id > seen.id) newest.set(nameOf(item), item);
  }
  return newest;
}

const stateOfRun = (run: CheckRun): string => (run.status === 'completed' ? String(run.conclusion) : run.status);

/** Each reason the tag may not go live, or none. */
export function judge(required: string[], runs: CheckRun[], statuses: CommitStatus[]): string[] {
  const checks = newestOf(
    runs.filter((run) => !OWN_JOBS.has(run.name) && (run.name !== UPDATER_JOB || required.includes(run.name))),
    (run) => run.name,
  );
  const posted = newestOf(statuses, (status) => status.context);
  const states = new Map<string, string>([
    ...[...posted].map(([name, status]): [string, string] => [name, status.state]),
    ...[...checks].map(([name, run]): [string, string] => [name, stateOfRun(run)]),
  ]);
  const problems = required.flatMap((name) => {
    const state = states.get(name);
    if (state === undefined) return [`${name} is missing`];
    return state === 'success' ? [] : [`${name} is ${state}`];
  });
  const others = [
    ...[...checks].map(([name, run]) => ({ name, state: stateOfRun(run) })),
    ...[...posted].map(([name, status]) => ({ name, state: status.state })),
  ].filter(({ name }) => !required.includes(name));
  return [...problems, ...others.filter(({ state }) => !NOT_RED.has(state)).map(({ name, state }) => `${name} is ${state}`)];
}

const UNREADABLE =
  'release-checks.json must hold {"required": [...]}, and may hold "pullRequest": [...], naming each check a release needs, none empty';

export interface Required {
  /** Passed on the release's own commit. */
  required: string[];
  /** Passed on the pull request that commit was merged from. */
  pullRequest: string[];
}

const isNames = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((name) => typeof name === 'string' && name !== '');

/** The checks a release needs, or why the file is refused. */
export function parseRequired(text: string): Required | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return UNREADABLE;
  }
  const { required, pullRequest = [] } = (parsed ?? {}) as { required?: unknown; pullRequest?: unknown };
  return isNames(required) && required.length > 0 && isNames(pullRequest) ? { required, pullRequest } : UNREADABLE;
}

const USAGE = 'GITHUB_REPOSITORY=<owner/repo> node scripts/prod-gate.ts <tag>';

export async function main(
  args: string[],
  env: Record<string, string | undefined> = process.env,
  deps: Deps = realDeps(),
): Promise<number> {
  const [tag] = args;
  const repo = env.GITHUB_REPOSITORY;
  if (args.length !== 1 || tag === undefined || repo === undefined) {
    deps.log(`::error title=Usage::${USAGE}`);
    return 1;
  }
  // Read as refs/tags/<tag> alone, so a branch, an option or a revision expression is never deployed.
  if (!isReleaseTag(tag)) {
    deps.log(`::error title=Not a release tag::${tag} is not a release tag: a release is vMAJOR.MINOR.PATCH`);
    return 1;
  }
  // The workflow on any other branch could be edited to skip this gate, so a real deploy runs
  // only main's copy; a rehearsal deploys nothing and may run from anywhere.
  if (env.REHEARSAL !== 'true' && env.GITHUB_REF !== 'refs/heads/main') {
    deps.log(
      `::error title=Not main's deploy::a real production deploy runs only from main's copy of deploy-prod.yml, and this run is on ${String(env.GITHUB_REF)}`,
    );
    return 1;
  }
  // The tag's own list, so an older release rolled back to is judged by the checks of its day.
  const needs = parseRequired(deps.git(['show', `refs/tags/${tag}:release-checks.json`]));
  if (typeof needs === 'string') {
    deps.log(`::error title=Required checks unreadable::${needs}`);
    return 1;
  }
  const { required, pullRequest } = needs;
  const sha = deps.git(['rev-parse', `refs/tags/${tag}^{commit}`]).trim();
  // A release tags a commit on main, the one branch; any other never reaches production (shyden-labs/repo-template#279).
  if (!deps.holds('origin/main', sha)) {
    deps.log(
      `::error title=Not from main::${tag} is on ${sha.slice(0, 7)}, which origin/main does not hold: a release tags a commit on main`,
    );
    return 1;
  }
  const head = pullRequest.length > 0 ? deps.mergedHead(repo, sha) : undefined;
  if (pullRequest.length > 0 && head === undefined) {
    deps.log(
      `::error title=No pull request::${sha.slice(0, 7)} came from no merged pull request, so ${pullRequest.join(', ')} never ran for it`,
    );
    return 1;
  }
  const deadline = deps.now() + WAIT_MS;
  const readHead = (commit: string) =>
    judge(
      pullRequest,
      deps.checkRuns(repo, commit).filter(({ name }) => pullRequest.includes(name)),
      deps.statuses(repo, commit).filter(({ context }) => pullRequest.includes(context)),
    );
  const read = () => [
    ...judge(required, deps.checkRuns(repo, sha), deps.statuses(repo, sha)),
    ...(head === undefined ? [] : readHead(head)),
  ];
  // Wait while every problem is a check that may still turn green; a red one fails at once.
  const settle = async (problems: string[]): Promise<string[]> => {
    if (!(problems.length > 0 && problems.every((problem) => STILL_COMING.test(problem)) && deps.now() < deadline)) return problems;
    deps.log(`Waiting for: ${problems.join(', ')} (${Math.ceil((deadline - deps.now()) / 60_000)} minutes left)`);
    await deps.sleep(POLL_MS);
    return settle(read());
  };
  const problems = await settle(read());
  const timedOut = problems.length > 0 && problems.every((problem) => STILL_COMING.test(problem));
  const waited = timedOut ? `, still, after waiting ${String(WAIT_MS / 60_000)} minutes` : '';
  for (const problem of problems) {
    deps.log(`::error title=Not every check on the tag is green::${problem}${waited}`);
  }
  if (problems.length > 0) return 1;
  // The deploy checks out exactly this commit, and refuses if the tag has moved since.
  deps.output('sha', sha);
  deps.log(`Every check on ${tag} (${sha.slice(0, 7)}) is green: ${[...required, ...pullRequest].join(', ')}`);
  return 0;
}

const OPTIONS: ExecFileSyncOptionsWithStringEncoding = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 };

/** One JSON object a line, as `gh api --paginate --jq` prints them. */
const jsonLines = <T>(text: string): T[] =>
  text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as T);

export function realDeps(): Deps {
  const gh = (args: string[]) => execFileSync(commandPath('gh'), args, OPTIONS);
  return {
    git: (args) => execFileSync(commandPath('git'), args, OPTIONS),
    holds: (ref, sha) => {
      try {
        execFileSync(commandPath('git'), ['merge-base', '--is-ancestor', sha, ref], OPTIONS);
        return true;
      } catch (error) {
        // git exits 1 for "not an ancestor", and otherwise for a real failure.
        if ((error as { status?: unknown }).status === 1) return false;
        throw error;
      }
    },
    output: (name, value) => {
      const file = process.env.GITHUB_OUTPUT;
      if (file === undefined || file === '')
        throw new Error('GITHUB_OUTPUT is not set, so the judged commit cannot be handed to the deploy');
      appendFileSync(file, `${name}=${value}\n`);
    },
    checkRuns: (repo, sha) =>
      jsonLines<CheckRun>(
        gh([
          'api',
          '--paginate',
          `repos/${repo}/commits/${sha}/check-runs?per_page=100`,
          '--jq',
          '.check_runs[] | {id, name, status, conclusion}',
        ]),
      ),
    statuses: (repo, sha) =>
      jsonLines<CommitStatus>(
        gh(['api', '--paginate', `repos/${repo}/commits/${sha}/statuses?per_page=100`, '--jq', '.[] | {id, context, state}']),
      ),
    mergedHead: (repo, sha) =>
      jsonLines<{ head: string }>(
        gh([
          'api',
          '--paginate',
          `repos/${repo}/commits/${sha}/pulls?per_page=100`,
          '--jq',
          `.[] | select(.merge_commit_sha == "${sha}" and .merged_at != null) | {head: .head.sha}`,
        ]),
      )[0]?.head,
    log: (line) => {
      console.log(line);
    },
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise((resolve) => {
        setTimeout(resolve, ms);
      }),
  };
}

await runIfEntry(import.meta.url, main);
