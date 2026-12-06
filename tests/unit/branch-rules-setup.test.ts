import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  desiredRuleset,
  main,
  GITHUB_ACTIONS_APP_ID,
  planRulesets,
  auditBranchRules,
  auditDevEnvironment,
  auditRepoSettings,
  type ExistingRuleset,
  type RulesetName,
  type Rule,
} from '../../scripts/branch-rules-setup.ts';

// `gh` is stood in: a unit test starts no process. Each test queues gh's replies in call order.
vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const gh = vi.mocked(execFileSync);

/**
 * Every repository requires pull requests to be up to date with their base
 * ("strict" required checks) on `develop` and `main`, each by a ruleset that
 * names its branch (issue shyden-labs/repo-template#8). Measured 2026-10-13 in ShyTalk: develop was not
 * strict, and a ruleset named "main" targeted ~DEFAULT_BRANCH, so when develop
 * became the default branch the real `main` kept only no-force-push.
 */

const CHECKS = ['unit', 'PR Gate'];
/** The project's App, the one actor allowed to fast-forward main (shyden-labs/repo-template#232). */
const APP = 42;
const APP_BYPASS = [{ actor_id: APP, actor_type: 'Integration', bypass_mode: 'always' }];

function ruleTypes(body: { rules: { type: string }[] }): string[] {
  return body.rules.map((r) => r.type).sort();
}

function checksRule(body: { rules: { type: string; parameters?: unknown }[] }) {
  return body.rules.find((r) => r.type === 'required_status_checks')?.parameters as
    { strict_required_status_checks_policy: boolean; required_status_checks: { context: string }[] } | undefined;
}

describe('desiredRuleset', () => {
  it('targets develop by name only', () => {
    expect(desiredRuleset('develop', CHECKS, APP).conditions).toEqual({
      ref_name: { include: ['refs/heads/develop'], exclude: [] },
    });
  });

  it('targets main by name only', () => {
    expect(desiredRuleset('main', CHECKS, APP).conditions).toEqual({
      ref_name: { include: ['refs/heads/main'], exclude: [] },
    });
  });

  it('requires develop’s checks to be run on an up-to-date branch (strict)', () => {
    expect(checksRule(desiredRuleset('develop', CHECKS, APP))?.strict_required_status_checks_policy).toBe(true);
  });

  // shyden-labs/ShyTalk#70: every required check is posted by a workflow, so no other app may satisfy one by posting a
  // status of the same name.
  it('takes each required check from GitHub Actions alone, whose app id is 15368', () => {
    expect(GITHUB_ACTIONS_APP_ID).toBe(15368);
  });

  it('requires exactly the named checks on develop, in order', () => {
    expect(checksRule(desiredRuleset('develop', CHECKS, APP))?.required_status_checks).toEqual([
      { context: 'unit', integration_id: GITHUB_ACTIONS_APP_ID },
      { context: 'PR Gate', integration_id: GITHUB_ACTIONS_APP_ID },
    ]);
  });

  // Each release merge lands on main and never on squash-only develop, so a
  // strict main would refuse every cut after the first (shyden-labs/repo-template#86).
  it('does not require main’s checks to be run on an up-to-date branch', () => {
    expect(checksRule(desiredRuleset('main-merges', CHECKS, APP))?.strict_required_status_checks_policy).toBe(false);
  });

  // shyden-labs/repo-template#232: the release cut is gone; main moves by the App's fast-forward.
  it('requires exactly the named checks on main, in order', () => {
    expect(checksRule(desiredRuleset('main-merges', CHECKS, APP))?.required_status_checks).toEqual([
      { context: 'unit', integration_id: GITHUB_ACTIONS_APP_ID },
      { context: 'PR Gate', integration_id: GITHUB_ACTIONS_APP_ID },
    ]);
  });

  // shyden-labs/repo-template#232 security review: one ruleset's bypass skips every rule in it, so
  // main's protection (no deletion, no force push, signed commits) is its own ruleset with no bypass,
  // and only main's merge rules (pull requests and checks) let the App past, to fast-forward a release.
  it("lets nothing past main's protection: no deletion, no force push and signed commits hold for the App too", () => {
    const main = desiredRuleset('main', CHECKS, APP);
    expect(ruleTypes(main)).toEqual(['deletion', 'non_fast_forward', 'required_signatures']);
    expect(main.bypass_actors).toEqual([]);
  });

  it("lets only the project's App past main's merge rules, so a release fast-forwards main", () => {
    const merges = desiredRuleset('main-merges', CHECKS, APP);
    expect(ruleTypes(merges)).toEqual(['pull_request', 'required_status_checks']);
    expect(merges.conditions).toEqual({ ref_name: { include: ['refs/heads/main'], exclude: [] } });
    expect(merges.bypass_actors).toEqual(APP_BYPASS);
  });

  it("lets nothing past develop's rules", () => {
    expect(desiredRuleset('develop', CHECKS, APP).bypass_actors).toEqual([]);
  });

  // A new main's first commit is never a pull request, so it carries no checks
  // and GitHub refuses to create main if they are enforced on creation
  // (shyden-labs/repo-template#171, found as shyden-labs/ShyTalk#70).
  it('does not enforce main’s checks when main is created', () => {
    expect(checksRule(desiredRuleset('main-merges', CHECKS, APP))).toMatchObject({ do_not_enforce_on_create: true });
  });

  it('enforces develop’s checks when develop is created', () => {
    expect(checksRule(desiredRuleset('develop', CHECKS, APP))).toMatchObject({ do_not_enforce_on_create: false });
  });

  // shyden-labs/repo-template#115: a red commit fixed later on a ticket's branch never lands alone on
  // develop, and a release cut keeps develop's history whole on main. shyden-labs/repo-template#236
  // (Shyden 2026-12-06): develop also takes the merge commit that brings main in, the git-flow standard.
  it.each([
    ['develop' as const, ['merge', 'squash']],
    ['main-merges' as const, ['merge']],
  ])('lets %s take pull requests by exactly %j', (branch, methods) => {
    const pr = desiredRuleset(branch, CHECKS, APP).rules.find((r) => r.type === 'pull_request')?.parameters;
    expect(pr).toMatchObject({ allowed_merge_methods: methods });
  });

  it('also forbids deletion and force pushes and requires pull requests and signed commits', () => {
    expect(ruleTypes(desiredRuleset('develop', CHECKS, APP))).toEqual([
      'deletion',
      'non_fast_forward',
      'pull_request',
      'required_signatures',
      'required_status_checks',
    ]);
  });

  it('is active, on branches, under the branch name', () => {
    const body = desiredRuleset('main', CHECKS, APP);
    expect([body.name, body.target, body.enforcement]).toEqual(['main', 'branch', 'active']);
  });

  it('refuses an empty check list by name', () => {
    expect(() => desiredRuleset('develop', [], APP)).toThrow(
      'name at least one required check: a strict rule with no checks tests nothing',
    );
  });
});

