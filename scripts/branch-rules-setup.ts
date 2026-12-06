/**
 * Gives a repository one ruleset per long-lived branch, `develop` and `main`,
 * each naming its branch, requiring pull requests, the named checks, signed
 * commits, and no deletion or force push (issue shyden-labs/repo-template#8). `develop` requires the
 * checks run on an up-to-date branch ("strict"); `main` does not, so a Dependabot security pull
 * request into main needs no merge of main first. Nothing may pass `develop`'s rules; only the
 * project's App may pass `main`'s, to fast-forward main to a release tag after the PROD deploy
 * (issue shyden-labs/repo-template#232; Shyden 2026-11-29, "One release process"). Run once per
 * repository, by the operator (rulesets need admin rights):
 *
 *   node scripts/branch-rules-setup.ts <owner/repo> --app-id <the App id> <required check>...
 *
 * It refuses a ruleset that targets ~DEFAULT_BRANCH: that target moves when the
 * default branch changes, which is how ShyTalk's `main` lost its rules on
 * 2026-10-13. It creates what is missing, updates what differs, and reads both
 * branches' rules back, failing unless develop is strict and main is not and
 * requires release-cut and lets main be created before its checks have run
 * (issue shyden-labs/repo-template#171), and unless develop takes pull requests by squash alone
 * and main by merge commit alone (issue shyden-labs/repo-template#115). It sets the repository to
 * delete merged head branches and refuse rebase merges, reads that back, then opens the `dev` environment, which holds the
 * dev credential, to every branch, and reads that back too (issue shyden-labs/repo-template#185,
 * replacing shyden-labs/repo-template#117's develop-only policy).
 */
import { execFileSync } from 'node:child_process';
import { runIfEntry } from './cli.ts';
import { commandPath } from './command-path.ts';

export interface Rule {
  type: string;
  parameters?: unknown;
}

export interface RulesetBody {
  name: string;
  /** Who may bypass the ruleset; GitHub shows it only to an admin and answers `null` to anyone else. */
  bypass_actors?: BypassActor[] | null | undefined;
  target: string;
  enforcement: string;
  conditions: { ref_name: { include: string[]; exclude: string[] } };
  rules: Rule[];
}

/** An actor let past a ruleset's rules. */
export interface BypassActor {
  actor_id: number;
  actor_type: string;
  bypass_mode: string;
}

export interface ExistingRuleset extends RulesetBody {
  id: number;
}

export type Branch = 'develop' | 'main';
const BRANCHES: Branch[] = ['develop', 'main'];
/** Each ruleset: develop's, main's protection, and main's merge rules (shyden-labs/repo-template#232). */
export type RulesetName = Branch | 'main-merges';
const RULESETS: RulesetName[] = ['develop', 'main', 'main-merges'];

/**
 * How each branch takes pull requests (shyden-labs/repo-template#115): `develop` by squash, so a
 * red commit fixed later on a ticket's branch never lands alone, and by merge commit for the one
 * pull request that brings main in, so main's history stays inside develop (shyden-labs/repo-template#236,
 * Shyden 2026-12-06, the git-flow standard; scripts/develop-history.ts refuses any other merge
 * commit); `main` by merge commit alone, so a release cut keeps develop's history whole.
 */
export const MERGE_METHOD: Record<Branch, readonly string[]> = { develop: ['merge', 'squash'], main: ['merge'] };

/** The commit status `.github/workflows/check-release-cut.yml` posts on each pull request into main's head. */
/** The check the old release cut required; a rule naming it would wait forever (shyden-labs/repo-template#232). */
const RELEASE_CUT = 'release-cut';

/** The project's App, let past main's rules alone, to fast-forward main to a release. */
/**
 * GitHub Actions' app id (shyden-labs/ShyTalk#70): every required check is posted by a workflow, so no other app may
 * satisfy one by posting a status of the same name.
 */
export const GITHUB_ACTIONS_APP_ID = 15368;

const appBypass = (appId: number): BypassActor[] => [{ actor_id: appId, actor_type: 'Integration', bypass_mode: 'always' }];

