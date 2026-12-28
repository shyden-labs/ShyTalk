import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { withoutYamlComments, withoutYamlQuotes } from './source-text.ts';
import { leaks, parseGroups } from './dependabot-groups.ts';

/**
 * Dependabot keeps what CI runs current, and CI runs one exact Node on one exact runner. The commits behind the
 * actions are pinned by GitHub's lockfile, .github/workflows/actions.lock, and checked by repo-template's
 * workflow-lint on every pull request (shyden-labs/ShyTalk#638).
 *
 * Source text, not YAML parsing. Each check is a function over text, run on this repo's files and on planted text
 * that breaks it, so every check is seen to fail as well as pass.
 */

const WORKFLOWS = '.github/workflows';
const DEPENDABOT = '.github/dependabot.yml';

interface Use {
  where: string;
  text: string;
}

/**
 * Every `uses:` naming a THIRD-PARTY action in one workflow's text.
 *
 * Local references (`./.github/actions/x`, `./.github/workflows/y.yml`) are
 * excluded deliberately: they are this repo's own code, already reviewed at
 * the commit that introduced them, and have no upstream SHA to pin.
 */
const usesIn = (file: string, source: string): Use[] =>
  source
    .split('\n')
    .map((text, i) => ({ where: `${file}:${i + 1}`, text: text.trim() }))
    .filter(({ text }) => /^(-\s*)?uses:\s*[^.\s]/.test(text));

const externalUses = (): Use[] =>
  readdirSync(WORKFLOWS)
    .filter((f) => /\.ya?ml$/.test(f))
    .flatMap((file) => usesIn(file, readFileSync(join(WORKFLOWS, file), 'utf8')));

/**
 * The config with its YAML comments removed. ASSERT ON THIS, never on the
 * raw text.
 *
 * These checks read source text, and this file DOCUMENTS the very patterns it
 * is checked for. Matched against the raw text, that prose SATISFIES a guard
 * on its own: shyden.co.uk's note spelled out `patterns: ["actions/cache*"]`
 * and passed its sub-path guard with no group configured (issue shyden-labs/repo-template#23).
 */
const configBody = () => withoutYamlComments(readFileSync(DEPENDABOT, 'utf8'));

/**
 * Every `owner/repo` used at MORE THAN ONE sub-path, with the distinct refs
 * seen for it: the ones Dependabot would otherwise bump one sub-path at a
 * time, leaving the siblings behind.
 */
const subPathRepos = (uses: Use[]): [string, Set<string>][] => {
  const refs = new Map<string, Set<string>>();
  for (const { text } of uses) {
    const ref = /uses:\s*([^@\s]+)@/.exec(text)?.[1];
    if (ref === undefined) continue;
    // The repository is the first two segments of an action's path.
    const key = ref.split('/').slice(0, 2).join('/');
    refs.set(key, (refs.get(key) ?? new Set()).add(ref));
  }
  return [...refs.entries()].filter(([, seen]) => seen.size > 1);
};

const ungroupedSubPaths = (uses: Use[], config: string) =>
  subPathRepos(uses)
    .filter(([key]) => !withoutYamlQuotes(config).includes(`${key}*`))
    .map(([key, refs]) => `${key} used at ${refs.size} sub-paths, ungrouped`);

/** How many times `pattern` occurs in `text`. */
const count = (text: string, pattern: RegExp) => text.split(pattern).length - 1;

const SHA = 'a'.repeat(40);