/** The ruleset as desired, or with its strict setting flipped to `strict`. */
function existing(id: number, name: string, include: string[], strict?: boolean): ExistingRuleset {
  const body = desiredRuleset(name as RulesetName, CHECKS, APP);
  const rules = body.rules.map((r) =>
    r.type === 'required_status_checks' && strict !== undefined
      ? { ...r, parameters: { ...(r.parameters as object), strict_required_status_checks_policy: strict } }
      : r,
  );
  return { ...body, id, name, conditions: { ref_name: { include, exclude: [] } }, rules };
}

describe('planRulesets', () => {
  it('creates both rulesets when the repository has none', () => {
    expect(planRulesets([], CHECKS, APP).map((p) => [p.action, p.body.name])).toEqual([
      ['create', 'develop'],
      ['create', 'main'],
      ['create', 'main-merges'],
    ]);
  });

  it('updates a same-named ruleset that is not strict, by its id', () => {
    const plan = planRulesets([existing(11, 'develop', ['refs/heads/develop'], false)], CHECKS, APP);
    expect(plan.map((p) => [p.action, p.body.name, 'id' in p ? p.id : undefined])).toEqual([
      ['update', 'develop', 11],
      ['create', 'main', undefined],
      ['create', 'main-merges', undefined],
    ]);
  });

  it("updates main's merge rules when they are strict, by its id", () => {
    const plan = planRulesets(
      [
        existing(11, 'develop', ['refs/heads/develop']),
        existing(12, 'main', ['refs/heads/main']),
        existing(13, 'main-merges', ['refs/heads/main'], true),
      ],
      CHECKS,
      APP,
    );
    expect(plan).toMatchObject([
      { action: 'keep', id: 11, body: { name: 'develop' } },
      { action: 'keep', id: 12, body: { name: 'main' } },
      { action: 'update', id: 13, body: { name: 'main-merges' } },
    ]);
  });

  // A ruleset read without admin rights shows `bypass_actors: null`, so whether it matches cannot be
  // told (shyden-labs/repo-template#115); the script is run with admin rights.
  it.each([null, undefined])('refuses a ruleset whose bypass list reads %s, naming it', (bypass) => {
    const hidden = { ...existing(11, 'develop', ['refs/heads/develop']), bypass_actors: bypass };
    const message = 'ruleset 11 "develop" hides its bypass list: run this with admin rights, so the App\'s bypass can be read and set';
    // A list that is not an array is a type check, so the error is a TypeError (SonarCloud S7786).
    expect(() => planRulesets([hidden], CHECKS, APP)).toThrow(new TypeError(message));
  });

  it("updates main's merge rules when they do not let the App past, setting the App alone", () => {
    const found = {
      ...existing(13, 'main-merges', ['refs/heads/main']),
      bypass_actors: [{ actor_id: 5, actor_type: 'Team', bypass_mode: 'always' }],
    };
    expect(planRulesets([existing(11, 'develop', ['refs/heads/develop']), found], CHECKS, APP)[2]).toEqual({
      action: 'update',
      id: 13,
      body: desiredRuleset('main-merges', CHECKS, APP),
    });
  });

  it('keeps a ruleset that already matches', () => {
    const plan = planRulesets(
      [
        existing(11, 'develop', ['refs/heads/develop']),
        existing(12, 'main', ['refs/heads/main']),
        existing(13, 'main-merges', ['refs/heads/main']),
      ],
      CHECKS,
      APP,
    );
    expect(plan.map((p) => p.action)).toEqual(['keep', 'keep', 'keep']);
  });

  it('refuses a ruleset that targets the default branch, naming it', () => {
    expect(() => planRulesets([existing(12613584, 'main', ['~DEFAULT_BRANCH'])], CHECKS, APP)).toThrow(
      'ruleset 12613584 "main" targets ~DEFAULT_BRANCH, which moves when the default branch changes: retarget it to refs/heads/<branch> or delete it first',
    );
  });

  it('leaves unrelated rulesets alone', () => {
    const other: ExistingRuleset = {
      id: 3,
      name: 'no-force-push-anywhere',
      target: 'branch',
      enforcement: 'active',
      conditions: { ref_name: { include: ['~ALL'], exclude: [] } },
      rules: [{ type: 'non_fast_forward' }],
    };
    expect(planRulesets([other], CHECKS, APP).map((p) => p.action)).toEqual(['create', 'create', 'create']);
  });
});

