import { describe, it, expect, vi, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { judge, parseRequired, main, realDeps, type CheckRun, type CommitStatus, type Deps } from '../../scripts/prod-gate.ts';

/**
 * The production deploy's gate (shyden-labs/repo-template#235 AC1; Shyden 2026-11-29: the PROD
 * deploy of a tag waits for his approval only once EVERY check on the tag is green). Each check
 * the project requires must have passed on the tag's commit, and no other check there may be red
 * or still running. git and gh are stood in: a unit test starts no process.
 */

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));
vi.mock('node:fs', () => ({ appendFileSync: vi.fn() }));
vi.mock('../../scripts/command-path.ts', () => ({ commandPath: (name: string) => `/fixed/${name}` }));
const run = vi.mocked(execFileSync);

beforeEach(() => {
  run.mockReset();
});

const SHA = 'f'.repeat(40);
const REQUIRED = ['build-and-test', 'e2e-test', 'devices'];
const check = (id: number, name: string, conclusion: string | null, status = 'completed'): CheckRun => ({ id, name, status, conclusion });
const posted = (id: number, context: string, state: string): CommitStatus => ({ id, context, state });
const GREEN_RUNS = [check(1, 'build-and-test', 'success'), check(2, 'e2e-test', 'success')];
const GREEN_STATUSES = [posted(9, 'devices', 'success')];

describe('judge', () => {
  it('passes when every required check passed and nothing else is red or running', () => {
    expect(judge(REQUIRED, [...GREEN_RUNS, check(3, 'deploy-dev', 'skipped'), check(4, 'lint', 'neutral')], GREEN_STATUSES)).toEqual([]);
  });

  it('names each required check that is missing', () => {
    expect(judge(REQUIRED, [check(1, 'build-and-test', 'success')], [])).toEqual(['e2e-test is missing', 'devices is missing']);
  });

  it('names a required check that was skipped: a skipped check did not run', () => {
    expect(judge(REQUIRED, [check(1, 'build-and-test', 'success'), check(2, 'e2e-test', 'skipped')], GREEN_STATUSES)).toEqual([
      'e2e-test is skipped',
    ]);
  });

  it('names a required check still running, or a required status not yet success', () => {
    expect(
      judge(REQUIRED, [check(1, 'build-and-test', null, 'in_progress'), GREEN_RUNS[1] as CheckRun], [posted(9, 'devices', 'pending')]),
    ).toEqual(['build-and-test is in_progress', 'devices is pending']);
  });

  it.each(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale'])(
    'names any other check that ended %s',
    (conclusion) => {
      expect(judge(REQUIRED, [...GREEN_RUNS, check(3, 'deploy-test', conclusion)], GREEN_STATUSES)).toEqual([
        `deploy-test is ${conclusion}`,
      ]);
    },
  );

  it('names any other check still queued, and any other status pending, failed or in error', () => {
    expect(
      judge(
        REQUIRED,
        [...GREEN_RUNS, check(3, 'deploy-test', null, 'queued')],
        [...GREEN_STATUSES, posted(10, 'sonar', 'pending'), posted(11, 'x', 'failure'), posted(12, 'y', 'error')],
      ),
    ).toEqual(['deploy-test is queued', 'sonar is pending', 'x is failure', 'y is error']);
  });

  it('reads only the newest run of a check, so a re-run that passed counts and one that failed does not', () => {
    expect(
      judge(
        REQUIRED,
        [check(5, 'e2e-test', 'success'), check(1, 'build-and-test', 'success'), check(2, 'e2e-test', 'failure')],
        GREEN_STATUSES,
      ),
    ).toEqual([]);
    expect(judge(REQUIRED, [...GREEN_RUNS, check(7, 'e2e-test', 'failure')], GREEN_STATUSES)).toEqual(['e2e-test is failure']);
  });

  it('reads only the newest status of a context', () => {
    expect(judge(REQUIRED, GREEN_RUNS, [posted(3, 'devices', 'failure'), posted(9, 'devices', 'success')])).toEqual([]);
  });

  it("ignores the production deploy's own jobs, which run while it judges and may have failed before", () => {
    expect(
      judge(REQUIRED, [...GREEN_RUNS, check(8, 'gate', null, 'in_progress'), check(6, 'deploy-prod', 'failure')], GREEN_STATUSES),
    ).toEqual([]);
  });

  // shyden-labs/ShyTalk#682 (Shyden 2026-12-26, "Ignore in both"): Dependabot's updater job runs on the
  // branch it updates, so a failed update (domutils, run 51498241489) sat red on develop's tip and failed
  // every rehearsal, the fix's own included. It is not a check of the commit; the Audit step in the
  // required build-and-test still refuses a vulnerable release.
  it("ignores Dependabot's updater runs, failed or running, which check no commit", () => {
    expect(
      judge(REQUIRED, [...GREEN_RUNS, check(7, 'Dependabot', 'failure'), check(5, 'Dependabot', null, 'in_progress')], GREEN_STATUSES),
    ).toEqual([]);
  });

  it('still names a red required check beside an ignored Dependabot run', () => {
    expect(
      judge(
        REQUIRED,
        [check(1, 'build-and-test', 'failure'), check(2, 'e2e-test', 'success'), check(7, 'Dependabot', 'failure')],
        GREEN_STATUSES,
      ),
    ).toEqual(['build-and-test is failure']);
  });

  it('judges a check named Dependabot that the release requires', () => {
    expect(judge([...REQUIRED, 'Dependabot'], [...GREEN_RUNS, check(7, 'Dependabot', 'failure')], GREEN_STATUSES)).toEqual([
      'Dependabot is failure',
    ]);
  });
});

