/**
 * The real steps of the phone run (tests/phones/run.ts, shyden-labs/ShyTalk#112):
 * adb for the OnePlus, devicectl and Appium for the iPhone Air. Unit-tested
 * with each process, file and socket stood in (tests/unit/phone-devices-real.test.ts,
 * shyden-labs/ShyTalk#211); the phone run proves them on the phones.
 */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { promisify } from 'node:util';
import { IPHONE_CASES } from './iphone-cases.ts';
import { APPIUM_LOG, capabilities, WDA_LOCAL_PORT, type PhoneDeps } from './run.ts';
import { safariPage, type WebDriverCall } from './safari.ts';
import { machinePass } from '../../scripts/dev-pass/machine-pass.ts';

/** The Keychain account every ShyTalk secret on this Mac is kept under. */
const KEYCHAIN_ACCOUNT = 'shytalk';

const exec = promisify(execFile);

/** Where adb forwards Chrome's DevTools socket on the OnePlus. */
const DEVTOOLS_PORT = 9333;
const APPIUM_PORT = 4733;
const APPIUM = `http://127.0.0.1:${String(APPIUM_PORT)}`;
/** tests/end-to-end/oneplus.config.ts writes the OnePlus report here. */
export const ONEPLUS_REPORT = 'test-results/phone-oneplus.json';
/** tests/end-to-end/oneplus.config.ts's assertion counter writes here (shyden-labs/ShyTalk#180). */
export const ONEPLUS_COUNTS = 'test-results/phone-oneplus-assertions.json';

/** The OnePlus's checks per test, from the counter's file `text`. */
export function oneplusCounts(text: string): Record<string, number> {
  const counts = (JSON.parse(text) as Record<string, Record<string, number> | undefined>).oneplus;
  if (counts === undefined) throw new Error(`${ONEPLUS_COUNTS} holds no counts for the OnePlus`);
  return counts;
}

const DEVICES_FILE = 'test-results/devicectl-devices.json';
const APPS_FILE = 'test-results/devicectl-apps.json';
/** Every copy of this Mac's WebDriverAgent on the iPhone: Appium installs it as `<updatedWDABundleId>.xctrunner`. */
/** How long Chrome's DevTools gets to clear the test site's data. */
const CLEAR_SITE_MS = 10_000;
const WDA_BUNDLE = /^com\.shyden\.WebDriverAgentRunner(\.|$)/;

/** One DevTools answer: its call's id, and its result or error. */
interface DevtoolsReply {
  id?: number;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/**
 * Asks Chrome's DevTools to clear everything `origin` stored, and nothing else.
 * Chrome 158 on the OnePlus refuses `Storage.clearDataForOrigin` on the browser
 * socket (-32603) but accepts it on a tab's own session, so the call goes
 * through an open tab, attached and then let go (measured 2026-11-28,
 * shyden-labs/ShyTalk#396).
 */
async function clearOrigin(endpoint: string, origin: string): Promise<void> {
  const version = (await (await fetch(`${endpoint}/json/version`)).json()) as { webSocketDebuggerUrl: string };
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  const waiting = new Map<number, (reply: DevtoolsReply) => void>();
  let next = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Chrome did not clear ${origin} within ${String(CLEAR_SITE_MS / 1000)} s`));
      }, CLEAR_SITE_MS);
      const fail = (error: Error) => {
        clearTimeout(timer);
        reject(error);
      };
      /** Sends one call and settles with its result; a DevTools error ends the clean-up, naming it. */
      const call = (method: string, params?: Record<string, unknown>, sessionId?: string) =>
        new Promise<Record<string, unknown> | undefined>((answered) => {
          next += 1;
          waiting.set(next, (reply) => {
            if (reply.error === undefined) answered(reply.result);
            else fail(new Error(`Chrome did not clear ${origin}: ${reply.error.message}`));
          });
          socket.send(JSON.stringify({ id: next, method, ...(params && { params }), ...(sessionId && { sessionId }) }));
        });
      socket.addEventListener('error', () => {
        fail(new Error(`Chrome's DevTools socket failed while clearing ${origin}`));
      });
      socket.addEventListener('message', (event) => {
        const reply = JSON.parse(String((event as MessageEvent).data)) as DevtoolsReply;
        // Only answers to this clean-up's calls count; events and other answers are passed over.
        const settle = reply.id === undefined ? undefined : waiting.get(reply.id);
        if (settle === undefined || reply.id === undefined) return;
        waiting.delete(reply.id);
        settle(reply);
      });
      socket.addEventListener('open', () => {
        void (async () => {
          const { targetInfos } = (await call('Target.getTargets')) as { targetInfos: { targetId: string; type: string }[] };
          const tab = targetInfos.find(({ type }) => type === 'page');
          if (tab === undefined) {
            fail(new Error(`Chrome has no open tab to clear ${origin} from`));
            return;
          }
          const { sessionId } = (await call('Target.attachToTarget', { targetId: tab.targetId, flatten: true })) as { sessionId: string };
          await call('Storage.clearDataForOrigin', { origin, storageTypes: 'all' }, sessionId);
          await call('Target.detachFromTarget', { sessionId });
          clearTimeout(timer);
          resolve();
        })().catch((error: unknown) => {
          // An answer shaped unlike Chrome's (no tab list, no session) fails at once, naming why.
          fail(new Error(`Chrome did not clear ${origin}: ${String(error)}`));
        });
      });
    });
  } finally {
    socket.close();
  }
}

