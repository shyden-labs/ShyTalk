/**
 * The production deploy's gate (issue shyden-labs/repo-template#235; Shyden 2026-11-29, global
 * CLAUDE.md "One release process, every project"): the PROD deploy of a tag waits for Shyden's
 * approval only once EVERY check on the tag's commit is green. Each check `release-checks.json`
 * names must have passed there (a skipped check did not run), and no other check or status there
 * may be red or still running. Only the newest run of each check counts, so a re-run that passed
 * replaces one that failed. The production deploy's own jobs are left out: they run while it
 * judges, and an earlier attempt of them may have failed.
 *
 *   GITHUB_REPOSITORY=<owner/repo> node scripts/prod-gate.ts <tag>
 *
 * Run by `.github/workflows/deploy-prod.yml`'s first job, before any environment is reached.
 */
import { execFileSync, type ExecFileSyncOptionsWithStringEncoding } from 'node:child_process';
import { readFileSync } from 'node:fs';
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
  checkRuns(repo: string, sha: string): CheckRun[];
  statuses(repo: string, sha: string): CommitStatus[];
  readFile(file: string): string;
  log(line: string): void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** A check still running, or not posted yet, may yet turn green: the gate waits this long for it. */
const WAIT_MS = 10 * 60_000;
const POLL_MS = 30_000;
const STILL_COMING = /is (missing|queued|in_progress|requested|waiting|pending)$/;

/** deploy-prod.yml's own jobs. */
const OWN_JOBS = new Set(['gate', 'deploy-prod']);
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
    runs.filter((run) => !OWN_JOBS.has(run.name)),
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

const UNREADABLE = 'release-checks.json must hold {"required": [...]}, naming each check a release needs, none empty';

/** The checks a release needs, or why the file is refused. */
export function parseRequired(text: string): string[] | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return UNREADABLE;
  }
  const required = (parsed as { required?: unknown } | null)?.required;
  const valid = Array.isArray(required) && required.length > 0 && required.every((name) => typeof name === 'string' && name !== '');
  return valid ? (required as string[]) : UNREADABLE;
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
  const required = parseRequired(deps.readFile('release-checks.json'));
  if (typeof required === 'string') {
    deps.log(`::error title=Required checks unreadable::${required}`);
    return 1;
  }
  const sha = deps.git(['rev-parse', `refs/tags/${tag}^{commit}`]).trim();
  const deadline = deps.now() + WAIT_MS;
  const read = () => judge(required, deps.checkRuns(repo, sha), deps.statuses(repo, sha));
  // Wait while every problem is a check that may still turn green; a red one fails at once.
  const settle = async (problems: string[]): Promise<string[]> => {
    if (!(problems.length > 0 && problems.every((problem) => STILL_COMING.test(problem)) && deps.now() < deadline)) return problems;
    deps.log(`Waiting for: ${problems.join(', ')} (${Math.ceil((deadline - deps.now()) / 60_000)} minutes left)`);
    await deps.sleep(POLL_MS);
    return settle(read());
  };
  const problems = await settle(read());
  const timedOut = problems.length > 0 && problems.every((problem) => STILL_COMING.test(problem));
  for (const problem of problems) {
    deps.log(`::error title=Not every check on the tag is green::${problem}${timedOut ? ', still, after waiting 10 minutes' : ''}`);
  }
  if (problems.length > 0) return 1;
  deps.log(`Every check on ${tag} (${sha.slice(0, 7)}) is green: ${required.join(', ')}`);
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
    readFile: (file) => readFileSync(file, 'utf8'),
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