/** The ruleset a branch must carry. */
export function desiredRuleset(name: RulesetName, checks: string[], appId: number): RulesetBody {
  if (checks.length === 0) {
    throw new Error('name at least one required check: a strict rule with no checks tests nothing');
  }
  const branch: Branch = name === 'develop' ? 'develop' : 'main';
  const protection: Rule[] = [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'required_signatures' }];
  const merges: Rule[] = [
    {
      type: 'pull_request',
      parameters: {
        required_approving_review_count: 0,
        dismiss_stale_reviews_on_push: false,
        require_code_owner_review: false,
        require_last_push_approval: false,
        required_review_thread_resolution: false,
        allowed_merge_methods: [...MERGE_METHOD[branch]],
      },
    },
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: branch === 'develop',
        required_status_checks: checks.map((context) => ({ context, integration_id: GITHUB_ACTIONS_APP_ID })),
        // A new main's first commit is never a pull request, so it has no checks, and
        // GitHub answers 422 when main is created unless they wait until after
        // (shyden-labs/repo-template#171). develop stays enforced from its creation.
        do_not_enforce_on_create: branch === 'main',
      },
    },
  ];
  // A bypass skips every rule of its ruleset, so main's protection is a ruleset no one may pass,
  // and only main's merge rules let the App past, to fast-forward a release (shyden-labs/repo-template#232).
  const rules = { develop: [...protection.slice(0, 2), ...merges, protection[2]], main: protection, 'main-merges': merges }[name];
  return {
    name,
    target: 'branch',
    enforcement: 'active',
    conditions: { ref_name: { include: [`refs/heads/${branch}`], exclude: [] } },
    rules: rules as Rule[],
    bypass_actors: name === 'main-merges' ? appBypass(appId) : [],
  };
}

/** Objects with their keys sorted, so two rulesets compare by content alone. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

function shape(body: RulesetBody): string {
  const { name, target, enforcement, conditions, rules, bypass_actors } = body;
  return canonical({ name, target, enforcement, conditions, rules, bypass_actors });
}

/** One branch's ruleset: created, or updated or kept by its id. */
export type RulesetStep = { action: 'create'; body: RulesetBody } | { action: 'update' | 'keep'; id: number; body: RulesetBody };

/** What each branch's ruleset needs: created, updated by id, or kept. */
export function planRulesets(existing: ExistingRuleset[], checks: string[], appId: number): RulesetStep[] {
  for (const r of existing) {
    if (r.conditions.ref_name.include.includes('~DEFAULT_BRANCH')) {
      throw new Error(
        `ruleset ${r.id} "${r.name}" targets ~DEFAULT_BRANCH, which moves when the default branch changes: retarget it to refs/heads/<branch> or delete it first`,
      );
    }
  }
  return RULESETS.map((name) => {
    const body = desiredRuleset(name, checks, appId);
    const found = existing.find((r) => r.name === name);
    if (found === undefined) return { action: 'create' as const, body };
    // A hidden bypass list cannot be compared, and the App's bypass is part of main's rules.
    if (!Array.isArray(found.bypass_actors)) {
      throw new TypeError(
        `ruleset ${found.id} "${found.name}" hides its bypass list: run this with admin rights, so the App's bypass can be read and set`,
      );
    }
    if (shape(found) === shape(body)) return { action: 'keep' as const, id: found.id, body };
    return { action: 'update' as const, id: found.id, body };
  });
}

interface ChecksParameters {
  strict_required_status_checks_policy?: boolean;
  required_status_checks?: { context: string }[];
  do_not_enforce_on_create?: boolean;
}

/** Every way a branch's rules (as `rules/branches/<branch>` reports them) fall short; empty when none. */
export function auditBranchRules(branch: Branch, rules: Rule[]): string[] {
  const problems: string[] = [];
  // The repository deletes merged head branches (shyden-labs/repo-template#28), so a deletable
  // develop would go the first time a develop -> main pull request merges.
  if (!rules.some((r) => r.type === 'deletion')) {
    problems.push(`${branch}: no rule forbids deleting it`);
  }
  const pullRequests = rules.filter((r) => r.type === 'pull_request');
  if (pullRequests.length === 0) {
    problems.push(`${branch}: no rule requires a pull request`);
  }
  problems.push(...mergeMethodProblems(branch, pullRequests));
  const checks = rules.filter((r) => r.type === 'required_status_checks').map((r) => (r.parameters ?? {}) as ChecksParameters);
  if (checks.length === 0) {
    problems.push(`${branch}: no rule requires status checks`);
  } else {
    problems.push(...(branch === 'develop' ? developCheckProblems(checks) : mainCheckProblems(checks)));
  }
  return problems;
}

/** Each pull-request rule that lets the branch merge by anything but its one method. */
/** The methods in a fixed order, joined, so two lists compare by content alone. */
const sorted = (methods: readonly string[]): string => [...methods].sort((a, b) => a.localeCompare(b)).join(', ');

function mergeMethodProblems(branch: Branch, pullRequests: Rule[]): string[] {
  const problems: string[] = [];
  for (const r of pullRequests) {
    const methods = (r.parameters as { allowed_merge_methods?: string[] } | undefined)?.allowed_merge_methods;
    const expected = MERGE_METHOD[branch];
    // GitHub may list the methods in any order, so they are compared sorted.
    if (methods === undefined || sorted(methods) !== sorted(expected)) {
      const named = methods === undefined ? 'an unstated method' : methods.join(', ');
      problems.push(`${branch}: pull requests may merge by ${named}, not exactly ${expected.join(', ')}`);
    }
  }
  return problems;
}

