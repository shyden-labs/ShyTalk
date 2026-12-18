/**
 * The phone run (shyden-labs/ShyTalk#112): the end-to-end suite on Chrome on the
 * OnePlus (Playwright over adb, tests/end-to-end/oneplus.config.ts) and its Appium
 * copy on Safari on the iPhone Air (tests/phones/iphone-cases.ts), both
 * against one deployed address (Shyden's choice 2026-11-06: TEST before each
 * release, DEV until TEST serves pages). It fails unless both phones ran the
 * CI browsers' total and every test passed, with nothing skipped.
 *
 * The steps that touch a phone or a process are `PhoneDeps`
 * (tests/phones/devices.ts gives the real ones), so the order and the
 * clean-up are unit-tested.
 */
import { MAC_DEV_SECRETS } from '../../scripts/dev-secrets.ts';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertionTotals, e2eTotals } from '../../scripts/e2e-totals.ts';
import { countingCheck } from './check.ts';
import { environmentAt, type WranglerOrigins } from '../../apps/web/src/preview.ts';
import type { IphoneCase, SafariPage } from './iphone-cases.ts';

/** The Worker's settings, whose `SITE_ORIGIN` names each environment's address. */
const WRANGLER = fileURLToPath(new URL('../../workers/web/wrangler.json', import.meta.url));

/** One case's result: a failed case always carries its reason. */
export type CaseResult = {
  title: string;
  /** The checks the case ran, failed ones too (shyden-labs/ShyTalk#180 AC7). */
  assertions: number;
} & ({ status: 'expected' } | { status: 'unexpected'; error: string });

interface Report {
  suites: { title: string; specs: { title: string; tests: { projectName: string; status: string }[] }[] }[];
}

export interface PhoneDeps {
  /** The test mailbox's password, from this Mac's Keychain (service shytalk-test-mailbox). */
  mailboxPassword(): Promise<string>;
  /** A DEV machine pass for `host`, minted from the Access service token in this Mac's Keychain (shyden-labs/ShyTalk#314). */
  devPass(host: string): Promise<string>;
  /** One of DEV's own secrets, from this Mac's Keychain by its service name (shyden-labs/ShyTalk#379, #386). */
  devSecret(service: string): Promise<string>;
  /** Forwards Chrome's DevTools socket on the OnePlus; answers the endpoint. */
  forward(): Promise<string>;
  /**
   * Clears what the run left in Chrome on the OnePlus: the test site's own data (`origin` alone, never another
   * site's) and Chrome's debug-app flag (shyden-labs/ShyTalk#395).
   */
  cleanOneplus(endpoint: string, origin: string): Promise<void>;
  unforward(): Promise<void>;
  /** Runs the Playwright suite on the OnePlus; answers its exit code. */
  playwright(address: string, endpoint: string): Promise<number>;
  readOneplusReport(): Promise<Report>;
  /** The checks each test ran on the OnePlus, from tests/end-to-end/assertion-counts.ts. */
  readOneplusCounts(): Promise<Record<string, number>>;
  iphoneUdid(): Promise<string>;
  /** Whether this Mac's WebDriverAgent is on the iPhone before the run, so the run removes only one it installed. */
  wdaInstalled(udid: string): Promise<boolean>;
  removeWda(udid: string): Promise<void>;
  startAppium(): Promise<void>;
  openSession(udid: string): Promise<string>;
  page(session: string, address: string): SafariPage;
  closeSession(session: string): Promise<void>;
  stopAppium(): Promise<void>;
  cases: IphoneCase[];
  print(line: string): void;
  /** Runs `cleanUp` on Ctrl-C, before the process ends; answers the function that stops listening. */
  onInterrupt(cleanUp: () => Promise<void>): () => void;
}

/**
 * What the run must undo, each step taken at most once and the latest first: by the run's own `finally` on pass and
 * failure, or by Ctrl-C (shyden-labs/ShyTalk#395). A step that fails is printed and the rest still run.
 */
