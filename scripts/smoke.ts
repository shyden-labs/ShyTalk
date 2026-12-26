/**
 * The after-deploy smoke (issue shyden-labs/repo-template#243; Shyden 2026-11-30: "the smoke
 * test happens after the deploy is completed to ensure that it is healthy"):
 *
 *   SMOKE_ADDRESS=https://dev.example.com SMOKE_DEV_DOOR=true node scripts/smoke.ts
 *
 * Runs the few fast checks the project declares in smoke-checks.json (or the file named
 * by SMOKE_CHECKS) against the address just deployed, all at once under one time ceiling,
 * with no retry, and fails naming each check that broke and what it got. Nothing before a
 * merge runs it: .github/workflows/smoke.yml runs it after each deploy.
 *
 * Behind a DEV door (SMOKE_DEV_DOOR=true) it holds the machine pass scripts/smoke-pass.ts minted
 * (`DEV_PASS`), and sends it to that host alone: `X-Dev-Pass` on each request, which follows
 * no redirect, and a host-only `__Host-devpass` cookie in the browser. It never prints it.
 */
import { readFileSync } from 'node:fs';
import { runIfEntry } from './cli.ts';
import { openChromium } from './smoke-browser.ts';
import { addressOf, behindDevDoor, failure } from './smoke-pass.ts';

/** A page answers 200 and holds its marker. */
export interface PageCheck {
  kind: 'page';
  name: string;
  path: string;
  marker: string;
}

/** The sign-in page answers 200, holds its marker and a form. */
export interface SigninCheck {
  kind: 'signin';
  name: string;
  path: string;
  marker: string;
}

/** In a real browser, the element with this role and accessible name reaches its ready text. */
export interface RoleReadyCheck {
  kind: 'ready';
  name: string;
  path: string;
  role: string;
  label: string;
  text: string;
}

/**
 * In a real browser, an element matching this CSS selector is attached: the form for another
 * product's embedded piece, whose data-state stays the same in every language
 * (shyden-labs/repo-template#246).
 */
export interface SelectorReadyCheck {
  kind: 'ready';
  name: string;
  path: string;
  selector: string;
}

export type ReadyCheck = RoleReadyCheck | SelectorReadyCheck;

/**
 * In a real browser, in light and in dark mode, an element matching this CSS selector is attached (another product's
 * piece has drawn its view), the field matching `filled`, when given, holds a value (Turnstile's token, once its
 * check answers), and the page fires no Content Security Policy violation (shyden-labs/ShyTalk#700).
 */
export interface DrawnCheck {
  kind: 'drawn';
  name: string;
  path: string;
  selector: string;
  filled?: string;
}

/** What went wrong in one colour scheme: nothing, when the piece drew, its field filled and no policy was broken. */
export interface DrawnResult {
  scheme: 'light' | 'dark';
  problems: string[];
}

export type Check = PageCheck | SigninCheck | ReadyCheck | DrawnCheck;

export interface Plan {
  ceilingSeconds: number;
  checks: Check[];
}

export interface Browser {
  ready(url: URL, check: ReadyCheck, timeoutMs: number): Promise<{ ok: boolean; got: string }>;
  drawn(url: URL, check: DrawnCheck, timeoutMs: number): Promise<DrawnResult[]>;
  close(): Promise<void>;
}

export interface Deps {
  fetch: typeof fetch;
  openBrowser: (pass: { host: string; value: string } | undefined) => Promise<Browser>;
  now: () => number;
  log: (line: string) => void;
  readFile: (file: string) => string;
}

const KIND_FIELDS: Readonly<Record<Check['kind'], readonly string[]>> = {
  page: ['marker'],
  signin: ['marker'],
  ready: ['role', 'label', 'text'],
  drawn: ['selector'],
};