const requiresReleaseCut = (checks: ChecksParameters[]): boolean =>
  checks.some((c) => c.required_status_checks?.some((s) => s.context === RELEASE_CUT) === true);

/** develop's required-checks rules: strict, enforced when created, and never asking for the old release cut. */
function developCheckProblems(checks: ChecksParameters[]): string[] {
  const problems: string[] = [];
  if (checks.some((c) => c.strict_required_status_checks_policy !== true)) {
    problems.push('develop: a required-checks rule is not strict');
  }
  if (requiresReleaseCut(checks)) problems.push(releaseCutProblem('develop'));
  if (checks.some((c) => c.do_not_enforce_on_create === true)) {
    problems.push('develop: a required-checks rule is not enforced when develop is created');
  }
  return problems;
}

const releaseCutProblem = (branch: Branch) =>
  `${branch}: a rule requires ${RELEASE_CUT}, which no longer runs (shyden-labs/repo-template#232)`;

/** main's required-checks rules: not strict, not asking for the old release cut, and not enforced when created. */
function mainCheckProblems(checks: ChecksParameters[]): string[] {
  const problems: string[] = [];
  if (checks.some((c) => c.strict_required_status_checks_policy !== false)) {
    problems.push('main: a required-checks rule is strict, so each security pull request would first need main merged into it');
  }
  if (requiresReleaseCut(checks)) problems.push(releaseCutProblem('main'));
  if (checks.some((c) => c.do_not_enforce_on_create !== true)) {
    problems.push('main: a required-checks rule is enforced when main is created, so a new main can never be made');
  }
  return problems;
}

/** Whether a saved ruleset lets the App past its rules, always. */
function letsAppPast(saved: RulesetBody, appId: number): boolean {
  return (
    Array.isArray(saved.bypass_actors) &&
    saved.bypass_actors.some((a) => a.actor_id === appId && a.actor_type === 'Integration' && a.bypass_mode === 'always')
  );
}

/** The repository settings a template copy does not carry, so the script sets them (shyden-labs/repo-template#28, shyden-labs/repo-template#115). */
const REPO_SETTINGS = {
  delete_branch_on_merge: { value: true, problem: 'merged head branches are not deleted' },
  allow_rebase_merge: { value: false, problem: 'rebase merging is allowed' },
  allow_squash_merge: { value: true, problem: 'squash merging is off, so develop could take no pull request' },
  allow_merge_commit: { value: true, problem: 'merge commits are off, so main could take no release cut' },
} as const;

export type RepoSettings = Partial<Record<keyof typeof REPO_SETTINGS, boolean>>;

/** Every way the repository's own settings (as `repos/<owner>/<repo>` reports them) fall short; empty when none. */
export function auditRepoSettings(repo: RepoSettings): string[] {
  return Object.entries(REPO_SETTINGS)
    .filter(([key, want]) => repo[key as keyof RepoSettings] !== want.value)
    .map(([key, want]) => `${want.problem} (${key} is ${String(repo[key as keyof RepoSettings])})`);
}

/**
 * The environment that holds the dev credential. Every branch may deploy to it
 * (shyden-labs/repo-template#185; global rule, Shyden 2026-11-13: "we should be able to deploy
 * anything to dev at any time"). Fork pull requests get no secrets, and no
 * workflow naming an environment runs on pull_request_target.
 */
export const DEV_ENVIRONMENT = 'dev';

interface DevEnvironment {
  deployment_branch_policy?: { protected_branches?: boolean; custom_branch_policies?: boolean } | null;
}

/** Every way `dev` (as `environments/dev` reports it) stops a branch deploying; empty when none. */
export function auditDevEnvironment(env: DevEnvironment | undefined): string[] {
  if (env === undefined) return [`${DEV_ENVIRONMENT}: missing; deploy-dev.yml deploys there`];
  const policy = env.deployment_branch_policy;
  if (policy === null || policy === undefined) return [];
  const limited = policy.protected_branches === true ? 'protected branches' : 'named branches';
  return [`${DEV_ENVIRONMENT}: only ${limited} may deploy, not every branch`];
}

/** gh's JSON answer. */
function gh(args: string[], input?: string): unknown {
  return JSON.parse(execFileSync(commandPath('gh'), args, { encoding: 'utf8', input }));
}

type ListedEnvironment = DevEnvironment & { name: string; protection_rules?: { type: string }[] };