function cleanUps(print: (line: string) => void) {
  type Step = { name: string; undo: () => Promise<void> };
  const steps: Step[] = [];
  const failed: string[] = [];
  const take = async (step: Step): Promise<void> => {
    // Ctrl-C and the run's own finally may reach the same step: the first takes it, the other finds it gone.
    const at = steps.indexOf(step);
    if (at === -1) return;
    steps.splice(at, 1);
    try {
      await step.undo();
    } catch (error) {
      const line = `clean-up: ${error instanceof Error ? error.message : String(error)}`;
      failed.push(line);
      print(`phone-e2e: ${line}`);
    }
  };
  return {
    failed,
    add(name: string, undo: () => Promise<void>): void {
      steps.push({ name, undo });
    },
    /** Takes the steps from `name` on: the newest first, down to and including `name`. */
    async upTo(name: string): Promise<void> {
      const at = steps.findIndex((step) => step.name === name);
      // Ctrl-C may already have taken it, and every step after it.
      if (at === -1) return;
      for (const step of steps.slice(at).reverse()) await take(step);
    },
    async all(): Promise<void> {
      for (const step of [...steps].reverse()) await take(step);
    },
  };
}

export const PHONES = ['oneplus', 'iphone-air'] as const;

/**
 * DEV's secrets the phones sign deliveries with, each given as the variable tests/end-to-end/targets.ts reads: the live
 * roadmap's board delivery and the ShyDesk suspension of the sign-in journey (shyden-labs/ShyTalk#379). The list is
 * the one scripts/dev-secret.ts sets them from, so the two never disagree (shyden-labs/ShyTalk#386).
 */
export const DEV_SECRETS = MAC_DEV_SECRETS;

/** Sets each of DEV's secrets the end-to-end tests read from the Keychain, or fails naming every one missing, never a value. */
async function giveDevSecrets(d: PhoneDeps): Promise<void> {
  const missing: string[] = [];
  for (const { keychain, e2e } of DEV_SECRETS) {
    if (e2e === undefined) continue;
    try {
      process.env[e2e] = await d.devSecret(keychain);
    } catch {
      missing.push(`${keychain} (${e2e})`);
    }
  }
  if (missing.length > 0) throw new Error(`DEV's secrets are missing from this Mac's Keychain: ${missing.join(', ')}`);
}

/** Appium's full log, at debug level, for each run: the console keeps only its warnings (shyden-labs/ShyTalk#221). */
export const APPIUM_LOG = 'test-results/appium.log';

/** Every case in order, each counting its own checks, a failure recorded with its reason and the run carried on. */
export async function runCases(cases: IphoneCase[], page: SafariPage): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const { title, run } of cases) {
    const check = countingCheck();
    try {
      await page.freshStart();
      await run(page, check);
      results.push({ title, status: 'expected', assertions: check.count });
    } catch (error) {
      results.push({ title, status: 'unexpected', error: error instanceof Error ? error.message : String(error), assertions: check.count });
    }
  }
  return results;
}

/**
 * Both phones' totals against the CI browsers' `expected`, every failed test on either, named, and each test's checks
 * on both phones, which must be equal (shyden-labs/ShyTalk#180 AC7).
 */
export function phoneVerdict(
  oneplus: Report,
  oneplusCounts: Record<string, number>,
  iphone: CaseResult[],
  expected: number,
): { lines: string[]; errors: string[] } {
  const report: Report = {
    suites: [
      ...oneplus.suites,
      { title: 'iphone-cases', specs: iphone.map(({ title, status }) => ({ title, tests: [{ projectName: 'iphone-air', status }] })) },
    ],
  };
  const { lines, errors } = e2eTotals(report, PHONES, expected);
  const counts = assertionTotals(
    { oneplus: oneplusCounts, 'iphone-air': Object.fromEntries(iphone.map(({ title, assertions }) => [title, assertions])) },
    PHONES,
  );
  lines.push(...counts.lines);
  errors.push(...counts.errors);
  for (const suite of oneplus.suites) {
    for (const { title, tests } of suite.specs) {
      if (tests.some(({ status }) => status === 'unexpected' || status === 'flaky')) errors.push(`oneplus failed "${title}"`);
    }
  }
  for (const result of iphone) if (result.status === 'unexpected') errors.push(`iphone-air failed "${result.title}": ${result.error}`);
  return { lines, errors };
}

/**
 * The real iPhone's local WebDriverAgent port: a simulator's WebDriverAgent takes the Mac's 8100, which
 * refused the iPhone's session on 2026-11-16 (shyden-labs/ShyTalk#224).
 */
export const WDA_LOCAL_PORT = 8199;

/** Safari on that iPhone, WebDriverAgent signed by this Mac's Apple Development identity (measured 2026-11-06). */
export function capabilities(udid: string): Record<string, unknown> {
  return {
    platformName: 'iOS',
    browserName: 'Safari',
    'appium:automationName': 'XCUITest',
    'appium:udid': udid,
    'appium:xcodeOrgId': '2YV2Y2GFD3',
    'appium:xcodeSigningId': 'Apple Development',
    'appium:updatedWDABundleId': 'com.shyden.WebDriverAgentRunner',
    'appium:showSafariConsoleLog': true,
    'appium:showSafariNetworkLog': true,
    // A press is a real tap on the screen, never a script's click (global rule 2026-10-31).
    'appium:nativeWebTap': true,
    'appium:wdaLaunchTimeout': 240_000,
    'appium:wdaLocalPort': WDA_LOCAL_PORT,
    'appium:newCommandTimeout': 120,
  };
}

