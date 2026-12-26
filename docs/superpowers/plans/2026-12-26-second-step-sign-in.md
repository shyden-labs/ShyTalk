# Second step at sign-in Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.
> Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Sign-in starts only with Google, Apple or an email code; a member who holds a passkey or authenticator is then
asked for one (or a recovery code) before any session exists; sign-up can finish without one (shyden-labs/ShyTalk#677).

**Architecture:** One new module, `workers/web/src/app/second-step.ts`, owns the challenge (a hashed `one_time_token` row,
purpose `second-step`, 10 minutes, bound to one member and their address) and the "first step done" answer. Every
first-step route ends in `firstStepDone`; every second-step route starts with `takeChallenge` and ends with
`spendChallenge`. The existing verifiers (email-keyed locks) are reused unchanged, fed the challenge's address.

**Tech Stack:** Cloudflare Workers, D1, Better Auth (bearer + passkey plugins), Astro, Vitest (unit + integration),
Playwright (end to end).

**Spec:** `docs/superpowers/specs/2026-12-26-second-step-sign-in-design.md`

## Global Constraints

- Challenge life `SECOND_STEP_TTL_MS = 600_000` (Better Auth `twoFactorCookieMaxAge` default, measured in
  `node_modules/better-auth/dist/plugins/two-factor/index.mjs:327`).
- Challenge answer: `200 {secondStep: {challenge: string, methods: ('passkey' | 'totp' | 'recovery-code')[]}}`.
- Every refusal of a second step is `401 {error: 'sign_in_refused'}`, the same body today's code sign-in answers.
- Known and unknown addresses: same `202 {sent: true}` after `START_ANSWER_FLOOR_MS`, same work.
- No session row exists for a member with a second step until it is answered (Google and Apple's session deleted first).
- Every new line in 5 locales (`en id th vi zh`) through `apps/web/src/i18n/read-back` before commit.
- Strict TDD: unit tests red locally first; integration and end-to-end tests red on CI by name before their code (draft
  PR, tests and compile stubs only).

## Review Focus

1. **A challenge from one member used with another member's passkey or code** must be 401 and leave no session
   (Task 5, Task 4 tests).
2. **Two answers racing one challenge** must start one session only: `spendChallenge` is a conditional UPDATE
   (Task 2 test `spends once`).
3. **A member left with unused recovery codes but no passkey or authenticator** has no second step (the spec: codes
   never count alone): `methods` is empty and the first step signs them in (Task 2 test `recovery codes alone ask
   nothing`).
4. **A blocked member** (ShyDesk punishment) gets 403 `member_blocked` from the first step, never a challenge
   (Task 3 test).
5. **Sign-ups closed** (`SIGNUPS_OPEN` off): `sign-up/finish` answers 403 as `email/start` does (Task 7 test).

---

### Task 1: CI-only tests first, red on CI

**Files:**
- Create: `tests/integration/second-step.test.ts`
- Modify: `tests/end-to-end/site.spec.ts` (the journey at line 673, `joining with the mailed code and an authenticator app, then signing back in with it`, and the direct `sign-in/recovery-code` call at line 771)
- Create: `workers/web/src/app/second-step.ts` (exports only, each throwing `new Error('not built')`)

- [ ] **Step 1:** Integration tests, real D1 through `tests/integration/d1.ts`: `email sign-in with no second step
  starts a session`, `email sign-in with an authenticator answers a challenge and no session row`, `the authenticator
  code with the challenge starts one session and spends it`, `the same challenge twice is refused`, `migration 0013 keeps
  every email_code and one_time_token row`.
- [ ] **Step 2:** End to end (one journey, all its assertions: extend the existing one, no new journey): signing back in
  now types the address, reads the code from `mail-stand-in.ts`, then sees only the authenticator and recovery-code
  choices, types the authenticator code and lands on `/account/`; the suspension step's direct call sends a challenge.
  New test, a different input: `joining with the mailed code and skipping the second step, then signing back in with a
  code alone`. Per locale (5 tests, each with a light and a dark step): the sign-in page shows the new lines.
- [ ] **Step 3:** Commit tests + stubs, push `feat/677-second-step`, open a **draft** PR (`Refs #677`), move #677 to In
  Progress. Read the integration and web-e2e jobs: every new test fails by name. Save the run id to
  `.superpowers/sdd/677/red-ci.txt`.

### Task 2: The challenge

**Files:** Modify `workers/web/src/app/second-step.ts`; Test `tests/unit/second-step.test.ts`; Create
`migrations/0013_sign_in_purpose.sql`.

**Interfaces (produces):**
- `export const SECOND_STEP_TTL_MS = 600_000`
- `export type SecondStepMethod = 'passkey' | 'totp' | 'recovery-code'`
- `secondStepsOf(env: SignInEnv, userId: string): Promise<SecondStepMethod[]>`: `passkey` if a `passkey` row,
  `totp` if a `sign_in_method` row, then `recovery-code` if an unused `recovery_code` row; that order; empty when
  neither a passkey nor an authenticator is held.
- `issueChallenge(env: SignInEnv, userId: string, email: string, now: number, token: () => string): Promise<string>`
- `takeChallenge(env: SignInEnv, challenge: unknown, now: number): Promise<{ userId: string; email: string } | null>`
  (null for a non-string, unknown, used or expired one)
- `spendChallenge(env: SignInEnv, challenge: string, now: number): Promise<boolean>` (true only for the call that set
  `used_at`)
- `firstStepDone(env: SignInEnv, auth: ShyTalkAuth, user: { id: string; email: string }, detail: Record<string, unknown>, now: number, token: () => string): Promise<Response>`:
  a challenge answer when `secondStepsOf` is non-empty, else `startSession` + `withSession` with `{token, userId}`.

- [ ] **Step 1:** Unit tests (D1 mocked as the existing `tests/unit/code-sign-in.test.ts` does): `no methods → session`,
  `totp → challenge, no createSession call`, `recovery codes alone ask nothing`, `methods in order`, `a challenge expires at
  10 minutes` (live at +599 999 ms, gone at +600 001 ms), `stored only as its hash`, `spends once` (second
  `spendChallenge` false), `non-string challenge is null`.
- [ ] **Step 2:** Run `npx vitest run --config vitest.unit.config.ts tests/unit/second-step.test.ts`: fails on
  `not built`.
- [ ] **Step 3:** Implement. Migration 0013 rebuilds `email_code` (purposes `sign-up`, `recovery`, `sign-in`) and
  `one_time_token` (`sign-up`, `recovery`, `second-step`) by create-new, copy, drop, rename, recreating their indexes.
- [ ] **Step 4:** Same command passes; mutate the TTL comparison and the `used_at IS NULL` guard once each, see red,
  restore (`.superpowers/sdd/677/mutations.txt`).
- [ ] **Step 5:** Commit.

### Task 3: Google and Apple

**Files:** Modify `workers/web/src/app/sign-in.ts:84-120` (`handleSignIn`); Test `tests/unit/app-sign-in.test.ts`.

- [ ] **Step 1:** Tests: `a member with a second step gets a challenge and their session is deleted`
  (`internalAdapter.deleteSession` called with Better Auth's token, no `session.start` audit row), `a member without
  one keeps today's answer`, `a blocked member is 403 member_blocked`.
- [ ] **Step 2:** Run: the first test fails.
- [ ] **Step 3:** After `signInSocial`, when `secondStepsOf` is non-empty, delete the session and answer
  `issueChallenge`'s challenge as `firstStepDone` shapes it; otherwise unchanged.
- [ ] **Step 4:** Passes. **Step 5:** Commit.

### Task 4: Authenticator and recovery codes take the challenge

**Files:** Modify `workers/web/src/app/code-sign-in.ts:73-103`; Test `tests/unit/code-sign-in.test.ts`.

- [ ] **Step 1:** Tests: `no challenge → 401, no session` (one per kind), `{email, code}` alone → 401, `right code with
  the challenge → session and the challenge spent`, `a code of another member → 401`, `a spent challenge → 401`, `five
  wrong codes lock as today` (the lock keyed by the challenge's address).
- [ ] **Step 2:** Run: they fail.
- [ ] **Step 3:** Body `{challenge, code}`; `takeChallenge` → its `email` feeds `signInAllowed` and `verify`;
  `verified.userId` must equal the challenge's; `spendChallenge` before `startSession`.
- [ ] **Step 4:** Passes. **Step 5:** Commit.

### Task 5: Passkey sign-in takes the challenge

**Files:** Modify `workers/web/src/app/passkey.ts:77-92`; Test `tests/unit/passkey-routes.test.ts`.

- [ ] **Step 1:** Tests: `sign-in/options without a challenge → 401`, `sign-in/verify without one → 401`, `another
  member's passkey → 401 and the plugin's session deleted`, `the member's passkey → session, challenge spent`.
- [ ] **Step 2:** Run: they fail.
- [ ] **Step 3:** Both operations read `{challenge}`; verify compares the plugin's `session.userId` with the challenge's,
  deleting the session on a mismatch, then `spendChallenge`.
- [ ] **Step 4:** Passes. **Step 5:** Commit.

### Task 6: Email code sign-in

**Files:** Modify `workers/web/src/app/email-routes.ts` (`Purpose`, `startFrom`, `handleEmailStart`, `handleEmailVerify`,
`EmailDeps`); `apps/web/src/i18n/*.json` (`email.signInIntro`, `email.noAccountSubject`, `email.noAccountBody`); Test
`tests/unit/email-start.test.ts`, `tests/unit/email-verify.test.ts`.

**Interfaces:** `EmailDeps.signIn(user: { id: string; email: string }): Promise<Response>` (router wires it to
`firstStepDone`).

- [ ] **Step 1:** Tests: `sign-in for a member mails a sign-in code`, `sign-in for a non-member mails the no-account
  note, same 202 and floor`, `sign-in works while sign-ups are closed`, `verify sign-in hands the member to deps.signIn`,
  `a sign-up code cannot verify as sign-in` (purposes kept apart), `five wrong codes spend it as today`.
- [ ] **Step 2:** Run: they fail. **Step 3:** Implement; the mail lines go through read-back first.
- [ ] **Step 4:** Passes. **Step 5:** Commit.

### Task 7: Sign-up finishes without a method

**Files:** Create `workers/web/src/app/sign-up-finish.ts`; Modify `workers/web/src/app/router.ts`; Test
`tests/unit/sign-up-finish.test.ts`.

**Interfaces:** `handleSignUpFinish(request: Request, env: ReadyEnv, auth: ShyTalkAuth, deps: SetupDeps): Promise<Response>`
at `POST /api/app/sign-up/finish {signUpToken}`.

- [ ] **Step 1:** Tests: `a live token makes the member and a session` (user row, spent token, `user.create` audit
  row in one batch, as `prepareSetup` writes them), `a spent or expired token → 401`, `sign-ups closed → 403`,
  `a signed-in caller → 409 signed_in`.
- [ ] **Step 2:** Run: they fail. **Step 3:** Implement with `setupIdentity` and `prepareSetup`'s user batch (extract
  it as `createMemberStatements(env, identity, now)` in `finish-setup.ts` rather than copying it).
- [ ] **Step 4:** Passes. **Step 5:** Commit.

### Task 8: Router and the phone check

**Files:** Modify `workers/web/src/app/router.ts`, `workers/web/src/app/wiring.ts`; Test `tests/unit/app-router.test.ts`
(existing file if present, else create), `tests/unit/no-phone-number-sign-in.test.ts`.

- [ ] **Step 1:** Tests: each of `sign-in/totp`, `sign-in/recovery-code`, `passkey/sign-in/options`,
  `passkey/sign-in/verify` reached with no challenge answers 401 through the router (#677 AC1, one test each);
  `no route path and no locale line mentions phone, SMS or text message` (one test per locale).
- [ ] **Step 2:** Run: the router tests fail. **Step 3:** Wire `sign-up/finish` and `deps.signIn`.
- [ ] **Step 4:** All unit tests: `npm run test:unit` green, coverage at the repo's floor. **Step 5:** Commit.

### Task 9: The website

**Files:** Modify `apps/web/src/components/SignIn.astro`, `apps/web/src/components/EmailCode.astro`,
`apps/web/src/i18n/*.json`.

- [ ] **Step 1:** Sign-in page: address → code (`email/start` and `email/verify` with `purpose: 'sign-in'`) → on
  `secondStep`, show only the listed methods, each sending the challenge → `/account/`. Sign-up page: after the code,
  offer passkey or authenticator and a "Skip for now" button calling `sign-up/finish`.
- [ ] **Step 2:** Every new line through read-back (table beside the commit), then `npm run build -w apps/web`.
- [ ] **Step 3:** Render both pages in a real browser in light and dark; measure contrast (text 4.5:1, controls 3:1).
- [ ] **Step 4:** Push; Task 1's end-to-end and integration tests now pass by name; all checks green by name.
- [ ] **Step 5:** Tick #677 AC1-7 with their run ids; mark the PR ready; merge when green on its head.