/** A ready check takes one form: a selector, or role, label and text (shyden-labs/repo-template#246). */
function readyFormErrors(check: Record<string, unknown>, where: string): string[] | undefined {
  const roleForm = KIND_FIELDS.ready.some((field) => field in check);
  if (!('selector' in check)) return roleForm ? undefined : [`${where}: a ready check needs selector, or role, label and text`];
  if (roleForm) return [`${where}: a ready check takes selector, or role, label and text, not both`];
  return isText(check.selector) ? [] : [`${where}: selector must be a non-empty string`];
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function checkErrors(check: unknown, where: string, names: Set<string>): string[] {
  if (!isRecord(check) || !(typeof check.kind === 'string' && check.kind in KIND_FIELDS)) {
    return [`${where}: kind must be page, signin, ready or drawn`];
  }
  const errors: string[] = [];
  if (!isText(check.name)) errors.push(`${where}: name must be a non-empty string`);
  else if (names.has(check.name)) errors.push(`${where}: name "${check.name}" is used twice`);
  else names.add(check.name);
  if (typeof check.path !== 'string' || !/^\/(?!\/)/.test(check.path)) errors.push(`${where}: path must start with one /`);
  const readyForm = check.kind === 'ready' ? readyFormErrors(check, where) : undefined;
  if (readyForm !== undefined) return [...errors, ...readyForm];
  for (const field of KIND_FIELDS[check.kind as Check['kind']]) {
    if (!isText(check[field])) errors.push(`${where}: ${field} must be a non-empty string`);
  }
  if (check.kind === 'drawn' && 'filled' in check && !isText(check.filled)) {
    errors.push(`${where}: filled, when given, must be a non-empty string`);
  }
  return errors;
}

/** The project's checks, or each reason the file is refused. */
export function parsePlan(text: string, file: string): Plan | string[] {
  let plan: unknown;
  try {
    plan = JSON.parse(text);
  } catch {
    return [`${file} is not JSON`];
  }
  if (!isRecord(plan)) return [`${file} must hold an object with ceilingSeconds and checks`];
  const { ceilingSeconds, checks } = plan;
  if (typeof ceilingSeconds !== 'number' || !Number.isInteger(ceilingSeconds) || ceilingSeconds < 1 || ceilingSeconds > 300) {
    return [`${file}: ceilingSeconds must be a whole number of seconds from 1 to 300`];
  }
  if (!Array.isArray(checks) || checks.length === 0) {
    return [`${file} declares no checks: list the few fast checks that prove this deploy healthy (README, "After each deploy")`];
  }
  const names = new Set<string>();
  const errors = checks.flatMap((check, index) => checkErrors(check, `${file} check ${index + 1}`, names));
  return errors.length > 0 ? errors : { ceilingSeconds, checks: checks as Check[] };
}

/** The start of a page, on one line, for a failure to quote. */
const opening = (body: string) => body.replaceAll(/\s+/g, ' ').trim().slice(0, 120);

/** Fetch, Playwright and the scripts here reject only with Errors. */
const reason = (error: unknown) => (error as Error).message;

async function httpCheck(
  check: PageCheck | SigninCheck,
  url: URL,
  pass: string | undefined,
  signal: AbortSignal,
  deps: Deps,
): Promise<string | undefined> {
  // A path starts with one `/` (parsePlan), so the URL is always the deployed host, and no redirect is followed.
  const headers = new Headers(pass === undefined ? {} : { 'X-Dev-Pass': pass });
  let answer: Response;
  try {
    answer = await deps.fetch(url, { headers, redirect: 'manual', signal });
  } catch (error) {
    return `${check.name}: no answer from ${url.href} (${reason(error)})`;
  }
  if (answer.status !== 200) return `${check.name}: expected 200 from ${url.href}, got ${answer.status}`;
  const body = await answer.text();
  if (!body.includes(check.marker)) return `${check.name}: ${url.href} did not hold "${check.marker}"; it began "${opening(body)}"`;
  if (check.kind === 'signin' && !/<form[\s>]/i.test(body)) return `${check.name}: ${url.href} held no sign-in form`;
  return undefined;
}

async function readyCheck(check: ReadyCheck, url: URL, browser: Promise<Browser>, timeoutMs: number): Promise<string | undefined> {
  let opened: Browser;
  try {
    opened = await browser;
  } catch (error) {
    return `${check.name}: the browser did not start (${reason(error)})`;
  }
  let result: { ok: boolean; got: string };
  try {
    result = await opened.ready(url, check, timeoutMs);
  } catch (error) {
    return `${check.name}: ${url.href} did not load in the browser (${reason(error)})`;
  }
  if (result.ok) return undefined;
  return 'selector' in check
    ? `${check.name}: nothing on ${url.href} matched ${check.selector}; ${result.got}`
    : `${check.name}: the ${check.role} "${check.label}" on ${url.href} never read "${check.text}"; it read "${result.got}"`;
}

async function drawnCheck(check: DrawnCheck, url: URL, browser: Promise<Browser>, timeoutMs: number): Promise<string[]> {
  let opened: Browser;
  try {
    opened = await browser;
  } catch (error) {
    return [`${check.name}: the browser did not start (${reason(error)})`];
  }
  let results: DrawnResult[];
  try {
    results = await opened.drawn(url, check, timeoutMs);
  } catch (error) {
    return [`${check.name}: ${url.href} did not load in the browser (${reason(error)})`];
  }
  return results.flatMap(({ scheme, problems }) => problems.map((problem) => `${check.name} (${scheme}) on ${url.href}: ${problem}`));
}

/** The browser gives up this long before the ceiling, so a ready check that never comes names what it read. */
const BROWSER_MARGIN_MS = 2_000;

/**
 * Runs every check at once and returns each failure. One ceiling covers them all: a check
 * still running when it passes fails, and its request is aborted. Nothing is retried.
 */
export async function runChecks(plan: Plan, target: { address: URL; pass?: string | undefined }, deps: Deps): Promise<string[]> {
  const ceilingMs = plan.ceilingSeconds * 1000;
  const deadline = deps.now() + ceilingMs;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ceiling = new Promise<'ceiling'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort(new Error(`the ${plan.ceilingSeconds} s ceiling passed`));
      resolve('ceiling');
    }, ceilingMs);
  });
  const needsBrowser = plan.checks.some((check) => check.kind === 'ready' || check.kind === 'drawn');
  const passFor = target.pass === undefined ? undefined : { host: target.address.host, value: target.pass };
  const browser = needsBrowser ? deps.openBrowser(passFor) : undefined;
  // A browser that fails to start is named by each ready check, not thrown here.
  browser?.catch(() => undefined);
  const browserTime = () => Math.max(1_000, deadline - deps.now() - BROWSER_MARGIN_MS);
  const run = async (check: Check): Promise<string[]> => {
    const url = new URL(check.path, target.address);
    if (check.kind === 'drawn') return drawnCheck(check, url, browser as Promise<Browser>, browserTime());
    const outcome =
      check.kind === 'ready'
        ? await readyCheck(check, url, browser as Promise<Browser>, browserTime())
        : await httpCheck(check, url, target.pass, controller.signal, deps);
    return outcome === undefined ? [] : [outcome];
  };
  try {
    const results = await Promise.all(
      plan.checks.map(async (check) => {
        const outcome = await Promise.race([run(check), ceiling]);
        return outcome === 'ceiling' ? [`${check.name}: no result within the ${plan.ceilingSeconds} s ceiling`] : outcome;
      }),
    );
    return results.flat();
  } finally {
    clearTimeout(timer);
    if (browser !== undefined)
      await browser.then(
        (opened) => opened.close(),
        () => undefined,
      );
  }
}

