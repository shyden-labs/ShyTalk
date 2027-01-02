/**
 * The CI end-to-end suite of the site (plan 3 Task 1, shyden-labs/ShyTalk#51 AC4): the
 * built pages (`npm run build:web`) served by the real web Worker under
 * `wrangler dev` as DEV, so every request passes the real door. CI only: the
 * laptop runs unit tests, types, lint and format. Typed against the DOM
 * (tests/end-to-end/tsconfig.json), which Playwright's own types need.
 */
import { defineConfig } from '@playwright/test';
import { desktopProjects } from '@shyden-labs/playwright-devices/desktop';
import { createCipheriv, createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DOOR_SECRET_HEADER } from '../../packages/environment/index.ts';
import {
  GITHUB_STAND_IN_PORT,
  MAIL_STAND_IN_PORT,
  E2E_TARGETS,
  e2eAccount,
  e2eAuthenticatorKey,
  roadmapWebhookSecret,
  shydeskCallbackSecret,
} from './targets.ts';
import { E2E_RUN_LIMIT_MINUTES } from './run-limit.ts';

const PORT = 8787;
/**
 * Served over https, as every real environment is: DEV's https SITE_ORIGIN makes
 * Better Auth's session cookie `Secure`, which Playwright's WebKit refuses over
 * plain http even on 127.0.0.1 (shyden-labs/ShyTalk#134). wrangler makes its
 * own self-signed certificate, so the browsers and the readiness check ignore
 * certificate errors.
 */
const SITE = `https://127.0.0.1:${String(PORT)}`;

/** wrangler runs from the repository root, where its config paths start. */
const ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** A fresh secret per run, from CI; without one the door refuses everything, so fail first, naming it. */
const secret = process.env.E2E_DOOR_SECRET ?? '';
if (secret === '') throw new Error('E2E_DOOR_SECRET is unset: the end-to-end suite needs a door secret to send and to configure');

/**
 * The site answers 503 until its `DB` marks this environment (plan 4 Task 2,
 * shyden-labs/ShyTalk#75), so the end-to-end suite readies its local database as
 * deploy-dev readies dev's: migrations, then the marker. One local state
 * folder for all three commands; the marker write is idempotent.
 */
const LOCAL_D1 = `--config workers/web/wrangler.json --env dev --local --persist-to .wrangler/e2e-state`;
const MARKER_SQL =
  "CREATE TABLE IF NOT EXISTS environment_marker (name TEXT NOT NULL); INSERT INTO environment_marker (name) SELECT 'dev' WHERE NOT EXISTS (SELECT 1 FROM environment_marker);";

/** The authenticator app's sealing key for this run (shyden-labs/ShyTalk#134): the Worker's, and the seeded accounts'. */
const TOTP_KEY = randomBytes(32).toString('hex');

/**
 * `secret` sealed under the run's TOTP_KEY as the Worker seals it (workers/web/src/app/totp.ts `encryptSecret`): AES-GCM
 * under the key's SHA-256, base64 of a fresh 12-byte nonce, the ciphertext and its 16-byte tag. Here in Node's own
 * crypto, so the config stays synchronous.
 */