/** The bundle ids of this Mac's WebDriverAgent on the iPhone, from devicectl's app list. */
async function wdaBundles(udid: string): Promise<string[]> {
  await mkdir('test-results', { recursive: true });
  await exec('xcrun', ['devicectl', 'device', 'info', 'apps', '--device', udid, '--json-output', APPS_FILE]);
  const list = JSON.parse(await readFile(APPS_FILE, 'utf8')) as { result: { apps: { bundleIdentifier: string }[] } };
  return list.result.apps.map(({ bundleIdentifier }) => bundleIdentifier).filter((id) => WDA_BUNDLE.test(id));
}
/** How long Appium gets to answer /status, and to exit once asked. */
const APPIUM_START_MS = 60_000;
const APPIUM_STOP_MS = 30_000;
const PORT_CEILING_MS = 30_000;
const PORT_EVERY_MS = 500;

interface DeviceList {
  result: {
    devices: {
      hardwareProperties: { udid: string; reality: string; deviceType: string; marketingName?: string };
      connectionProperties: { transportType?: string };
    }[];
  };
}

/**
 * The one iPhone connected by cable, from `devicectl list devices --json-output`.
 * A cable means a real phone: simulators report `sameMachine` (measured 2026-11-06).
 */
export function pickIphone(list: DeviceList): string {
  const iphones = list.result.devices.filter(
    ({ hardwareProperties: h, connectionProperties: c }) => h.deviceType === 'iPhone' && c.transportType === 'wired',
  );
  const [only] = iphones;
  if (only === undefined) throw new Error('no iPhone is connected by cable');
  if (iphones.length > 1) {
    throw new Error(
      `more than one iPhone is connected by cable: ${iphones.map(({ hardwareProperties: h }) => h.marketingName ?? h.udid).join(', ')}`,
    );
  }
  return only.hardwareProperties.udid;
}

/** Resolves with the child's exit code; rejects naming it if it outlasts `ms`. */
function exited(child: ChildProcess, name: string, ms?: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const timer =
      ms === undefined
        ? undefined
        : setTimeout(() => {
            reject(new Error(`${name} did not exit within ${String(ms / 1000)} s`));
          }, ms);
    child.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code ?? 1);
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(new Error(`${name} could not start: ${error.message}`));
    });
  });
}