describe('Dependabot keeps the pins from rotting', () => {
  /**
   * ShyTalk shipped this bug, so it is guarded here before it can happen.
   *
   * Dependabot treats `actions/cache`, `actions/cache/restore` and
   * `actions/cache/save` as three SEPARATE dependencies. Ungrouped, they
   * arrive as three PRs, each moving one sub-path's SHA while its siblings
   * lag: a one-SHA-per-repo violation by construction (ShyTalk's SHY-0226).
   * This repo uses no sub-path action today, so the planted case below is
   * what shows the check working.
   */
  it('an action repo used at more than one sub-path is grouped into one PR', () => {
    expect(ungroupedSubPaths(externalUses(), configBody())).toEqual([]);
  });

  const cacheUses: Use[] = [
    { where: 'ci.yml:1', text: `uses: actions/cache/restore@${SHA} # v4.0.0` },
    { where: 'ci.yml:2', text: `uses: actions/cache/save@${SHA} # v4.0.0` },
    { where: 'ci.yml:3', text: 'uses: docker://alpine:3' },
    { where: 'ci.yml:4', text: `uses: actions/checkout@${SHA} # v7.0.1` },
  ];

  it('names an action repo used at two sub-paths with no group', () => {
    expect(ungroupedSubPaths(cacheUses, 'groups:\n  patch-updates:\n')).toEqual(['actions/cache used at 2 sub-paths, ungrouped']);
  });

  it('accepts that repo once a group names it', () => {
    expect(ungroupedSubPaths(cacheUses, "groups:\n  cache:\n    patterns:\n      - 'actions/cache*'\n")).toEqual([]);
  });

  /**
   * Declaring the group is not enough: it has to be the ONLY group that can
   * hold the package. Dependabot scores every group that matches, and a group
   * with no patterns outscores any wildcard, so a catch-all must exclude each
   * pattern group's patterns (Shyden 2026-10-20; issue shyden-labs/repo-template#39). Order decides
   * nothing. The model and its planted cases are in dependabot-groups.test.ts.
   */
  it("each pattern group's packages can land in that group alone, judged over every group read", () => {
    const ecosystems = parseGroups(withoutYamlQuotes(configBody()));
    expect({
      judged: ecosystems.map(({ ecosystem, groups }) => [ecosystem, groups.map(({ name }) => name)]),
      leaks: ecosystems.flatMap(leaks),
    }).toEqual({
      judged: [
        ['npm', ['vitest', 'patch-updates']],
        ['github-actions', ['template', 'actions-subpaths', 'patch-updates']],
        ['docker', []],
      ],
      leaks: [],
    });
  });

  it('a Dependabot config exists', () => {
    expect(existsSync(DEPENDABOT)).toBe(true);
  });

  it('watches npm AND the GitHub Actions themselves', () => {
    const config = configBody();

    expect(config, 'npm dependencies unwatched').toMatch(/package-ecosystem:\s*["']?npm["']?/);
    expect(config, 'the actions that run CI are unwatched').toMatch(/package-ecosystem:\s*["']?github-actions["']?/);
  });

  it('takes every newer @shyden-labs/playwright-devices, so it is declared as a >= range, never pinned', () => {
    // Global rule 2026-11-20 (shyden-labs/ShyTalk#299): every project moves to its newest release each time.
    const manifest = JSON.parse(readFileSync('package.json', 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const declared =
      manifest.devDependencies?.['@shyden-labs/playwright-devices'] ?? manifest.dependencies?.['@shyden-labs/playwright-devices'];

    expect(declared, 'the shared device package is not declared').toBeDefined();
    expect(declared, 'pinned, so a new release never reaches this project').toMatch(/^>=\d+\.\d+\.\d+$/);
  });

  it('names no target branch, so every pull request goes to the default branch, main', () => {
    expect(configBody()).not.toMatch(/target-branch:/);
  });

  // Global rule 2026-11-29: a known new version is taken now, so the 7-day wait is for other people's releases.
  it("waits 7 days before another publisher's release, and never before one of Shyden Labs'", () => {
    const config = withoutYamlQuotes(configBody());
    expect(count(config, /^ {4}cooldown:\n {6}default-days: 7$/m)).toBe(count(config, /package-ecosystem:/));
    expect(config).toContain('      exclude:\n        - @shyden-labs/*\n');
    expect(config).toContain('      exclude:\n        - shyden-labs/*\n');
  });
});

/**
 * One Node and one runner, pinned exactly (issue shyden-labs/repo-template#63; global rule 2026-10-08
 * sets Node 26.3+, and every project runs the same versions as the rest).
 *
 * `ubuntu-latest` and a bare major Node are floating pins: the image or the Node under CI changes on
 * GitHub's schedule, not ours. Node is now `docker/node/Dockerfile` alone. Each
 * reader is an allow-list of the one value written, so every other spelling
 * (a list, an expression, a block of labels, another case) fails, naming it.
 */
const RUNNER = 'ubuntu-26.04';

interface Runner {
  where: string;
  value: string;
}

/**
 * Every `runs-on:` in one workflow's comment-stripped text, named by the job
 * key above it, with its value as written less its quotes. A block form
 * (`runs-on:` then `labels:` below) reads as an empty value.
 */
const runnersIn = (file: string, source: string): Runner[] => {
  const found: Runner[] = [];
  let job = '';
  for (const line of withoutYamlComments(source).split('\n')) {
    const key = /^ {2}([\w-]+):\s*$/.exec(line);
    if (key) job = key[1] as string;
    const on = /^\s+runs-on:(.*)$/.exec(line);
    if (on) found.push({ where: `${file} ${job}`, value: withoutYamlQuotes(on[1] as string).trim() });
  }
  return found;
};

const floating = (runners: Runner[]) =>
  runners.filter(({ value }) => value !== RUNNER).map(({ where, value }) => `${where} runs-on: ${value}`);

const workflowFiles = () => readdirSync(WORKFLOWS).filter((f) => /\.ya?ml$/.test(f));
const workflow = (file: string) => readFileSync(join(WORKFLOWS, file), 'utf8');

/**
 * The read step every Node setup follows (shyden-labs/repo-template#143): it takes the exact version
 * from the one file Dependabot bumps, `docker/node/Dockerfile`, and fails the
 * job when that file holds no exact `FROM node:x.y.z` line, so setup-node
 * never gets an empty version and falls back to the runner's own Node.
 */
const READ_STEP = [
  '- id: node',
  '  run: |',
  "    version=$(sed -nE 's/^FROM node:([0-9]+\\.[0-9]+\\.[0-9]+)$/\\1/p' docker/node/Dockerfile)",
  '    test -n "$version"',
  '    echo "version=$version" >> "$GITHUB_OUTPUT"',
];
const TAKES_THE_READ = /^\s+node-version:\s*\$\{\{\s*steps\.node\.outputs\.version\s*\}\}\s*$/;

/** The one step allowed between the read step and setup-node: it restores that exact Node's tool folder (shyden-labs/ShyTalk#667). */
const isNodeCacheStep = (step: string[]) =>
  step[0] === '- name: Keep Node in the cache' &&
  /^ {2}uses: actions\/cache@\S+$/.test(step[1] ?? '') &&
  step.includes('    path: /__t/node') &&
  step.includes('    key: node-tool-${{ steps.node.outputs.version }}-x64');

/**
 * Every `actions/setup-node` step in one workflow, named with what is wrong:
 * it must take `node-version` from the read step, read no version file, and
 * come right after the read step, written exactly, or after the Node cache step
 * that follows it, or that workflow runs a Node of its own choosing. A step runs from its `- ` line to the next line
 * indented no deeper, so a later step's key is never credited to it.
 */
const setupNodeSteps = (file: string, source: string): { where: string; wrong: string[] }[] => {
  const raw = withoutYamlComments(source).split('\n');
  const lines = withoutYamlQuotes(withoutYamlComments(source)).split('\n');
  const indent = (line: string) => line.length - line.trimStart().length;
  return lines.flatMap((line, i) => {
    if (!/^\s*(-\s+)?uses:\s*actions\/setup-node@/i.test(line)) return [];
    let start = i;
    while (start > 0 && !(lines[start] as string).trimStart().startsWith('- ')) start--;
    const dash = indent(lines[start] as string);
    let end = start + 1;
    while (end < lines.length && (lines[end] as string).trim() !== '' && indent(lines[end] as string) > dash) end++;
    const step = lines.slice(start, end);
    const stepBefore = (at: number) => {
      let from = at - 1;
      while (from > 0 && !((raw[from] as string).trimStart().startsWith('- ') && indent(raw[from] as string) === dash)) from--;
      const text = raw
        .slice(Math.max(from, 0), at)
        .filter((l) => l.trim() !== '')
        .map((l) => l.slice(dash));
      return { from, text };
    };
    const directly = stepBefore(start);
    const previous = isNodeCacheStep(directly.text) ? stepBefore(directly.from).text : directly.text;
    const wrong = [
      ...(step.some((l) => TAKES_THE_READ.test(l)) ? [] : ["does not take the read step's version"]),
      ...(step.some((l) => /^\s+node-version-file:/.test(l)) ? ['reads a version file'] : []),
      ...(JSON.stringify(previous) === JSON.stringify(READ_STEP) ? [] : ['does not follow the read step']),
    ];
    return [{ where: `${file} step at ${line.trim().slice(0, 40)}`, wrong }];
  });
};

/** The exact Node the Dockerfile pins, or what is wrong with it: `FROM node:26.<minor>.<patch>`, at or above 26.15.0 (#650: a security release), then `USER node`. */
const nodePin = (text: string): { version: string } | { wrong: string } => {
  const lines = text.split('\n');
  if (lines.at(-1) === '') lines.pop();
  // #242 (SonarCloud docker:S6471): the image never runs as root, as shyden-labs/repo-template PR #190 does.
  if (lines.length !== 2) return { wrong: `holds ${lines.length} lines, not two` };
  const [line, user] = lines as [string, string];
  if (user !== 'USER node') return { wrong: `${user} is not USER node` };
  const pin = /^FROM node:26\.(\d+)\.(\d+)$/.exec(line);
  if (pin === null) return { wrong: `${line} is not FROM node:26.<minor>.<patch>` };
  if (Number(pin[1]) < 15) return { wrong: `${line} is below 26.15.0` };
  return { version: `26.${pin[1] as string}.${pin[2] as string}` };
};

describe('the template runs one Node and one runner, pinned exactly', () => {
  it(`every job runs on ${RUNNER}, judged over every runs-on read`, () => {
    const runners = workflowFiles().flatMap((f) => runnersIn(f, workflow(f)));
    expect({ read: runners.length, floating: floating(runners) }).toEqual({ read: 11, floating: [] });
  });

  const job = (runsOn: string) => ['jobs:', '  build:', `    runs-on:${runsOn}`, '    steps:', '      - run: true', ''].join('\n');

  it.each([
    [' ubuntu-latest', 'ubuntu-latest'],
    [" 'ubuntu-latest'", 'ubuntu-latest'],
    [' "ubuntu-24.04"', 'ubuntu-24.04'],
    [' [ubuntu-26.04]', '[ubuntu-26.04]'],
    [' ${{ matrix.os }}', '${{ matrix.os }}'],
    [' Ubuntu-26.04', 'Ubuntu-26.04'],
    [' ubuntu-latest # was 26.04', 'ubuntu-latest'],
    ['\n      labels: ubuntu-26.04', ''],
  ])('names the runner written as runs-on:%j', (runsOn, value) => {
    expect(floating(runnersIn('ci.yml', job(runsOn)))).toEqual([`ci.yml build runs-on: ${value}`]);
  });

  it.each([[' ubuntu-26.04'], [" 'ubuntu-26.04'"], [' ubuntu-26.04 # pinned']])('accepts runs-on:%j', (runsOn) => {
    const runners = runnersIn('ci.yml', job(runsOn));
    expect({ read: runners.length, floating: floating(runners) }).toEqual({ read: 1, floating: [] });
  });

  it('reads no runs-on from a comment', () => {
    expect(runnersIn('ci.yml', 'jobs:\n  build:\n    # runs-on: ubuntu-latest\n    runs-on: ubuntu-26.04\n')).toEqual([
      { where: 'ci.yml build', value: RUNNER },
    ]);
  });

  it("every setup-node step takes the read step's version and follows it, judged over every step read", () => {
    const steps = workflowFiles().flatMap((f) => setupNodeSteps(f, workflow(f)));
    expect({ read: steps.length, wrong: steps.filter(({ wrong }) => wrong.length > 0) }).toEqual({ read: 9, wrong: [] });
  });

  const steps = (...lines: string[]) => ['    steps:', ...lines, ''].join('\n');
  const READ = READ_STEP.map((line) => `      ${line}`);
  const SETUP = [`      - uses: actions/setup-node@${SHA}`, '        with:', '          node-version: ${{ steps.node.outputs.version }}'];
  const wrongIn = (text: string) => setupNodeSteps('ci.yml', text).map(({ wrong }) => wrong);

  it.each([
    [
      'names its own Node',
      steps(...READ, `      - uses: actions/setup-node@${SHA}`, '        with:', '          node-version: 26'),
      [["does not take the read step's version"]],
    ],
    [
      'reads a version file instead',
      steps(...READ, `      - uses: actions/setup-node@${SHA}`, '        with:', "          node-version-file: '.nvmrc'"),
      [["does not take the read step's version", 'reads a version file']],
    ],
    [
      'takes the read and reads a file too',
      steps(...READ, ...SETUP, '          node-version-file: .node-version'),
      [['reads a version file']],
    ],
    ['has no read step before it', steps('      - uses: actions/checkout@x', ...SETUP), [['does not follow the read step']]],
    [
      'follows a read step changed by one character',
      steps(...READ.map((l) => l.replace('test -n', 'test -z')), ...SETUP),
      [['does not follow the read step']],
    ],
    ['has a step between the read and itself', steps(...READ, '      - run: true', ...SETUP), [['does not follow the read step']]],
    [
      'has no with: at all',
      steps(...READ, `      - uses: actions/setup-node@${SHA}`, '      - run: npm ci'),
      [["does not take the read step's version"]],
    ],
    [
      'leaves the version to the next step',
      steps(
        ...READ,
        `      - uses: actions/setup-node@${SHA}`,
        `      - uses: actions/cache@${SHA}`,
        '        with:',
        '          node-version: ${{ steps.node.outputs.version }}',
      ),
      [["does not take the read step's version"]],
    ],
    [
      'is spelled in capitals',
      steps(...READ, `      - uses: ACTIONS/SETUP-NODE@${SHA}`, '        with:', '          node-version: 24'),
      [["does not take the read step's version"]],
    ],
    [
      'takes the version only in a comment',
      steps(
        ...READ,
        `      - uses: actions/setup-node@${SHA}`,
        '        with:',
        '          # node-version: ${{ steps.node.outputs.version }}',
        '          node-version: 26',
      ),
      [["does not take the read step's version"]],
    ],
  ])('names a setup-node step that %s', (_, text, wrong) => {
    expect(wrongIn(text)).toEqual(wrong);
  });

  it('accepts a named setup-node step right after the read step, with a comment between', () => {
    expect(
      wrongIn(
        steps(
          '      # The exact Node (#143).',
          ...READ,
          '      - name: Node',
          `        uses: actions/setup-node@${SHA}`,
          '        with:',
          '          node-version: ${{ steps.node.outputs.version }}',
          "          cache: 'npm'",
        ),
      ),
    ).toEqual([[]]);
  });

  // Playwright's image has no Node 26, so setup-node takes the copy this step restores (shyden-labs/ShyTalk#667).
  const KEEP = [
    '      - name: Keep Node in the cache',
    '        uses: actions/cache@v6.1.0',
    '        timeout-minutes: 3',
    '        with:',
    '          path: /__t/node',
    '          key: node-tool-${{ steps.node.outputs.version }}-x64',
  ];

  it('accepts the Node cache step between the read step and setup-node', () => {
    expect(wrongIn(steps(...READ, ...KEEP, ...SETUP))).toEqual([[]]);
  });

  it.each([
    [
      'whose key leaves the version out',
      steps(...READ, ...KEEP.map((l) => l.replace('${{ steps.node.outputs.version }}', '26')), ...SETUP),
    ],
    ['that keeps another folder', steps(...READ, ...KEEP.map((l) => l.replace('/__t/node', '/usr/local')), ...SETUP)],
    ['with no read step before it', steps(...KEEP, ...SETUP)],
  ])('names a setup-node step after a Node cache step %s', (_, text) => {
    expect(wrongIn(text)).toEqual([['does not follow the read step']]);
  });

  // No version is written here: a second copy would turn every Dependabot pull request red until edited by hand (reference-supply-chain.md, 2026-10-30).
  it('reads an exact Node 26 from the one file Dependabot bumps, whatever patch Dependabot moved it to', () => {
    const pin = nodePin(readFileSync('docker/node/Dockerfile', 'utf8'));
    // A refused file prints `wrong: <its reason>` here, with no branch left unrun on a valid file.
    expect(
      Object.entries(pin)
        .map(([key, value]) => `${key}: ${value}`)
        .join('\n'),
    ).toMatch(/^version: 26\.\d+\.\d+$/);
  });

  it.each([
    ['a bare major', 'FROM node:26\nUSER node\n', 'FROM node:26 is not FROM node:26.<minor>.<patch>'],
    ['a major and minor', 'FROM node:26.12\nUSER node\n', 'FROM node:26.12 is not FROM node:26.<minor>.<patch>'],
    ['lts', 'FROM node:lts\nUSER node\n', 'FROM node:lts is not FROM node:26.<minor>.<patch>'],
    ['latest', 'FROM node:latest\nUSER node\n', 'FROM node:latest is not FROM node:26.<minor>.<patch>'],
    ['a digest', 'FROM node@sha256:abc\nUSER node\n', 'FROM node@sha256:abc is not FROM node:26.<minor>.<patch>'],
    ['another image', 'FROM nodejs:26.12.1\nUSER node\n', 'FROM nodejs:26.12.1 is not FROM node:26.<minor>.<patch>'],
    ['a suffixed tag', 'FROM node:26.12.1-alpine\nUSER node\n', 'FROM node:26.12.1-alpine is not FROM node:26.<minor>.<patch>'],
    ['another major', 'FROM node:27.0.0\nUSER node\n', 'FROM node:27.0.0 is not FROM node:26.<minor>.<patch>'],
    // #650: 26.15.0 is a Node security release (nodejs.org/dist/index.json, 2026-12-07), so nothing older is pinned.
    ['the pin before the 26.15.0 security release', 'FROM node:26.13.1\nUSER node\n', 'FROM node:26.13.1 is below 26.15.0'],
    ['the last release before 26.15.0', 'FROM node:26.14.0\nUSER node\n', 'FROM node:26.14.0 is below 26.15.0'],
    ['a single-digit minor', 'FROM node:26.2.9\nUSER node\n', 'FROM node:26.2.9 is below 26.15.0'],
    ['two FROM lines', 'FROM node:26.12.1\nFROM node:26.13.0\nUSER node\n', 'holds 3 lines, not two'],
    ['no USER line', 'FROM node:26.12.1\n', 'holds 1 lines, not two'],
    ['a root user', 'FROM node:26.12.1\nUSER root\n', 'USER root is not USER node'],
    ['nothing', '', 'holds 0 lines, not two'],
  ])('refuses a Dockerfile holding %s', (_, text, wrong) => {
    expect(nodePin(text)).toEqual({ wrong });
  });

  it('accepts a pin with no final newline', () => {
    expect(nodePin('FROM node:26.15.0\nUSER node')).toEqual({ version: '26.15.0' });
  });

  it('has Dependabot bump the Dockerfile within major 26', () => {
    expect(configBody()).toContain(
      [
        "  - package-ecosystem: 'docker'",
        "    directory: '/docker/node'",
        '    schedule:',
        "      interval: 'weekly'",
        '    cooldown:',
        '      default-days: 7',
        '    ignore:',
        "      - dependency-name: 'node'",
        '        update-types:',
        "          - 'version-update:semver-major'",
      ].join('\n'),
    );
  });

  interface Manifest {
    engines?: unknown;
    devDependencies?: Record<string, string>;
    allowScripts?: Record<string, boolean>;
  }
  const manifest = (): Manifest => JSON.parse(readFileSync('package.json', 'utf8')) as Manifest;
  const lockRoot = (): Manifest | undefined =>
    (JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages?: Record<string, Manifest> }).packages?.[''];

  // The lockfile keeps its own copy, and npm ci never checks the two agree.
  it('engines.node allows exactly 24.16+ within 24, or 26.3 and later, in package.json and its lockfile', () => {
    expect([manifest().engines, lockRoot()?.engines]).toEqual([{ node: '^24.16.0 || >=26.3.0' }, { node: '^24.16.0 || >=26.3.0' }]);
  });

  it('@types/node is pinned exactly within major 26', () => {
    expect(manifest().devDependencies?.['@types/node']).toMatch(/^26\.\d+\.\d+$/);
  });

  // npm 11 skips every dependency install script that allowScripts does not name, and warns about it. The only
  // install script fsevents has is the `node-gyp rebuild` npm adds for a package published with a binding.gyp,
  // but its tarball ships no binding.gyp, only a prebuilt universal fsevents.node that loads without it (shyden-labs/repo-template#70).
  // esbuild's and workerd's (wrangler's) postinstalls only check the platform binary npm already installed;
  // `wrangler deploy --dry-run` bundles without them (plan 2 Task E2, measured pass 4; shyden-labs/ShyTalk#31).
  it("allowScripts denies fsevents, esbuild, workerd and Scarf's install analytics, and approves nothing", () => {
    expect(manifest().allowScripts).toEqual({ fsevents: false, esbuild: false, workerd: false, '@scarf/scarf': false });
  });

  // An allow-scripts line in .npmrc approves packages past allowScripts, so the file is pinned whole.
  it('.npmrc holds engine-strict alone, so nothing approves an install script past allowScripts', () => {
    expect(readFileSync('.npmrc', 'utf8')).toBe('engine-strict=true\n');
  });

  // The lockfile says which packages carry install scripts: one missing from allowScripts is the warning on
  // the next `npm ci`, and an entry naming no such package is stale.
  it('allowScripts decides every lockfile package with an install script, and only those', () => {
    const packages = (JSON.parse(readFileSync('package-lock.json', 'utf8')) as { packages: Record<string, { hasInstallScript?: boolean }> })
      .packages;
    const withScripts = Object.entries(packages)
      .filter(([, entry]) => entry.hasInstallScript === true)
      .map(([path]) => path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length));
    expect([withScripts.sort(), Object.keys({ ...manifest().allowScripts }).sort()]).toEqual([
      ['@scarf/scarf', 'esbuild', 'fsevents', 'workerd'],
      ['@scarf/scarf', 'esbuild', 'fsevents', 'workerd'],
    ]);
  });
});