const pullRequests = (...methods: string[]): Rule => ({ type: 'pull_request', parameters: { allowed_merge_methods: methods } });

describe('auditBranchRules', () => {
  const good: [Rule, Rule, Rule] = [
    { type: 'deletion' },
    pullRequests('merge', 'squash'),
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } },
  ];
  const mainPullRequests = pullRequests('merge');

  it.each([
    [
      'develop' as const,
      ['merge', 'squash', 'rebase'],
      'develop: pull requests may merge by merge, squash, rebase, not exactly merge, squash',
    ],
    ['develop' as const, ['squash'], 'develop: pull requests may merge by squash, not exactly merge, squash'],
    ['main' as const, ['squash'], 'main: pull requests may merge by squash, not exactly merge'],
    ['main' as const, ['merge', 'rebase'], 'main: pull requests may merge by merge, rebase, not exactly merge'],
  ])('names a %s whose pull requests may merge by %j', (branch, methods, problem) => {
    const checks = branch === 'develop' ? good[2] : mainChecks(false, ['unit']);
    expect(auditBranchRules(branch, [good[0], pullRequests(...methods), checks])).toEqual([problem]);
  });

  it('names a pull request rule that leaves its merge methods out, since it proves nothing', () => {
    expect(auditBranchRules('develop', [good[0], { type: 'pull_request' }, good[2]])).toEqual([
      'develop: pull requests may merge by an unstated method, not exactly merge, squash',
    ]);
  });

  it('passes a branch that forbids deletion and requires pull requests and strict checks', () => {
    expect(auditBranchRules('develop', good)).toEqual([]);
  });

  it('passes develop whose merge methods GitHub lists in another order', () => {
    expect(auditBranchRules('develop', [good[0], pullRequests('squash', 'merge'), good[2]])).toEqual([]);
  });

  it('names a branch whose required checks are not strict', () => {
    expect(
      auditBranchRules('develop', [
        { type: 'deletion' },
        good[1],
        { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: false } },
      ]),
    ).toEqual(['develop: a required-checks rule is not strict']);
  });

  it('names a branch with no required checks at all', () => {
    expect(auditBranchRules('main', [{ type: 'deletion' }, mainPullRequests, { type: 'non_fast_forward' }])).toEqual([
      'main: no rule requires status checks',
    ]);
  });

  it('names a branch that does not require pull requests', () => {
    expect(auditBranchRules('develop', [good[0], good[2]])).toEqual(['develop: no rule requires a pull request']);
  });

  const mainChecks = (strict: boolean, contexts: string[], unenforcedOnCreate: boolean | 'omitted' = true): Rule => ({
    type: 'required_status_checks',
    parameters: {
      strict_required_status_checks_policy: strict,
      required_status_checks: contexts.map((context) => ({ context })),
      ...(unenforcedOnCreate === 'omitted' ? {} : { do_not_enforce_on_create: unenforcedOnCreate }),
    },
  });
  const MAIN_ENFORCED_ON_CREATE = 'main: a required-checks rule is enforced when main is created, so a new main can never be made';

  it.each([false, 'omitted' as const])(
    'names a main whose required checks are enforced on creation (do_not_enforce_on_create %s)',
    (flag) => {
      expect(auditBranchRules('main', [good[0], mainPullRequests, mainChecks(false, ['unit'], flag)])).toEqual([MAIN_ENFORCED_ON_CREATE]);
    },
  );

  it('names a develop whose required checks are not enforced on creation', () => {
    expect(auditBranchRules('develop', [good[0], good[1], mainChecks(true, ['unit'], true)])).toEqual([
      'develop: a required-checks rule is not enforced when develop is created',
    ]);
  });

  it('passes a develop that sets do_not_enforce_on_create to false', () => {
    expect(auditBranchRules('develop', [good[0], good[1], mainChecks(true, ['unit'], false)])).toEqual([]);
  });

  it('passes a main that is not strict and requires no release cut', () => {
    expect(auditBranchRules('main', [good[0], mainPullRequests, mainChecks(false, ['unit'])])).toEqual([]);
  });

  it('names a main whose required checks are strict', () => {
    expect(auditBranchRules('main', [good[0], mainPullRequests, mainChecks(true, ['unit'])])).toEqual([
      'main: a required-checks rule is strict, so each security pull request would first need main merged into it',
    ]);
  });

  // An answer that leaves the parameters out proves nothing, so each branch reads it as short.
  it.each([
    ['develop' as const, ['develop: a required-checks rule is not strict']],
    [
      'main' as const,
      [
        'main: a required-checks rule is strict, so each security pull request would first need main merged into it',
        'main: a required-checks rule is enforced when main is created, so a new main can never be made',
      ],
    ],
  ])('names a %s whose required-checks rule has no parameters', (branch, problems) => {
    expect(auditBranchRules(branch, [good[0], branch === 'main' ? mainPullRequests : good[1], { type: 'required_status_checks' }])).toEqual(
      problems,
    );
  });

  it.each(['develop' as const, 'main' as const])('names a %s that still requires release-cut, which no longer runs', (branch) => {
    const checks = branch === 'develop' ? mainChecks(true, ['unit', 'release-cut'], false) : mainChecks(false, ['unit', 'release-cut']);
    expect(auditBranchRules(branch, [good[0], branch === 'main' ? mainPullRequests : good[1], checks])).toEqual([
      `${branch}: a rule requires release-cut, which no longer runs (shyden-labs/repo-template#232)`,
    ]);
  });

  // With "Automatically delete head branches" on, merging a develop -> main
  // release pull request deletes develop unless a rule forbids it (shyden-labs/repo-template#28).
  it('names a branch that can be deleted', () => {
    expect(auditBranchRules('develop', [good[1], good[2]])).toEqual(['develop: no rule forbids deleting it']);
  });
});