/** The real network, browser, clock, output and files. */
export const LIVE: Deps = {
  fetch: globalThis.fetch,
  openBrowser: openChromium,
  now: () => Date.now(),
  log: (line) => {
    console.log(line);
  },
  readFile: (file) => readFileSync(file, 'utf8'),
};

/** Each check's result printed, and 1 if any failed. */
export async function main(_args: string[], env: Record<string, string | undefined> = process.env, deps: Deps = LIVE): Promise<number> {
  let pass: string | undefined;
  const say = (line: string) => {
    deps.log(pass === undefined ? line : line.replaceAll(pass, '[the DEV pass]'));
  };
  const fail = (failures: string[]) => {
    for (const text of failures) say(failure(text));
    return 1;
  };
  const address = addressOf(env.SMOKE_ADDRESS);
  if (typeof address === 'string') return fail([address]);
  const file = env.SMOKE_CHECKS ?? 'smoke-checks.json';
  const plan = parsePlan(deps.readFile(file), file);
  if (Array.isArray(plan)) return fail(plan);
  if (behindDevDoor(env)) {
    if ((env.DEV_PASS ?? '') === '') {
      return fail([`${address.host} is a DEV door, but no DEV_PASS was minted: scripts/smoke-pass.ts runs first (docs/dev-pass.md)`]);
    }
    pass = env.DEV_PASS;
  }
  say(`Smoke checks on ${address.href}, ceiling ${plan.ceilingSeconds} s:`);
  const failures = await runChecks(plan, { address, pass }, deps);
  // A drawn check's failures name the colour scheme: `<name> (dark) on <url>: ...`.
  const failed = (name: string) => failures.some((failure) => failure.startsWith(`${name}: `) || failure.startsWith(`${name} (`));
  for (const check of plan.checks) if (!failed(check.name)) say(`ok: ${check.name}`);
  return failures.length > 0 ? fail(failures) : 0;
}

await runIfEntry(import.meta.url, main);