const call: WebDriverCall = async (method, path, body) => {
  const response = await fetch(`${APPIUM}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const { value } = (await response.json()) as { value: { error?: string; message?: string } | null };
  if (value?.error !== undefined) throw new Error(`Appium ${method} ${path}: ${value.error}: ${String(value.message).slice(0, 500)}`);
  return value;
};

/** How a held port is looked at, while it is waited for. */
export interface PortWait {
  free(port: number): Promise<boolean>;
  /** Who holds the port, as lsof shows it; '' when it shows none. */
  holder(port: number): Promise<string>;
  now(): number;
  pause(ms: number): Promise<void>;
}

/**
 * Waits for a port to come free, looking every 500 ms, and fails after 30 s
 * naming it and its holder: a held port is waited for, never retried round
 * (shyden-labs/ShyTalk#224: run 5 found WebDriverAgent's still held).
 */
export async function waitForFreePort(port: number, d: PortWait): Promise<void> {
  const started = d.now();
  for (;;) {
    if (await d.free(port)) return;
    if (d.now() - started >= PORT_CEILING_MS) {
      const holder = (await d.holder(port)) || "a process lsof does not show to this user (root's, perhaps)";
      throw new Error(`port ${String(port)} is still held after ${String(PORT_CEILING_MS / 1000)} s, by ${holder}`);
    }
    await d.pause(PORT_EVERY_MS);
  }
}

/** Each listening command and pid in lsof's answer, once each. */
export function listenersIn(lsof: string): string {
  const seen = new Set<string>();
  for (const line of lsof.split('\n').slice(1)) {
    const [command, pid] = line.trim().split(/\s+/);
    if (command !== undefined && pid !== undefined) seen.add(`${command} (pid ${pid})`);
  }
  return [...seen].join(', ');
}

const realPortWait: PortWait = {
  // Held means something answers there, as Appium judges it; binding is no test, since a listener on
  // every address leaves 127.0.0.1 bindable on macOS (measured 2026-11-16).
  free: (port) =>
    new Promise((answer) => {
      const probe = connect(port, '127.0.0.1');
      probe.once('connect', () => {
        probe.destroy();
        answer(false);
      });
      probe.once('error', () => {
        answer(true);
      });
    }),
  holder: async (port) => {
    const { stdout } = await exec('lsof', ['-nP', `-iTCP:${String(port)}`, '-sTCP:LISTEN']).catch(() => ({ stdout: '' }));
    return listenersIn(stdout);
  },
  now: () => Date.now(),
  pause: (ms) => new Promise((done) => setTimeout(done, ms)),
};

/** Appium's arguments: warnings on the console, the full debug log in its file (shyden-labs/ShyTalk#221). */
export function appiumArgs(port: number): string[] {
  return ['--port', String(port), '--log-level', 'warn:debug', '--log', APPIUM_LOG];
}

export function realDeps(): PhoneDeps {
  let appium: ChildProcess | undefined;
  return {
    async mailboxPassword() {
      // Shyden stored it 2026-11-10; `-w` prints the password alone, which goes nowhere but this process's environment.
      const { stdout } = await exec('security', [
        'find-generic-password',
        '-s',
        'shytalk-test-mailbox',
        '-a',
        'shytalk-tests@shyden.co.uk',
        '-w',
      ]);
      return stdout.trim();
    },
    async devPass(host) {
      // DEV's door lets in only a DEV pass (shyden-labs/ShyTalk#314): the Mac swaps the Access service token kept in
      // its Keychain (set by scripts/dev-secret.ts) for a machine pass; it goes nowhere but this process's environment.
      const read = async (service: string): Promise<string> =>
        (await exec('security', ['find-generic-password', '-s', service, '-a', KEYCHAIN_ACCOUNT, '-w'])).stdout.trim();
      const id = await read('shytalk-ci-dev-access-client-id');
      const secret = await read('shytalk-ci-dev-access-client-secret');
      return machinePass(host, id, secret);
    },
    async devSecret(service) {
      // Copies of DEV's GitHub environment secrets, kept on this Mac only, set by scripts/dev-secret.ts
      // (shyden-labs/ShyTalk#379, #386).
      const { stdout } = await exec('security', ['find-generic-password', '-s', service, '-a', KEYCHAIN_ACCOUNT, '-w']);
      return stdout.trim();
    },
    async forward() {
      // An unfinished Playwright launch (another project's, on this shared phone) leaves a command-line file that
      // renames Chrome's DevTools socket; removing it and restarting Chrome as the debug app brings the usual socket
      // back (shyden-labs/ShyTalk#302, found in shyden-labs/playwright-devices#33).
      await exec('adb', ['shell', 'rm', '-f', '/data/local/tmp/chrome-command-line']);
      await exec('adb', ['shell', 'am', 'set-debug-app', '--persistent', 'com.android.chrome']);
      await exec('adb', ['shell', 'am', 'force-stop', 'com.android.chrome']);
      // Chrome opens its DevTools socket once it runs; about:blank starts it without a page of ours.
      await exec('adb', ['shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main', '-d', 'about:blank']);
      await exec('adb', ['forward', `tcp:${String(DEVTOOLS_PORT)}`, 'localabstract:chrome_devtools_remote']);
      return `http://127.0.0.1:${String(DEVTOOLS_PORT)}`;
    },
    async cleanOneplus(endpoint, origin) {
      try {
        await clearOrigin(endpoint, origin);
      } finally {
        // forward() made Chrome the persistent debug app; the phone goes back to having none.
        await exec('adb', ['shell', 'am', 'clear-debug-app']);
      }
    },
    async unforward() {
      await exec('adb', ['forward', '--remove', `tcp:${String(DEVTOOLS_PORT)}`]);
    },
    playwright(address, endpoint) {
      const child = spawn('npx', ['playwright', 'test', '-c', 'tests/end-to-end/oneplus.config.ts'], {
        stdio: 'inherit',
        env: { ...process.env, E2E_CDP_ENDPOINT: endpoint, PHONE_BASE_URL: address },
      });
      return exited(child, 'Playwright');
    },
    async readOneplusReport() {
      return JSON.parse(await readFile(ONEPLUS_REPORT, 'utf8')) as Awaited<ReturnType<PhoneDeps['readOneplusReport']>>;
    },
    async readOneplusCounts() {
      return oneplusCounts(await readFile(ONEPLUS_COUNTS, 'utf8'));
    },
    async iphoneUdid() {
      await mkdir('test-results', { recursive: true });
      await exec('xcrun', ['devicectl', 'list', 'devices', '--json-output', DEVICES_FILE]);
      return pickIphone(JSON.parse(await readFile(DEVICES_FILE, 'utf8')) as DeviceList);
    },
    async wdaInstalled(udid) {
      return (await wdaBundles(udid)).length > 0;
    },
    async removeWda(udid) {
      for (const bundle of await wdaBundles(udid))
        await exec('xcrun', ['devicectl', 'device', 'uninstall', 'app', '--device', udid, bundle]);
    },
    async startAppium() {
      // The last run's WebDriverAgent listener may still hold the iPhone's port (#224).
      await waitForFreePort(WDA_LOCAL_PORT, realPortWait);
      // Each run's log starts empty, so it holds this run alone.
      await rm(APPIUM_LOG, { force: true });
      const child = spawn('appium', appiumArgs(APPIUM_PORT), { stdio: 'inherit' });
      appium = child;
      let gone: Error | undefined;
      exited(child, 'Appium').then(
        (code) => {
          gone = new Error(`Appium exited ${String(code)} before it was ready`);
        },
        (error: unknown) => {
          gone = error as Error;
        },
      );
      const deadline = Date.now() + APPIUM_START_MS;
      for (;;) {
        if (gone !== undefined) throw gone;
        const ready = await fetch(`${APPIUM}/status`).then(
          async (r) => ((await r.json()) as { value?: { ready?: boolean } }).value?.ready === true,
          () => false,
        );
        if (ready) return;
        if (Date.now() > deadline) throw new Error(`Appium did not answer ${APPIUM}/status within ${String(APPIUM_START_MS / 1000)} s`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    },
    async openSession(udid) {
      const { sessionId } = (await call('POST', '/session', { capabilities: { alwaysMatch: capabilities(udid) } })) as {
        sessionId: string;
      };
      return sessionId;
    },
    page: (session, address) => safariPage(call, session, address),
    async closeSession(session) {
      await call('DELETE', `/session/${session}`);
    },
    async stopAppium() {
      if (appium === undefined || appium.exitCode !== null) return;
      const done = exited(appium, 'Appium', APPIUM_STOP_MS);
      appium.kill('SIGINT');
      await done;
      // Stopping Appium can leave WebDriverAgent's xcodebuild running on the iPhone (found 2026-11-06).
      const { stdout } = await exec('pgrep', ['-f', 'com.shyden.WebDriverAgentRunner']).catch(() => ({ stdout: '' }));
      for (const pid of stdout.split('\n').filter(Boolean)) process.kill(Number(pid), 'SIGTERM');
    },
    cases: IPHONE_CASES,
    print: (line) => {
      console.log(line);
    },
    onInterrupt(cleanUp) {
      // 130 is the shell's code for a run ended by Ctrl-C.
      const handler = (): void => {
        void cleanUp().finally(() => process.exit(130));
      };
      process.once('SIGINT', handler);
      return () => {
        process.off('SIGINT', handler);
      };
    },
  };
}