const UNREADABLE =
  'release-checks.json must hold {"required": [...]}, and may hold "pullRequest": [...], naming each check a release needs, none empty';

describe('parseRequired', () => {
  it('reads the required checks', () => {
    expect(parseRequired(JSON.stringify({ required: REQUIRED }))).toEqual({ required: REQUIRED, pullRequest: [] });
  });

  it("reads the checks the commit's pull request must have passed", () => {
    expect(parseRequired(JSON.stringify({ required: ['smoke'], pullRequest: ['checks / verify'] }))).toEqual({
      required: ['smoke'],
      pullRequest: ['checks / verify'],
    });
  });

  it.each([
    ['{'],
    ['null'],
    ['[]'],
    [JSON.stringify({ required: [] })],
    [JSON.stringify({ required: ['ci', ''] })],
    [JSON.stringify({ required: 'ci' })],
    [JSON.stringify({ required: ['ci'], pullRequest: 'ci' })],
    [JSON.stringify({ required: ['ci'], pullRequest: [''] })],
  ])('refuses %s', (text) => {
    expect(parseRequired(text)).toBe(UNREADABLE);
  });
});

/** `later` holds the check runs each later read returns, in turn; the last one stays. */
function deps({
  required = REQUIRED,
  pullRequest = undefined as string[] | undefined,
  head = undefined as string | undefined,
  headRuns = [] as CheckRun[],
  headStatuses = [] as CommitStatus[],
  runs = GREEN_RUNS,
  later = [] as CheckRun[][],
  statuses = GREEN_STATUSES,
  rev = `${SHA}\n`,
  onMain = true,
} = {}) {
  const calls: string[][] = [];
  const lines: string[] = [];
  const reads = [runs, ...later];
  let clock = 0;
  const d: Deps = {
    git: (args) => {
      calls.push(['git', ...args]);
      return args[0] === 'show' ? JSON.stringify({ required, pullRequest }) : rev;
    },
    holds: (ref, sha) => {
      calls.push(['holds', ref, sha]);
      return onMain;
    },
    output: (name, value) => {
      calls.push(['output', name, value]);
    },
    checkRuns: (repo, sha) => {
      calls.push(['check-runs', repo, sha]);
      if (sha === head) return headRuns;
      return (reads.length > 1 ? reads.shift() : reads[0]) ?? [];
    },
    statuses: (repo, sha) => {
      calls.push(['statuses', repo, sha]);
      return sha === head ? headStatuses : statuses;
    },
    mergedHead: (repo, sha) => {
      calls.push(['merged-head', repo, sha]);
      return head;
    },
    log: (line) => lines.push(line),
    now: () => clock,
    sleep: (ms) => {
      calls.push(['sleep', String(ms)]);
      clock += ms;
      return Promise.resolve();
    },
  };
  return { d, calls, lines };
}

const ENV = { GITHUB_REPOSITORY: 'shyden-labs/example', GITHUB_REF: 'refs/heads/main' };