// shyden-labs/repo-template#115: develop takes squashes and main merge commits, so the repository
// allows both, and rebase merging (which neither branch takes) is off.
const SETTLED = { delete_branch_on_merge: true, allow_rebase_merge: false, allow_squash_merge: true, allow_merge_commit: true };

describe('auditRepoSettings', () => {
  it('passes a repository that deletes merged head branches, allows squashes and merge commits, and refuses rebases', () => {
    expect(auditRepoSettings(SETTLED)).toEqual([]);
  });

  it.each([
    ['delete_branch_on_merge', false, 'merged head branches are not deleted (delete_branch_on_merge is false)'],
    ['allow_rebase_merge', true, 'rebase merging is allowed (allow_rebase_merge is true)'],
    ['allow_squash_merge', false, 'squash merging is off, so develop could take no pull request (allow_squash_merge is false)'],
    ['allow_merge_commit', false, 'merge commits are off, so main could take no release cut (allow_merge_commit is false)'],
  ])('names a repository whose %s is %s', (key, value, problem) => {
    expect(auditRepoSettings({ ...SETTLED, [key]: value })).toEqual([problem]);
  });

  it('names every setting an answer leaves out, since none is proved', () => {
    expect(auditRepoSettings({})).toEqual([
      'merged head branches are not deleted (delete_branch_on_merge is undefined)',
      'rebase merging is allowed (allow_rebase_merge is undefined)',
      'squash merging is off, so develop could take no pull request (allow_squash_merge is undefined)',
      'merge commits are off, so main could take no release cut (allow_merge_commit is undefined)',
    ]);
  });
});

