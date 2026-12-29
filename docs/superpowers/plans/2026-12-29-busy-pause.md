# Busy pause (shyden-labs/ShyTalk#428) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Before a Cloudflare free daily limit runs out, Shyden gets an email at 80% and new sign-ups pause at 90% with "ShyTalk is busy", lifting at the next 00:00 UTC; existing members keep signing in.

**Architecture:** A sign-up attempt (the only trigger: no timer) asks `signUpsBusy`. It reads today's cached usage row in D1; when that row is missing or older than 5 minutes it reads Cloudflare's GraphQL Analytics once and stores the result. The level (ok, warn at 80%, pause at 90%) comes from pure code; each warn or pause sends one email per UTC day, deduped by a D1 row. Unknown usage (analytics unreadable) never pauses.

**Tech Stack:** Cloudflare Workers (TypeScript), D1, Cloudflare GraphQL Analytics API, Vitest (unit + integration on Miniflare's real D1), Astro web client.

**Spec:** ticket shyden-labs/ShyTalk#428 (its ACs) and `docs/superpowers/specs/2026-10-24-shytalk-rewrite-design.md` section 3 (decision 28). Research and decisions: `.superpowers/sdd/428/design-notes.md`.

## Global Constraints

- Free daily limits, reset 00:00 UTC (Cloudflare docs, read 29 Dec 2026): Workers 100,000 requests (developers.cloudflare.com/workers/platform/limits/); D1 5,000,000 rows read and 100,000 rows written (developers.cloudflare.com/d1/platform/pricing/); Durable Objects 100,000 requests (developers.cloudflare.com/durable-objects/platform/pricing/).
- Thresholds: warn at 80%, pause at 90%, of any one limit.
- The limits are per Cloudflare account, so the query sums the whole account (no script or database filter): TEST and DEV share one account and pause together, which is right, since they spend the same allowance (plan review 29 Dec).
- No `schedule:` and no Cron Trigger is added (AC4; global "nothing on a clock unasked").
- A unit test reaches no real service: fetch, D1 and mail are mocks there. Integration tests use Miniflare's real D1 (`tests/integration/d1.ts` `localDev()`).
- Strict TDD: each test seen red before its code; integration tests red on CI by name before their code exists.
- Every new line of copy in 5 locales (en, id, th, vi, zh), each read back by Google (`google-read-back.ts`), table recorded. "ShyTalk" is never translated.
- Public copy: no "we".
- `Refs #428` in every commit; never a closing keyword.

## Review Focus

1. Analytics unreadable (no token, 401, timeout, GraphQL `errors`): sign-up must carry on (fail open), and the failure is logged by name. Test in Task 2 and Task 3.
2. Two sign-ups at once on a stale cache: at most one alert email per level per day. Integration test in Task 3.
3. Day rollover: yesterday's pause row must not pause today. Integration test in Task 3 (AC3).
4. An existing member signing in while paused still signs in (only new accounts pause). Unit test in Task 4.
5. `BUSY_LIMITS_SCALE` unset, empty, 0, negative or above 1: treated as 1 (real limits), never as "pause everything". Unit test in Task 1.
6. A failed alert email is not lost: its dedupe row is removed and the failure logged by name. Unit test in Task 3.

---

### Task 1: Pure levels (`busy.ts`)

**Files:**
- Create: `workers/web/src/app/busy.ts`
- Test: `tests/unit/busy.test.ts`

**Interfaces:**
- Produces: `interface Usage { workersRequests: number; d1RowsRead: number; d1RowsWritten: number; doRequests: number }`; `FREE_DAILY_LIMITS: Usage` (values above); `limitsFor(env: { BUSY_LIMITS_SCALE?: string | undefined }): Usage`; `type BusyLevel = 'ok' | 'warn' | 'pause'`; `levelOf(usage: Usage, limits: Usage): BusyLevel`; `utcDay(now: Date): string` (`YYYY-MM-DD`); `secondsToReset(now: Date): number` (to the next 00:00 UTC, at least 1).

- [ ] **Step 1: Write the failing tests** (one per case): `levelOf` is `ok` at 79.99% of every limit, `warn` at exactly 80% of one, `pause` at exactly 90% of one (each limit in its own test, so a missed field fails); `limitsFor` scales by `BUSY_LIMITS_SCALE: '0.0001'` (Workers 10, D1 read 500, D1 written 10, DO 10) and returns `FREE_DAILY_LIMITS` for unset, `''`, `'0'`, `'-1'`, `'2'`, `'abc'`; `utcDay(new Date('2026-12-29T23:59:59Z'))` is `'2026-12-29'` and `utcDay(new Date('2026-12-30T00:00:00Z'))` is `'2026-12-30'`; `secondsToReset(new Date('2026-12-29T23:59:00Z'))` is 60.
- [ ] **Step 2:** `npm run test:unit -- tests/unit/busy.test.ts`: FAIL, module not found.
- [ ] **Step 3:** Implement the exports in `busy.ts`; a scaled limit is `Math.max(1, Math.floor(limit * scale))`.
- [ ] **Step 4:** Same command: PASS. Mutate `>=` to `>` in `levelOf` and see the 80% test fail; put it back.
- [ ] **Step 5:** Commit `feat(web): busy levels from Cloudflare's free daily limits (Refs #428)`.

### Task 2: Reading Cloudflare's analytics (`cloudflare-usage.ts`)

**Files:**
- Create: `workers/web/src/app/cloudflare-usage.ts`
- Test: `tests/unit/cloudflare-usage.test.ts`

**Interfaces:**
- Consumes: `Usage` (Task 1).
- Produces: `interface UsageEnv { CF_ACCOUNT_ID?: string | undefined; CF_ANALYTICS_TOKEN?: string | undefined }`; `readUsage(env: UsageEnv, now: Date, fetcher: typeof fetch = fetch): Promise<Usage | null>`.

- [ ] **Step 1: Write the failing tests:** with both vars set, it POSTs once to `https://api.cloudflare.com/client/v4/graphql` with `Authorization: Bearer <token>`, the account tag and today's UTC window (`datetime_geq` today 00:00Z, `datetime_lt` tomorrow 00:00Z; `date` today), and sums `workersInvocationsAdaptive[].sum.requests`, `d1AnalyticsAdaptiveGroups[].sum.rowsRead`/`rowsWritten`, `durableObjectsInvocationsAdaptiveGroups[].sum.requests` across groups; it answers `null` without fetching when either var is missing; `null` on HTTP 401, on a body with `errors`, on a thrown fetch, and on a 5 s timeout (`AbortSignal.timeout(5000)`), each logging `console.warn('busy: analytics unreadable', <reason>)` (assert the reason string).
- [ ] **Step 2:** Run: FAIL, module not found.
- [ ] **Step 3:** Implement. Query:

```graphql
query Usage($account: string!, $start: Time!, $end: Time!, $date: Date!) {
  viewer { accounts(filter: { accountTag: $account }) {
    workersInvocationsAdaptive(limit: 10000, filter: { datetime_geq: $start, datetime_lt: $end }) { sum { requests } }
    d1AnalyticsAdaptiveGroups(limit: 10000, filter: { date: $date }) { sum { rowsRead rowsWritten } }
    durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date: $date }) { sum { requests } }
  } }
}
```

Plan run (29 Dec, scratch): the JSON body is cast `as Answer` (`response.json()` is `unknown` under this repo's types); a missing account in the answer is also `null`, logged `no account in the answer` (add that test); the tests read the sent body with `init?.body as string` (`no-base-to-string`). Field names are from Cloudflare's GraphQL docs; once Shyden's token exists (Task 6), confirm them by introspection on DEV and fix here first if they differ.
- [ ] **Step 4:** PASS.
- [ ] **Step 5:** Commit `feat(web): read the day's usage from Cloudflare's analytics (Refs #428)`.

### Task 3: The gate on D1 (`busy-gate.ts`, migration)

**Files:**
- Create: `migrations/0016_busy_usage.sql`, `workers/web/src/app/busy-gate.ts`
- Test: `tests/unit/busy-gate.test.ts`, `tests/integration/busy-gate.test.ts`

**Interfaces:**
- Consumes: Tasks 1 and 2; `sendMail(env, message)` from `workers/web/src/mail.ts`.
- Produces: `interface BusyEnv extends UsageEnv, MailEnv { BUSY_LIMITS_SCALE?: string | undefined; OPERATOR_ALERT_EMAIL?: string | undefined }`; `interface BusyDeps { now: () => Date; read: (env: UsageEnv, now: Date) => Promise<Usage | null> }`; `signUpsBusy(env: BusyEnv, deps?: BusyDeps): Promise<boolean>`; `CACHE_MS = 300_000`.

Migration:

```sql
CREATE TABLE usage_reading (day TEXT PRIMARY KEY, read_at INTEGER NOT NULL, workers_requests INTEGER NOT NULL, d1_rows_read INTEGER NOT NULL, d1_rows_written INTEGER NOT NULL, do_requests INTEGER NOT NULL);
CREATE TABLE busy_alert (day TEXT NOT NULL, level TEXT NOT NULL CHECK (level IN ('warn', 'pause')), sent_at INTEGER NOT NULL, PRIMARY KEY (day, level));
```

- [ ] **Step 1: Integration tests** (real D1, `deps.read` counting its calls, mail to the CI stand-in or a counted `sendMail` stub at the env boundary as the existing mail integration tests do): (a) a fresh row (read 1 min ago) is used without a read; (b) a 6-min-old row is read once and replaced; (c) at 90% `signUpsBusy` is `true`, at 80% `false` with one `warn` row; (d) two calls at once at 90% leave one `pause` row and one email; (e) AC3: a `pause` reading for 2026-12-29, then `now` = 2026-12-30T00:00:01Z with a 10% reading answers `false`; (f) `read` returning `null` with no row answers `false` and stores nothing.
- [ ] **Step 2:** Commit the tests with a stub `signUpsBusy` that throws, push to the PR, read each failing by name on CI.
- [ ] **Step 3:** Unit tests (mocked DB): the email's `to` is `OPERATOR_ALERT_EMAIL`, subject `ShyTalk: <level> at <n>% of <limit name>`; no email and `console.warn('busy: no OPERATOR_ALERT_EMAIL')` when unset. Run: FAIL.
- [ ] **Step 4:** Implement: dedupe with `INSERT ... ON CONFLICT DO NOTHING` and send only when `meta.changes === 1`. When `sendMail` answers `ok: false`, delete that `busy_alert` row and `console.error('busy: alert not sent', level, reason)`, so the next sign-up attempt sends it (plan review 29 Dec: otherwise a failed send loses the day's alert silently; this is no retry loop, the next real attempt is a new event). Unit tests for both, red first. The pause itself never waits on the email.
- [ ] **Step 5:** Unit PASS; push; integration green by name.
- [ ] **Step 6:** Commit `feat(web): sign-ups ask the busy gate, cached in D1 (Refs #428)`.

### Task 4: Sign-up answers "busy"

**Files:**
- Modify: `workers/web/src/app/signups.ts`, `sign-in.ts:116-134`, `setup-identity.ts:104`, `email-routes.ts:177`; `apps/web/src/account/provider-sign-in.ts:63-71`, `apps/web/src/account/answers.ts:54-57`; `apps/web/src/i18n/{en,id,th,vi,zh}.json`; `SignIn.astro`, `EmailCode.astro`
- Test: `tests/unit/signups-switch.test.ts`, `app-sign-in.test.ts`, `provider-sign-in.test.ts`, `app-router.test.ts`
- Order (plan review 29 Dec): `provider-sign-in.ts`, its test and `SignIn.astro`'s provider buttons exist only on #712's branch (PR #730, not merged). If #712 has not merged when this task starts, this PR maps `busy` on the email pages only (`answers.ts` `startMessage`: 503 to `busy`, `EmailCode.astro`) and the API answers busy on every path; a comment on #712 names the one mapping its branch adds (503 `busy` to line `busy`), and whichever PR merges second carries it.

**Interfaces:**
- Consumes: `signUpsBusy` (Task 3).
- Injection (plan review 29 Dec: `handleSignIn(request, env, auth, provider)` has no deps today): `handleSignIn` gains an optional fifth parameter `busy: () => Promise<boolean>`, and `EmailDeps` and `SetupDeps` an optional `busy` field, each defaulting to `() => signUpsBusy(env)`; `SignInEnv`, `EmailEnv` and `SetupEnv` extend `BusyEnv` (check `SetupEnv`'s `DB` type meets `MailEnv`'s, or narrow `BusyEnv` to what the gate uses).
- Produces: `SIGN_UPS_BUSY = { error: 'busy' } as const`; `busyAnswer(now: Date): Response` (503, `Retry-After: secondsToReset(now)`, RFC 9110 section 15.6.4); web line `busy`.

- [ ] **Step 1: Failing unit tests:** each of the three sign-up paths answers 503 `{ error: 'busy' }` with `Retry-After` when the gate says busy (gate injected), and is unchanged when not; a sign-in with no terms (an existing member) never calls the gate and signs in while busy; an existing member whose request carries the terms (Google or Apple button on the sign-up page) still signs in while busy, since `requestSignUp = false` only stops a new account (plan review pass 3); the web maps 503 `busy` to line `busy`.
- [ ] **Step 2:** FAIL.
- [ ] **Step 3:** Implement. In `handleSignIn` the gate runs only when `given.terms !== null && signUpsOpen(env)`; busy sets `requestSignUp = false` and the "signup disabled" refusal then answers `busyAnswer`. Copy (en): `"busy": "ShyTalk is busy right now. Please try again later. If you already have an account, you can still sign in."`; the other four locales by Google read-back, table in the commit body and `apps/web/src/i18n/read-back/`.
- [ ] **Step 4:** PASS; `npm run lint && npm run typecheck`.
- [ ] **Step 5:** Commit `feat: sign-up says ShyTalk is busy while paused (Refs #428)`.

### Task 5: No scheduled job (AC4)

**Files:**
- Test: `tests/unit/no-scheduled-workflows.test.ts`

- [ ] **Step 1:** Test: the workflows whose comment-stripped text (`withoutYamlComments`) has `^\s*schedule:` are exactly `['door-count-trigger.yml']`; and the web Worker's config has no cron trigger (`workers/web/wrangler.json` `triggers.crons` today; `cloudflare.config.ts` once #652 moves ShyTalk to `cf`, so the test reads whichever file exists and fails when neither does). Watch it fail once by adding a scratch `schedule:` to a copy in the test's fixture list, then remove it.
- [ ] **Step 2:** Commit `test: no scheduled job or cron trigger is added (Refs #428)`.

### Task 6: Environments and DEV proof (AC2)

Shyden's step first (parked when reached): one Cloudflare API token per account (PROD; TEST+DEV), permission Account > Account Analytics > Read only, saved as secret `CF_ANALYTICS_TOKEN` in GitHub environments `dev`, `test`, `prod`; `OPERATOR_ALERT_EMAIL` secret in each; `CF_ACCOUNT_ID` var in each.

**Files:**
- Modify: `.github/workflows/deploy-dev.yml`, `deploy-test.yml`, `deploy-prod.yml` (each: pass the two secrets, put them the same way STAFF_ADMINS is put (`wrangler secret put` while #652 is open; its `cf` form once #652 lands, never new Wrangler use beyond the existing step), `--var CF_ACCOUNT_ID` and `--var BUSY_LIMITS_SCALE` when set; fail naming a missing one); `workers/web/src/web.ts` (Env fields)
- Test: `tests/unit/deploy-prod-workflow.test.ts`, `deploy-test-workflow.test.ts`, a deploy-dev equivalent

- [ ] **Step 1:** Workflow tests red, then the wiring.
- [ ] **Step 2:** On DEV: introspect the three datasets with the token (Task 2 note); deploy with `BUSY_LIMITS_SCALE=0.0001`; a real sign-up attempt in a real browser answers busy (screenshot), the alert email arrives (read in the mailbox); reset the var; record both on #428 and tick AC2.
- [ ] **Step 3:** Tick AC1, AC3 (Task 3 test e run id), AC4, AC5 with evidence.

## Review log

- Pass 1 (29 Dec): #712 owns the website's provider sign-in (Task 4 order); #652 moves deploys to `cf` (Tasks 5, 6).
- Pass 2 (29 Dec, Tasks 1-2 run on `scratch/428-plan-run`: 29 unit tests pass, type check and lint clean, `>=` mutation fails 4): `as Answer` cast, no-account case, body typing in tests, scale values per limit, failed alert email keeps no dedupe row, account-wide usage, gate injection for `handleSignIn`.
- Pass 3: existing member with terms signs in while busy (test added).
- Pass 4: clean. Self-approved 29 Dec 2026.
- Build, Task 3 (29 Dec, security review of 7a71464): two changes to the plan. (1) When the analytics cannot be read, today's stored reading is used even when stale, and its `read_at` is moved to now, so a failing API is asked at most once per `CACHE_MS`; with no reading today the gate still fails open. (2) A failed alert email keeps its `busy_alert` row instead of deleting it (Step 4's delete let every sign-up resend without limit): `busy_alert` holds `claimed_at` and `sent` (0 or 1), a claim is `INSERT ... ON CONFLICT DO UPDATE ... WHERE sent = 0 AND claimed_at <= now - CACHE_MS`, and success sets `sent = 1`. `BusyDeps` also gains `send` (`sendMail` by default), the seam the integration tests count mail at. The alert is awaited; the answer never depends on its outcome.