function sealed(secret: Uint8Array): string {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', createHash('sha256').update(TOTP_KEY).digest(), nonce);
  return Buffer.concat([nonce, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString('base64');
}

/**
 * The staff pages' accounts (shyden-labs/ShyTalk#692 AC1): for each browser a staff account and a member who is not
 * staff, each with a live authenticator whose key the tests make from the door secret (tests/end-to-end/targets.ts).
 * Seeded once the migrations have run, and again harmlessly on a reused state folder; only the staff ids are staff.
 */
const ACCOUNTS = E2E_TARGETS.flatMap((browser) => [e2eAccount('staff', browser), e2eAccount('member', browser)]);
const SEED_SQL = ACCOUNTS.map(
  ({ id, email }) =>
    `INSERT OR IGNORE INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES ('${id}', '${id}', '${email}', 1, '2026-12-26T00:00:00.000Z', '2026-12-26T00:00:00.000Z'); ` +
    `INSERT INTO sign_in_method (user_id, kind, secret_enc, last_step, created_at) VALUES ('${id}', 'totp', '${sealed(e2eAuthenticatorKey(secret, id))}', 0, 0) ON CONFLICT (user_id, kind) DO UPDATE SET secret_enc = excluded.secret_enc, last_step = 0;`,
).join(' ');
const STAFF_VARS = `--var STAFF_ADMINS:${E2E_TARGETS.map((browser) => e2eAccount('staff', browser).id).join(',')}`;

/**
 * The sender signs every request, so it needs settings and a real key even for
 * the stand-in (tests/end-to-end/mail-stand-in.ts). A throwaway key each run, on one
 * line for the shell; the sender's parser ignores white space inside it.
 */
const { privateKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const MAIL_VARS = [
  `MAIL_ENDPOINT:http://127.0.0.1:${String(MAIL_STAND_IN_PORT)}/submit`,
  'OCI_TENANCY:e2e',
  'OCI_USER:e2e',
  'OCI_FINGERPRINT:e2e',
  'OCI_COMPARTMENT:e2e',
  `OCI_PRIVATE_KEY:${privateKey.trim().replace(/\n/g, ' ')}`,
  // Email codes (shyden-labs/ShyTalk#133) need Better Auth's secret to key their hashes: a throwaway one each run.
  `BETTER_AUTH_SECRET:${randomBytes(32).toString('hex')}`,
  // The authenticator app's sign-in seals its secrets with TOTP_KEY (shyden-labs/ShyTalk#134): a throwaway one each run.
  `TOTP_KEY:${TOTP_KEY}`,
]
  .map((value) => `--var "${value}"`)
  .join(' ');

/**
 * The roadmap (shyden-labs/ShyTalk#321) reads the board from GitHub's stand-in (tests/end-to-end/github-stand-in.ts) as
 * its App, so it needs a real key to sign with: a throwaway one each run, PKCS#1 as GitHub hands them out. Its webhook
 * secret is made from the door secret, so the tests that sign a delivery know it too.
 */
const roadmapKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs1', format: 'pem' });
const ROADMAP_VARS = [
  `ROADMAP_GITHUB_API:http://127.0.0.1:${String(GITHUB_STAND_IN_PORT)}`,
  `ROADMAP_APP_KEY:${roadmapKey.trim().replace(/\n/g, ' ')}`,
  `ROADMAP_WEBHOOK_SECRET:${roadmapWebhookSecret(secret)}`,
  // ShyDesk's callback, so the sign-in journey can suspend its member (shyden-labs/ShyTalk#343 AC2).
  `SHYDESK_CALLBACK_SECRET:${shydeskCallbackSecret(secret)}`,
]
  .map((value) => `--var "${value}"`)
  .join(' ');

/** Sign-ups are open, as DEV's switch is (shyden-labs/ShyTalk#314). */
const PASS_VARS = '--var SIGNUPS_OPEN:true';

export default defineConfig({
  testDir: '.',
  forbidOnly: true,
  retries: 0,
  // A hang ends the run as a failure naming its tests, before CI's job limit cancels the job (shyden-labs/ShyTalk#770).
  globalTimeout: E2E_RUN_LIMIT_MINUTES * 60_000,
  // CI's one-suite check (shyden-labs/ShyTalk#239) reads the JSON report and the shared package's assertion counts
  // from the repository root; Playwright resolves a relative outputFile from this config's folder, so each is absolute.
  reporter: [
    ['list'],
    ['json', { outputFile: `${ROOT}test-results/e2e-report.json` }],
    ['@shyden-labs/playwright-devices/assertion-counter', { outputFile: `${ROOT}test-results/e2e-assertions.json` }],
  ],
  use: {
    baseURL: SITE,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { [DOOR_SECRET_HEADER]: secret },
  },
  // Locally no Cloudflare sets the connecting address, so every request would share one 'unknown' address in the sign-in
  // limits (60 a minute, 10 per account; shyden-labs/ShyTalk#400); each browser gets its own documentation-range address
  // (RFC 5737) to stay inside them.
  // Each browser's project comes from the shared package (shyden-labs/ShyTalk#239): a real desktop browser, no
  // phone emulation.
  projects: desktopProjects(E2E_TARGETS).map((project, index) => ({
    ...project,
    // A project's headers replace the top-level ones, so the door secret is repeated here.
    use: {
      ...project.use,
      // Chromium and Edge refused wrangler's self-signed certificate at the TLS layer before ignoreHTTPSErrors let the
      // request through, so the local server logged ~290 `CertificateUnknown` lines a run (shyden-labs/ShyTalk#316: all
      // 292 measured were theirs). The site is still served over https.
      ...(project.use?.defaultBrowserType === 'chromium' ? { launchOptions: { args: ['--ignore-certificate-errors'] } } : {}),
      extraHTTPHeaders: { [DOOR_SECRET_HEADER]: secret, 'cf-connecting-ip': `198.51.100.${String(index + 1)}` },
    },
  })),
  webServer: [
    {
      command: `node tests/end-to-end/mail-stand-in.ts ${String(MAIL_STAND_IN_PORT)}`,
      url: `http://127.0.0.1:${String(MAIL_STAND_IN_PORT)}/health`,
      cwd: ROOT,
      reuseExistingServer: false,
    },
    {
      command: `node tests/end-to-end/github-stand-in.ts ${String(GITHUB_STAND_IN_PORT)}`,
      url: `http://127.0.0.1:${String(GITHUB_STAND_IN_PORT)}/health`,
      cwd: ROOT,
      reuseExistingServer: false,
    },
    {
      command: [
        `npx wrangler d1 migrations apply DB ${LOCAL_D1}`,
        `npx wrangler d1 execute DB ${LOCAL_D1} --command "${MARKER_SQL}"`,
        `npx wrangler d1 execute DB ${LOCAL_D1} --command "${SEED_SQL}"`,
        `npx wrangler dev --config workers/web/wrangler.json --env dev --persist-to .wrangler/e2e-state --ip 127.0.0.1 --port ${String(PORT)} --local-protocol https --var DOOR_SECRET:${secret} --var LIVE_HOLDS:false ${MAIL_VARS} ${ROADMAP_VARS} ${PASS_VARS} ${STAFF_VARS}`,
      ].join(' && '),
      // Playwright counts a 403 as up: the door answers before the secret is sent (and a 401 for the password after it).
      url: `${SITE}/`,
      ignoreHTTPSErrors: true,
      cwd: ROOT,
      reuseExistingServer: false,
      stdout: 'pipe',
    },
  ],
});