/** Creates `dev` or opens it to every branch, then reads it back (shyden-labs/repo-template#185). Prints `dev: set` or `dev: keep`. */
function setDevEnvironment(repo: string): void {
  const env = `repos/${repo}/environments/${DEV_ENVIRONMENT}`;
  const listed = (gh(['api', `repos/${repo}/environments`]) as { environments: ListedEnvironment[] }).environments;
  const before = listed.find((e) => e.name === DEV_ENVIRONMENT);
  const write = before === undefined || auditDevEnvironment(before).length > 0;
  if (write) {
    // Unmeasured whether a PUT naming only the branch policy keeps reviewers
    // and wait timers, so it is never sent over them.
    const kept = (before?.protection_rules ?? []).map((r) => r.type).filter((type) => type !== 'branch_policy');
    if (kept.length > 0) {
      throw new Error(
        `${DEV_ENVIRONMENT} has protection rules (${kept.join(', ')}) that changing its branch policy could drop: set its deployment branches to All branches by hand, then run this again`,
      );
    }
    gh(['api', '-X', 'PUT', env, '--input', '-'], JSON.stringify({ deployment_branch_policy: null }));
  }
  const problems = auditDevEnvironment(gh(['api', env]) as DevEnvironment);
  if (problems.length > 0) {
    throw new Error(`read back, the dev environment still falls short:\n  ${problems.join('\n  ')}`);
  }
  process.stdout.write(`${DEV_ENVIRONMENT}: ${write ? 'set' : 'keep'}\n`);
}

export function main(args: string[]): number {
  const [repo, flag, appText, ...checks] = args;
  const appId = Number(appText);
  if (
    repo === undefined ||
    !/^[^/\s]+\/[^/\s]+$/.test(repo) ||
    flag !== '--app-id' ||
    !Number.isInteger(appId) ||
    appId <= 0 ||
    checks.length === 0
  ) {
    throw new Error('usage: node scripts/branch-rules-setup.ts <owner/repo> --app-id <the App id> <required check>...');
  }
  const summaries = gh(['api', `repos/${repo}/rulesets`]) as { id: number }[];
  const existing = summaries.map((s) => gh(['api', `repos/${repo}/rulesets/${s.id}`]) as ExistingRuleset);
  for (const step of planRulesets(existing, checks, appId)) {
    let saved: RulesetBody | undefined;
    if (step.action === 'create') {
      saved = gh(['api', '-X', 'POST', `repos/${repo}/rulesets`, '--input', '-'], JSON.stringify(step.body)) as RulesetBody;
    } else if (step.action === 'update') {
      saved = gh(['api', '-X', 'PUT', `repos/${repo}/rulesets/${step.id}`, '--input', '-'], JSON.stringify(step.body)) as RulesetBody;
    }
    // GitHub answers a write with the ruleset as saved: main's merge rules must let the App past, or
    // no release could move main, and main's protection must let no one past.
    if (step.body.name === 'main-merges' && saved !== undefined && !letsAppPast(saved, appId)) {
      throw new Error(`read back, main's merge rules do not let the App ${appId} past, so a release could never fast-forward main`);
    }
    if (step.body.name === 'main' && saved !== undefined && !(Array.isArray(saved.bypass_actors) && saved.bypass_actors.length === 0)) {
      throw new Error(
        "read back, main's protection lets someone past: no deletion, no force push and signed commits must hold for everyone",
      );
    }
    process.stdout.write(`${step.body.name}: ${step.action}\n`);
  }
  const problems = BRANCHES.flatMap((b) => auditBranchRules(b, gh(['api', `repos/${repo}/rules/branches/${b}`]) as Rule[]));
  if (problems.length > 0) {
    throw new Error(`read back, the rules still fall short:\n  ${problems.join('\n  ')}`);
  }
  // Only now that neither branch can be deleted: a merged pull request's head
  // branch is deleted with it (shyden-labs/repo-template#28). A template copies files, not settings.
  gh([
    'api',
    '-X',
    'PATCH',
    `repos/${repo}`,
    ...Object.entries(REPO_SETTINGS).flatMap(([key, want]) => ['-F', `${key}=${String(want.value)}`]),
  ]);
  const settings = auditRepoSettings(gh(['api', `repos/${repo}`]) as RepoSettings);
  if (settings.length > 0) {
    throw new Error(`read back, the repository still falls short:\n  ${settings.join('\n  ')}`);
  }
  setDevEnvironment(repo);
  process.stdout.write(
    `${repo}: develop requires strict checks; main's merge rules are not strict and let only the App past, to fast-forward a release, and its protection lets no one past; both forbid deletion and require pull requests; develop takes squashes and the merge commits that bring main in, main merge commits alone, with rebase merging off; merged head branches are deleted; every branch may deploy to ${DEV_ENVIRONMENT}.\n`,
  );
  return 0;
}

await runIfEntry(import.meta.url, main);