describe('main', () => {
  it("judges the tag's commit and passes when every check is green", async () => {
    const { d, calls, lines } = deps();
    expect(await main(['v1.2.0'], ENV, d)).toBe(0);
    expect(calls).toEqual([
      // The tag's own list, so an older release rolled back to is judged by the checks of its day (shyden-labs/ShyTalk#638).
      ['git', 'show', 'refs/tags/v1.2.0:release-checks.json'],
      ['git', 'rev-parse', 'refs/tags/v1.2.0^{commit}'],
      ['holds', 'origin/main', SHA],
      ['check-runs', 'shyden-labs/example', SHA],
      ['statuses', 'shyden-labs/example', SHA],
      // shyden-labs/repo-template#279: the deploy checks out exactly the commit judged here.
      ['output', 'sha', SHA],
    ]);
    expect(lines).toEqual([`Every check on v1.2.0 (${SHA.slice(0, 7)}) is green: build-and-test, e2e-test, devices`]);
  });

  // shyden-labs/repo-template#279: a release tags a commit on main, the one branch (shyden-labs/ShyTalk#638); any
  // other commit is refused before a check is read.
  it('refuses a tag on a commit main does not hold, naming it', async () => {
    const { d, calls, lines } = deps({ onMain: false });
    expect(await main(['v1.2.0'], ENV, d)).toBe(1);
    expect(calls.filter((call) => call[0] === 'check-runs' || call[0] === 'output')).toEqual([]);
    expect(lines).toEqual([
      `::error title=Not from main::v1.2.0 is on ${SHA.slice(0, 7)}, which origin/main does not hold: a release tags a commit on main`,
    ]);
  });

  it('passes a real release whose commit carries only a failed Dependabot updater run besides green checks (shyden-labs/ShyTalk#682)', async () => {
    const { d, lines } = deps({ runs: [...GREEN_RUNS, check(7, 'Dependabot', 'failure')] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(0);
    expect(lines).toEqual([`Every check on v1.2.0 (${SHA.slice(0, 7)}) is green: build-and-test, e2e-test, devices`]);
  });

  it('fails naming each missing or red check, before any approval is asked', async () => {
    const { d, lines } = deps({ runs: [check(1, 'build-and-test', 'failure')], statuses: [] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(1);
    expect(lines).toEqual([
      '::error title=Not every check on the tag is green::build-and-test is failure',
      '::error title=Not every check on the tag is green::e2e-test is missing',
      '::error title=Not every check on the tag is green::devices is missing',
    ]);
  });

  it('refuses a release-checks.json it cannot read', async () => {
    const { d, lines } = deps({ required: [] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(1);
    expect(lines).toEqual([`::error title=Required checks unreadable::${UNREADABLE}`]);
  });

  it.each([[[]], [['v1.2.0', 'extra']]])('refuses the arguments %j', async (args) => {
    const { d, lines } = deps();
    expect(await main(args, ENV, d)).toBe(1);
    expect(lines).toEqual(['::error title=Usage::GITHUB_REPOSITORY=<owner/repo> node scripts/prod-gate.ts <tag>']);
  });

  it.each(['v1.2', 'main', '--force'])('refuses %j, which is not a release tag', async (tag) => {
    const { d, calls, lines } = deps();
    expect(await main([tag], ENV, d)).toBe(1);
    expect(calls).toEqual([]);
    expect(lines).toEqual([`::error title=Not a release tag::${tag} is not a release tag: a release is vMAJOR.MINOR.PATCH`]);
  });

  // The workflow on any other branch could be edited to skip this gate, so a real deploy runs
  // only main's copy; a rehearsal deploys nothing and may run from anywhere.
  it('refuses a real deploy started from any branch but main', async () => {
    const { d, calls, lines } = deps();
    expect(await main(['v1.2.0'], { ...ENV, GITHUB_REF: 'refs/heads/feature' }, d)).toBe(1);
    expect(calls).toEqual([]);
    expect(lines).toEqual([
      "::error title=Not main's deploy::a real production deploy runs only from main's copy of deploy-prod.yml, and this run is on refs/heads/feature",
    ]);
  });

  it('lets a rehearsal run from any branch', async () => {
    const { d } = deps();
    expect(await main(['v1.2.0'], { ...ENV, GITHUB_REF: 'refs/pull/9/merge', REHEARSAL: 'true' }, d)).toBe(0);
  });

  it('waits for a check still running, then passes once it is green', async () => {
    const { d, calls, lines } = deps({
      runs: [check(1, 'build-and-test', null, 'in_progress'), GREEN_RUNS[1] as CheckRun],
      later: [GREEN_RUNS],
    });
    expect(await main(['v1.2.0'], ENV, d)).toBe(0);
    expect(calls.filter((call) => call[0] === 'sleep')).toEqual([['sleep', '30000']]);
    expect(lines).toEqual([
      'Waiting for: build-and-test is in_progress (30 minutes left)',
      `Every check on v1.2.0 (${SHA.slice(0, 7)}) is green: build-and-test, e2e-test, devices`,
    ]);
  });

  it('waits for a required check not posted yet', async () => {
    const { d, lines } = deps({ runs: [GREEN_RUNS[0] as CheckRun], later: [GREEN_RUNS] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(0);
    expect(lines[0]).toBe('Waiting for: e2e-test is missing (30 minutes left)');
  });

  it('fails at once on a red check, waiting for nothing else', async () => {
    const { d, calls, lines } = deps({ runs: [check(1, 'build-and-test', 'failure'), check(2, 'e2e-test', null, 'queued')] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(1);
    expect(calls.filter((call) => call[0] === 'sleep')).toEqual([]);
    expect(lines).toEqual([
      '::error title=Not every check on the tag is green::build-and-test is failure',
      '::error title=Not every check on the tag is green::e2e-test is queued',
    ]);
  });

  it('fails naming what it still waited for after 30 minutes, longer than CI’s longest path (shyden-labs/ShyTalk#662)', async () => {
    const { d, calls, lines } = deps({ runs: [GREEN_RUNS[0] as CheckRun] });
    expect(await main(['v1.2.0'], ENV, d)).toBe(1);
    expect(calls.filter((call) => call[0] === 'sleep')).toHaveLength(60);
    expect(lines.at(-1)).toBe('::error title=Not every check on the tag is green::e2e-test is missing, still, after waiting 30 minutes');
  });

  // A squash merge puts a new commit on main, and the pull request's checks stay on its head (shyden-labs/ShyTalk#638).
  describe("the pull request's checks", () => {
    const HEAD = 'a'.repeat(40);
    const pullRequest = ['checks / verify', 'sonar'];
    const headStatuses = [posted(21, 'sonar', 'success')];

    it('passes when the pull request the commit came from passed each one', async () => {
      const { d, calls, lines } = deps({ pullRequest, head: HEAD, headRuns: [check(20, 'checks / verify', 'success')], headStatuses });
      expect(await main(['v1.2.0'], ENV, d)).toBe(0);
      expect(calls).toContainEqual(['merged-head', 'shyden-labs/example', SHA]);
      expect(calls).toContainEqual(['check-runs', 'shyden-labs/example', HEAD]);
      expect(lines).toEqual([
        `Every check on v1.2.0 (${SHA.slice(0, 7)}) is green: build-and-test, e2e-test, devices, checks / verify, sonar`,
      ]);
    });

    it('fails naming each one that did not pass, and judges no other check of the pull request', async () => {
      const headRuns = [check(20, 'checks / verify', 'failure'), check(22, 'rehearsal', 'failure')];
      const { d, lines } = deps({ pullRequest, head: HEAD, headRuns, headStatuses });
      expect(await main(['v1.2.0'], ENV, d)).toBe(1);
      expect(lines).toEqual(['::error title=Not every check on the tag is green::checks / verify is failure']);
    });

    it('fails when the commit came from no merged pull request', async () => {
      const { d, lines } = deps({ pullRequest });
      expect(await main(['v1.2.0'], ENV, d)).toBe(1);
      expect(lines).toEqual([
        `::error title=No pull request::${SHA.slice(0, 7)} came from no merged pull request, so checks / verify, sonar never ran for it`,
      ]);
    });
  });

  it('refuses to run without the repository', async () => {
    const { d, lines } = deps();
    expect(await main(['v1.2.0'], {}, d)).toBe(1);
    expect(lines).toEqual(['::error title=Usage::GITHUB_REPOSITORY=<owner/repo> node scripts/prod-gate.ts <tag>']);
  });
});

describe('realDeps', () => {
  const OPTIONS = { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 };

  it('runs git by its fixed path', () => {
    run.mockReturnValue('out');
    expect(realDeps().git(['rev-parse', 'v1^{commit}'])).toBe('out');
    expect(run).toHaveBeenCalledWith('/fixed/git', ['rev-parse', 'v1^{commit}'], OPTIONS);
  });

  it("reads every page of the commit's check runs, one JSON object a line", () => {
    run.mockReturnValue(`${JSON.stringify(check(1, 'ci', 'success'))}\n${JSON.stringify(check(2, 'e2e', null, 'queued'))}\n`);
    expect(realDeps().checkRuns('o/r', SHA)).toEqual([check(1, 'ci', 'success'), check(2, 'e2e', null, 'queued')]);
    expect(run).toHaveBeenCalledWith(
      '/fixed/gh',
      ['api', '--paginate', `repos/o/r/commits/${SHA}/check-runs?per_page=100`, '--jq', '.check_runs[] | {id, name, status, conclusion}'],
      OPTIONS,
    );
  });

  it("reads every page of the commit's statuses, and none when there are none", () => {
    run.mockReturnValue(`${JSON.stringify(posted(1, 'devices', 'success'))}\n`);
    expect(realDeps().statuses('o/r', SHA)).toEqual([posted(1, 'devices', 'success')]);
    expect(run).toHaveBeenCalledWith(
      '/fixed/gh',
      ['api', '--paginate', `repos/o/r/commits/${SHA}/statuses?per_page=100`, '--jq', '.[] | {id, context, state}'],
      OPTIONS,
    );
    run.mockReturnValue('');
    expect(realDeps().statuses('o/r', SHA)).toEqual([]);
  });

  it('reads a commit as held by a branch when git finds it an ancestor', () => {
    run.mockReturnValue('');
    expect(realDeps().holds('origin/main', SHA)).toBe(true);
    expect(run).toHaveBeenCalledWith('/fixed/git', ['merge-base', '--is-ancestor', SHA, 'origin/main'], expect.anything());
  });

  it('reads a commit as not held from git exiting 1, and lets any other failure through', () => {
    run.mockImplementationOnce(() => {
      throw Object.assign(new Error('Command failed'), { status: 1 });
    });
    expect(realDeps().holds('origin/main', SHA)).toBe(false);
    run.mockImplementationOnce(() => {
      throw Object.assign(new Error('fatal: bad object'), { status: 128 });
    });
    expect(() => realDeps().holds('origin/main', SHA)).toThrow('fatal: bad object');
  });

  it("writes an output to the step's output file", () => {
    vi.stubEnv('GITHUB_OUTPUT', '/runner/output');
    realDeps().output('sha', SHA);
    expect(appendFileSync).toHaveBeenCalledWith('/runner/output', `sha=${SHA}\n`);
    vi.unstubAllEnvs();
  });

  it('refuses to write an output with no output file', () => {
    vi.stubEnv('GITHUB_OUTPUT', undefined);
    expect(() => {
      realDeps().output('sha', SHA);
    }).toThrow('GITHUB_OUTPUT is not set, so the judged commit cannot be handed to the deploy');
    vi.unstubAllEnvs();
  });

  it('reads the head of the pull request a commit was merged from, and none when there is none', () => {
    run.mockReturnValue(`${JSON.stringify({ head: 'abc' })}\n`);
    expect(realDeps().mergedHead('o/r', SHA)).toBe('abc');
    expect(run).toHaveBeenCalledWith(
      '/fixed/gh',
      [
        'api',
        '--paginate',
        `repos/o/r/commits/${SHA}/pulls?per_page=100`,
        '--jq',
        `.[] | select(.merge_commit_sha == "${SHA}" and .merged_at != null) | {head: .head.sha}`,
      ],
      OPTIONS,
    );
    run.mockReturnValue('');
    expect(realDeps().mergedHead('o/r', SHA)).toBeUndefined();
  });

  it('prints a line', () => {
    const print = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    realDeps().log('hello');
    expect(print).toHaveBeenCalledWith('hello');
    print.mockRestore();
  });
});

describe('realDeps, the clock', () => {
  it('reads the time and sleeps on timers', async () => {
    vi.useFakeTimers({ now: 1_000 });
    const real = realDeps();
    expect(real.now()).toBe(1_000);
    const slept = real.sleep(30_000);
    await vi.advanceTimersByTimeAsync(30_000);
    await expect(slept).resolves.toBeUndefined();
    vi.useRealTimers();
  });
});