// shyden-labs/repo-template#185 (global rule, Shyden 2026-11-13: "we should be able to deploy anything
// to dev at any time"): `dev` lets every branch deploy, so a pull request's branch can deploy and test
// against dev. Fork pull requests get no secrets, and no job naming dev runs on pull_request_target.
const ALL_BRANCHES = { deployment_branch_policy: null };

describe('auditDevEnvironment', () => {
  it('passes a dev that lets every branch deploy', () => {
    expect(auditDevEnvironment(ALL_BRANCHES)).toEqual([]);
  });

  it('passes a dev whose answer leaves the policy out', () => {
    expect(auditDevEnvironment({})).toEqual([]);
  });

  it('names a missing dev', () => {
    expect(auditDevEnvironment(undefined)).toEqual(['dev: missing; deploy-dev.yml deploys there']);
  });

  it.each([
    [{ protected_branches: false, custom_branch_policies: true }, 'named branches'],
    [{ protected_branches: true, custom_branch_policies: false }, 'protected branches'],
  ])('names a dev limited by %j', (policy, limited) => {
    expect(auditDevEnvironment({ deployment_branch_policy: policy })).toEqual([`dev: only ${limited} may deploy, not every branch`]);
  });
});

describe('main', () => {
  const REPO = 'shyden-labs/app';
  const CHECKS = ['build-and-test', 'coverage'];
  const strict = [
    { type: 'deletion' },
    pullRequests('merge', 'squash'),
    { type: 'required_status_checks', parameters: { strict_required_status_checks_policy: true } },
  ];
  const mainRules = [
    strict[0],
    pullRequests('merge'),
    {
      type: 'required_status_checks',
      parameters: {
        strict_required_status_checks_policy: false,
        required_status_checks: [{ context: 'build-and-test' }],
        do_not_enforce_on_create: true,
      },
    },
  ];
  const reply = (...values: unknown[]) => {
    for (const value of values) gh.mockReturnValueOnce(JSON.stringify(value));
  };
  /** Each gh call's arguments and the body it sent on stdin, if any. */
  const calls = () => gh.mock.calls.map((c) => [c[1], (c[2] as { input?: string }).input]);
  let out: string[];
  beforeEach(() => {
    gh.mockReset();
    out = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((t) => (out.push(String(t)), true));
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [[]],
    [['not-a-repo', '--app-id', '42', 'build-and-test']],
    [[REPO, '--app-id', '42']],
    [[REPO, 'build-and-test']],
    [[REPO, '--app-id', 'x', 'build-and-test']],
    [[REPO, '--app-id', '0', 'build-and-test']],
  ])('refuses the arguments %j', (args) => {
    expect(() => main(args)).toThrow('usage: node scripts/branch-rules-setup.ts <owner/repo> --app-id <the App id> <required check>...');
  });

  const ENVS = `repos/${REPO}/environments`;
  const DEV = `${ENVS}/dev`;
  const SUMMARY = `${REPO}: develop requires strict checks; main's merge rules are not strict and let only the App past, to fast-forward a release, and its protection lets no one past; both forbid deletion and require pull requests; develop takes squashes and the merge commits that bring main in, main merge commits alone, with rebase merging off; merged head branches are deleted; every branch may deploy to dev.\n`;
  const LIMITED = { deployment_branch_policy: { protected_branches: false, custom_branch_policies: true } };
  /** `dev` already open to every branch: listed so, read back the same. */
  const devSet = [{ total_count: 1, environments: [{ name: 'dev', ...ALL_BRANCHES, protection_rules: [] }] }, ALL_BRANCHES];
  /** The seven ruleset and repository calls every full run makes first, for the created path. */
  /** What GitHub answers when a ruleset is written: the ruleset as saved, bypass list included. */
  const SAVED_DEVELOP = { bypass_actors: [] };
  const SAVED_MAIN = { bypass_actors: [] };
  const SAVED_MAIN_MERGES = { bypass_actors: APP_BYPASS };
  const RULE_REPLIES = [[], SAVED_DEVELOP, SAVED_MAIN, SAVED_MAIN_MERGES, strict, mainRules, {}, SETTLED];
  const OPEN_DEV = [['api', '-X', 'PUT', DEV, '--input', '-'], JSON.stringify(ALL_BRANCHES)];

  it('creates both rulesets and dev where there are none, reads them all back and exits 0', () => {
    reply(...RULE_REPLIES, { total_count: 0, environments: [] }, {}, ALL_BRANCHES);
    expect(main([REPO, '--app-id', String(APP), ...CHECKS])).toBe(0);
    expect(calls()).toEqual([
      [['api', `repos/${REPO}/rulesets`], undefined],
      [['api', '-X', 'POST', `repos/${REPO}/rulesets`, '--input', '-'], JSON.stringify(desiredRuleset('develop', CHECKS, APP))],
      [['api', '-X', 'POST', `repos/${REPO}/rulesets`, '--input', '-'], JSON.stringify(desiredRuleset('main', CHECKS, APP))],
      [['api', '-X', 'POST', `repos/${REPO}/rulesets`, '--input', '-'], JSON.stringify(desiredRuleset('main-merges', CHECKS, APP))],
      [['api', `repos/${REPO}/rules/branches/develop`], undefined],
      [['api', `repos/${REPO}/rules/branches/main`], undefined],
      [
        [
          'api',
          '-X',
          'PATCH',
          `repos/${REPO}`,
          '-F',
          'delete_branch_on_merge=true',
          '-F',
          'allow_rebase_merge=false',
          '-F',
          'allow_squash_merge=true',
          '-F',
          'allow_merge_commit=true',
        ],
        undefined,
      ],
      [['api', `repos/${REPO}`], undefined],
      [['api', ENVS], undefined],
      OPEN_DEV,
      [['api', DEV], undefined],
    ]);
    expect(out).toEqual(['develop: create\n', 'main: create\n', 'main-merges: create\n', 'dev: set\n', SUMMARY]);
  });

  it('leaves a dev already open to every branch as it is, writing nothing to it', () => {
    reply(...RULE_REPLIES, ...devSet);
    expect(main([REPO, '--app-id', String(APP), ...CHECKS])).toBe(0);
    expect(calls().slice(8)).toEqual([
      [['api', ENVS], undefined],
      [['api', DEV], undefined],
    ]);
    expect(out.slice(3)).toEqual(['dev: keep\n', SUMMARY]);
  });

  it('opens a dev limited to named branches to every branch', () => {
    reply(
      ...RULE_REPLIES,
      { total_count: 1, environments: [{ name: 'dev', ...LIMITED, protection_rules: [{ type: 'branch_policy' }] }] },
      {},
      ALL_BRANCHES,
    );
    expect(main([REPO, '--app-id', String(APP), ...CHECKS])).toBe(0);
    expect(calls().slice(8)).toEqual([[['api', ENVS], undefined], OPEN_DEV, [['api', DEV], undefined]]);
    expect(out.slice(3)).toEqual(['dev: set\n', SUMMARY]);
  });

  it('refuses to change the policy of a dev holding other protection rules, writing nothing', () => {
    const guarded = {
      name: 'dev',
      ...LIMITED,
      protection_rules: [{ type: 'branch_policy' }, { type: 'required_reviewers' }, { type: 'wait_timer' }],
    };
    reply(...RULE_REPLIES, { total_count: 1, environments: [guarded] });
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      'dev has protection rules (required_reviewers, wait_timer) that changing its branch policy could drop: set its deployment branches to All branches by hand, then run this again',
    );
    expect(gh).toHaveBeenCalledTimes(9);
  });

  it('fails, naming it, when dev is still limited on reading back', () => {
    reply(...RULE_REPLIES, { total_count: 0, environments: [] }, {}, LIMITED);
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      'read back, the dev environment still falls short:\n  dev: only named branches may deploy, not every branch',
    );
    expect(gh).toHaveBeenCalledTimes(11);
  });

  it('keeps a ruleset that matches and updates one that differs, by id', () => {
    const developRuleset = { id: 1, ...desiredRuleset('develop', CHECKS, APP) };
    const mainRuleset = { id: 2, ...desiredRuleset('main', CHECKS, APP) };
    const mergesRuleset = { id: 3, ...desiredRuleset('main-merges', ['build-and-test'], APP) };
    reply(
      [{ id: 1 }, { id: 2 }, { id: 3 }],
      developRuleset,
      mainRuleset,
      mergesRuleset,
      SAVED_MAIN_MERGES,
      strict,
      mainRules,
      {},
      SETTLED,
      ...devSet,
    );
    expect(main([REPO, '--app-id', String(APP), ...CHECKS])).toBe(0);
    expect(calls().slice(1, 5)).toEqual([
      [['api', `repos/${REPO}/rulesets/1`], undefined],
      [['api', `repos/${REPO}/rulesets/2`], undefined],
      [['api', `repos/${REPO}/rulesets/3`], undefined],
      [['api', '-X', 'PUT', `repos/${REPO}/rulesets/3`, '--input', '-'], JSON.stringify(desiredRuleset('main-merges', CHECKS, APP))],
    ]);
    expect(out.slice(0, 3)).toEqual(['develop: keep\n', 'main: keep\n', 'main-merges: update\n']);
  });

  it('fails, naming each shortfall, when the rules read back fall short', () => {
    reply([], SAVED_DEVELOP, SAVED_MAIN, SAVED_MAIN_MERGES, strict, [mainRules[0], mainRules[2]]);
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      'read back, the rules still fall short:\n  main: no rule requires a pull request',
    );
    expect(gh).toHaveBeenCalledTimes(6);
  });

  it("fails, naming it, when main's merge rules are saved without the App let past", () => {
    reply([], SAVED_DEVELOP, SAVED_MAIN, { bypass_actors: [] });
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      "read back, main's merge rules do not let the App 42 past, so a release could never fast-forward main",
    );
    expect(gh).toHaveBeenCalledTimes(4);
  });

  // An answer that leaves the bypass list out (as GitHub does for anyone but an admin) proves nothing.
  it("fails, naming it, when main's merge rules are saved with the bypass list left out", () => {
    reply([], SAVED_DEVELOP, SAVED_MAIN, {});
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      "read back, main's merge rules do not let the App 42 past, so a release could never fast-forward main",
    );
  });

  it("fails, naming it, when main's protection is saved with the bypass list left out", () => {
    reply([], SAVED_DEVELOP, {});
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      "read back, main's protection lets someone past: no deletion, no force push and signed commits must hold for everyone",
    );
  });

  it("fails, naming it, when main's protection is saved letting anyone past", () => {
    reply([], SAVED_DEVELOP, { bypass_actors: APP_BYPASS });
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      "read back, main's protection lets someone past: no deletion, no force push and signed commits must hold for everyone",
    );
    expect(gh).toHaveBeenCalledTimes(3);
  });

  it('fails, naming the setting, when the repository still keeps merged head branches', () => {
    reply([], SAVED_DEVELOP, SAVED_MAIN, SAVED_MAIN_MERGES, strict, mainRules, {}, { ...SETTLED, delete_branch_on_merge: false });
    expect(() => main([REPO, '--app-id', String(APP), ...CHECKS])).toThrow(
      'read back, the repository still falls short:\n  merged head branches are not deleted (delete_branch_on_merge is false)',
    );
  });
});

// Every gh call runs the absolute path toolPath gives, never a PATH lookup (SonarCloud S4036, shyden-labs/repo-template#217).
afterEach(() => {
  for (const call of gh.mock.calls) expect(call[0]).toBe('/fixed/gh');
});