export async function runPhones(address: string, d: PhoneDeps): Promise<number> {
  if (!address.startsWith('https://')) {
    d.print(`phone-e2e: the address must start with https://, not ${address}`);
    return 1;
  }
  // The iPhone's cases and the OnePlus's Playwright check each preview's addresses on the origin the deployed site
  // was built for (shyden-labs/ShyTalk#198).
  let environment: string;
  try {
    environment = environmentAt(address, JSON.parse(readFileSync(WRANGLER, 'utf8')) as WranglerOrigins);
    process.env.SITE_ENVIRONMENT = environment;
  } catch (error) {
    d.print(`phone-e2e: ${(error as Error).message}`);
    return 1;
  }
  const errors: string[] = [];
  let appiumStarted = false;
  const origin = new URL(address).origin;
  const undo = cleanUps((line) => {
    d.print(line);
  });
  let stopListening = (): void => undefined;
  try {
    // Both phones' closed-testing journey reads its mail from the real test mailbox (shyden-labs/ShyTalk#150):
    // the OnePlus's Playwright inherits this environment, and the iPhone's cases run in this process.
    process.env.TEST_MAILBOX_PASSWORD = await d.mailboxPassword();
    // DEV's door lets in only a DEV pass (shyden-labs/ShyTalk#314): both phones' runs send a machine pass minted for
    // the address's own host. TEST and production have no DEV door, so they get none.
    if (environment === 'dev') process.env.E2E_DEV_PASS = await d.devPass(new URL(address).host);
    // On DEV the phones sign a board delivery and a ShyDesk suspension with DEV's own secrets (shyden-labs/ShyTalk#379).
    if (environment === 'dev') await giveDevSecrets(d);
    // From the first step that touches a phone, Ctrl-C undoes what the run has done so far.
    const stop = d.onInterrupt(() => undo.all());
    stopListening = () => {
      stopListening = () => undefined;
      stop();
    };
    const endpoint = await d.forward();
    undo.add('forward', () => d.unforward());
    undo.add('chrome', () => d.cleanOneplus(endpoint, origin));
    let code: number;
    try {
      code = await d.playwright(address, endpoint);
    } finally {
      await undo.upTo('forward');
    }
    if (code !== 0) errors.push(`Playwright exited ${String(code)} on the OnePlus`);
    const oneplus = await d.readOneplusReport();
    const oneplusCounts = await d.readOneplusCounts();
    const udid = await d.iphoneUdid();
    if (!(await d.wdaInstalled(udid))) undo.add('wda', () => d.removeWda(udid));
    let iphone: CaseResult[];
    try {
      undo.add('appium', () => d.stopAppium());
      await d.startAppium();
      appiumStarted = true;
      d.print(`phone-e2e: Appium's full log: ${APPIUM_LOG}`);
      const session = await d.openSession(udid);
      undo.add('session', () => d.closeSession(session));
      const safari = d.page(session, address);
      undo.add('safari', () => safari.clearSite());
      iphone = await runCases(d.cases, safari);
    } finally {
      await undo.all();
      stopListening();
    }
    for (const result of iphone)
      d.print(result.status === 'expected' ? `iphone-air: ${result.title} passed` : `iphone-air: ${result.title} FAILED: ${result.error}`);
    const verdict = phoneVerdict(oneplus, oneplusCounts, iphone, d.cases.length);
    for (const line of verdict.lines) d.print(line);
    errors.push(...verdict.errors);
    // The iPhone's reason is Appium's last word; its full log holds what led there.
    if (iphone.some(({ status }) => status !== 'expected')) errors.push(`the iPhone's failures in Appium's full log: ${APPIUM_LOG}`);
  } catch (error) {
    await undo.all();
    stopListening();
    d.print(`phone-e2e: ${(error as Error).message}${appiumStarted ? ` (Appium's full log: ${APPIUM_LOG})` : ''}`);
    return 1;
  }
  stopListening();
  errors.push(...undo.failed);
  for (const error of errors) d.print(`phone-e2e: ${error}`);
  return errors.length === 0 ? 0 : 1;
}
