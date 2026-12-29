# Website sign-in with Google or Apple Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The website's sign-in page signs members in (and new members up) with Google or Apple through the routes the app already uses (shyden-labs/ShyTalk#712).

**Architecture:** Google Identity Services and Sign in with Apple JS run on the sign-in page and hand an ID token to the page, which posts it to `POST /api/app/sign-in/{google,apple}`; that route now also sets the website's cookie session. Each environment names its web ids as Worker vars; the site build reads them as it reads `SHYDESK_ORIGIN`, and draws a provider's button only where its id exists.

**Tech Stack:** Astro site, Cloudflare Worker (`workers/web`), Better Auth, Vitest (unit, integration), Playwright (end-to-end).

**Spec:** `docs/superpowers/specs/2026-12-29-website-google-apple-sign-in-design.md`

## Global Constraints

- Strict TDD: every test is seen failing by name before its code; end-to-end tests red on CI first (tests-only commit pushed, failures read by name).
- DEV ids (from #712): Google `415977447751-f2ccc7lkefoeq5q8na6gemfndlirp2as.apps.googleusercontent.com`; Apple Services ID `app.shytalk.web.dev`; Apple return URL `https://dev.shytalk.app/sign-in/`. TEST and PROD have none yet: empty vars, no button.
- No client secret or key anywhere.
- Vendor values (read 29 Dec from developers.google.com/identity/gsi/web and developer.apple.com's JSON docs):
  - Google CSP: `script-src https://accounts.google.com/gsi/client`, `frame-src https://accounts.google.com/gsi/`, `connect-src https://accounts.google.com/gsi/`, `style-src https://accounts.google.com/gsi/style`.
  - Google script `https://accounts.google.com/gsi/client?hl=<code>`; `google.accounts.id.initialize({client_id, callback})`, the callback's `credential` is the ID token; `renderButton(parent, {type: 'standard', theme, text: 'signin_with', locale})`, theme `outline` (light) / `filled_black` (dark).
  - Apple script `https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/<code>/appleid.auth.js`; `AppleID.auth.init({clientId, scope, redirectURI, state, nonce, usePopup: true})`; `await AppleID.auth.signIn()` resolves `{authorization: {code, id_token, state}, user?}`, rejects `{error}` (`user_cancelled_authorize` on cancel); button `<div id="appleid-signin" data-type="sign in" data-color data-border="true">`, `data-color` `black` (light) / `white` (dark).
  - Language codes (each measured answering 200 with a different size on 29 Dec): Google `hl` en, id, th, vi, zh-CN; Apple en_US, id_ID, th_TH, vi_VN, zh_CN.
  - Better Auth compares the Apple nonce `exact-or-sha256` (`@better-auth/core` apple provider), so the raw nonce is sent.
- Colour scheme: the site follows `prefers-color-scheme` (tests use `page.emulateMedia`).
- Every new line in all 5 languages, read back by Google Cloud Translation (`apps/web/src/i18n/read-back/`) before commit, writer/reader table kept.
- Public wording: no "we", no email addresses.
- Config: edit the Worker config file the repository uses at the time (today `workers/web/wrangler.json`; if `cf migrate` has landed, its `cloudflare.config.ts`).

## Review Focus

1. A press of a provider button while a previous answer is still in flight: the second press must not send a second token (button disabled until the answer).
2. The member closes the vendor window (Apple `user_cancelled_authorize`, Google no callback): the page says nothing alarming and stays usable.
3. A Google or Apple account with no ShyTalk account while sign-ups are closed: `403` shows `signUpsClosed`, no member made.
4. A member holding a #677 second step: the provider sign-in shows only that member's second steps, exactly as after the email code, and no cookie is set until the second step passes.
5. A visitor whose browser blocks the vendor script (script fails to load): the email code still works and no button container is left blank-but-focusable.

Each has its test in the owning task below.

---

### Task 1: Web ids as Worker vars, accepted by the server, read by the site

**Files:**
- Modify: `workers/web/wrangler.json` (dev/test/prod `vars`)
- Modify: `workers/web/src/web.ts` (env type: `WEB_GOOGLE_CLIENT_ID?: string; WEB_APPLE_SERVICES_ID?: string`)
- Create: `apps/web/src/provider-ids.ts`
- Test: `tests/unit/web-config.test.ts`, `tests/unit/provider-ids.test.ts`

**Interfaces:**
- Produces: `providerIds(wrangler: WranglerVars, environment: string): { google: string | null; apple: string | null }` (empty string → null), and `siteProviderIds(): {google, apple}` reading `SITE_ENVIRONMENT` as `apps/web/src/support.ts` does.

- [ ] **Step 1: Write the failing tests.** In `web-config.test.ts`, per environment (one test each, dev, test, prod): `WEB_GOOGLE_CLIENT_ID` and `WEB_APPLE_SERVICES_ID` are defined strings; a non-empty `WEB_GOOGLE_CLIENT_ID` is in that environment's `GOOGLE_CLIENT_IDS` list and a non-empty `WEB_APPLE_SERVICES_ID` in `APPLE_AUDIENCES`; dev's equal the two DEV ids above; test's and prod's are `''`. In `provider-ids.test.ts`: `providerIds(fixture, 'dev')` gives both ids, `providerIds(fixture, 'prod')` with empty vars gives `{google: null, apple: null}`, an unknown environment throws naming it.
- [ ] **Step 2: Run** `npx vitest run --config vitest.unit.config.ts tests/unit/web-config.test.ts tests/unit/provider-ids.test.ts`: FAIL (vars undefined; module missing).
- [ ] **Step 3: Add the vars** (dev: both ids, and append them to dev's `GOOGLE_CLIENT_IDS` / `APPLE_AUDIENCES`; test and prod: `""`) **and write `providerIds`/`siteProviderIds`.**
- [ ] **Step 4: Run** the same command: PASS.
- [ ] **Step 5: Commit** `feat(web): each environment names its website Google and Apple ids (Refs #712)`.

### Task 2: Provider sign-in sets the website's cookie session

**Files:**
- Modify: `workers/web/src/app/sign-in.ts` (`handleSignIn`; the router already passes `auth`, `router.ts:219`)
- Test: `tests/unit/app-sign-in.test.ts`, `tests/integration/app-sign-in.test.ts`

**Interfaces:**
- Consumes: `withSession(auth, token, body)` from `workers/web/src/app/code-sign-in.ts`.
- Produces: a plain `200` from `handleSignIn` carries `set-cookie` with Better Auth's session cookie; a challenge answer carries none.

- [ ] **Step 1: Write the failing tests.** Unit: `it('a plain provider sign-in sets the session cookie beside the token')` asserts `response.headers.get('set-cookie')` contains `context.authCookies.sessionToken.name`, and the body is still `{token, userId}`; `it('a sign-in answered with a second-step challenge sets no cookie')` asserts `set-cookie` is null. Integration (real D1, local JWKS): a Google sign-in's cookie, sent back on the request the account page makes after the email code (read it from `apps/web/src/account/`), answers 200 for that member.
- [ ] **Step 2: Run** `npx vitest run --config vitest.unit.config.ts tests/unit/app-sign-in.test.ts`: FAIL (no set-cookie). (Integration runs in CI: push the red commit and read it failing by name.)
- [ ] **Step 3: Answer the plain sign-in with `withSession(auth, signedIn.token, {token, userId})`.**
- [ ] **Step 4: Run** the unit file: PASS. Push; read the integration test green.
- [ ] **Step 5: Commit** `feat(web): a Google or Apple sign-in keeps the website signed in (Refs #712)`.

### Task 3: The sign-in page's policy lets in only each named vendor

**Files:**
- Modify: `workers/web/src/web.ts` (`policyFor`, new `signInPolicy`)
- Test: `tests/unit/web-sign-in-csp.test.ts`

**Interfaces:**
- Produces: `SIGN_IN_PATH = /^\/(?:(?:id|th|vi|zh)\/)?sign-in\/?$/u`; `signInPolicy(ids: {google: string | null; apple: string | null}): string`.

- [ ] **Step 1: Write the failing tests** (one per case): both ids → the site policy plus exactly the four Google entries and `script-src` with `https://appleid.cdn-apple.com`; only Google → no Apple host; neither → exactly `CONTENT_SECURITY_POLICY`; every language's sign-in path gets it and `/sign-up/`, `/support/` and `/` do not; no `'unsafe-inline'` appears.
- [ ] **Step 2: Run** `npx vitest run --config vitest.unit.config.ts tests/unit/web-sign-in-csp.test.ts`: FAIL.
- [ ] **Step 3: Write `signInPolicy` and route it from `policyFor` with the env's two vars.** Build `script-src` once with both hosts, so no directive repeats.
- [ ] **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `feat(web): the sign-in page lets in Google's and Apple's sign-in scripts only where they are used (Refs #712)`.

### Task 4: What the page does with each answer

**Files:**
- Create: `apps/web/src/account/provider-sign-in.ts`
- Test: `tests/unit/provider-sign-in.test.ts`

**Interfaces:**
- Produces:
  - `type Provider = 'google' | 'apple'`
  - `providerBody(provider: Provider, idToken: string, nonce: string | null, terms: string | null, locale: string): Record<string, string>` (Apple includes `nonce`; `terms` only when non-null).
  - `type Next = { kind: 'account' } | { kind: 'secondStep'; challenge: string; methods: string[] } | { kind: 'join' } | { kind: 'say'; line: 'signInRefused' | 'memberBlocked' | 'tooMany' | 'failed' | 'signUpsClosed' | 'termsChanged' } | { kind: 'quiet' }`
  - `nextStep(answer: Answer, sentTerms: boolean): Next`
  - `newNonce(): string` (32 random bytes, base64url, Web Crypto).
  - `googleLocale(locale): 'en' | 'id' | 'th' | 'vi' | 'zh-CN'`, `appleLocale(locale): 'en_US' | 'id_ID' | 'th_TH' | 'vi_VN' | 'zh_CN'`.
  - `appleCancelled(error: unknown): boolean` (`error.error === 'user_cancelled_authorize'`).

- [ ] **Step 1: Write the failing tests** (one per case): 200 `{token}` → account; 200 `{secondStep: {challenge, methods}}` → secondStep with both; 401 `no_account` with `sentTerms` false → join; 401 `no_account` with `sentTerms` true → say `failed`; 401 other → `signInRefused`; 403 `member_blocked` → `memberBlocked`; 403 `sign_ups_closed` (the body `SIGN_UPS_CLOSED` from `workers/web/src/app/signups.ts`) → `signUpsClosed`; 409 → `termsChanged`; 429 → `tooMany`; 400, 500 and 503 → `failed`; `providerBody` shapes for both providers with and without terms; `newNonce()` twice differs and matches `/^[A-Za-z0-9_-]{43}$/`; each language code pair; `appleCancelled` true only for the cancel error.
- [ ] **Step 2: Run** `npx vitest run --config vitest.unit.config.ts tests/unit/provider-sign-in.test.ts`: FAIL.
- [ ] **Step 3: Write the module.** The 403 bodies' `error` values are `member_blocked` (`sign-in.ts`) and `sign_ups_closed` (`signups.ts`); 401 `no_account` or `sign_in_refused`; 400 `bad_request`; 429 `slow_down`; 503 `sign_in_unavailable`.
- [ ] **Step 4: Run**: PASS.
- [ ] **Step 5: Commit** `feat(web): the sign-in page's next step after a Google or Apple answer (Refs #712)`.

### Task 5: The buttons and their lines on the sign-in page

**Files:**
- Create: `apps/web/src/components/ProviderSignIn.astro`
- Modify: `apps/web/src/components/SignIn.astro` (place it beside the email code; share the second-step display), `apps/web/src/i18n/{en,id,th,vi,zh}.json`, `apps/web/src/i18n/read-back/*.md`
- Test: `tests/end-to-end/site.spec.ts`

**Interfaces:**
- Consumes: Task 1 `siteProviderIds()`, Task 4 everything.
- Produces: elements `#google-sign-in` (Google renders into it) and `#appleid-signin`, inside `<section id="provider-sign-in" data-testid="provider-sign-in">`; a join panel `#provider-join` holding the sign-up notice and the same terms checkbox as `EmailCode.astro` (id `provider-terms-accept`), hidden until `join`. New keys: `account.orWithProvider` ("Or sign in with your Google or Apple account."), `account.providerNoAccount` ("No ShyTalk account uses this Google or Apple account yet. To join, accept the terms below, then press the same button again."). English is fixed here; the other four are written and read back.

- [ ] **Step 1: Write the failing end-to-end tests** in `site.spec.ts`, per language, merged into the existing sign-in test where it already visits the page (one journey, all assertions): in light and dark (`emulateMedia`), the provider section is visible with the `orWithProvider` line; Google's button iframe from `accounts.google.com` appears inside `#google-sign-in`; `#appleid-signin` holds Apple's drawn button; no CSP refusal; axe passes. A new test per language: a real click (`locator.click()`, real pointer) on each button opens a popup whose URL host is `accounts.google.com` with `client_id=<DEV Google id>` and, for Apple, `appleid.apple.com` with `client_id=app.shytalk.web.dev` and `redirect_uri=https://dev.shytalk.app/sign-in/`; closing the popup leaves the page with no error line shown (Review Focus 2) and the email form usable. A test with the two vendor hosts blocked by `page.route(..., r => r.abort())`: the email code form works and the provider section is hidden (Review Focus 5).
- [ ] **Step 2: Commit the tests alone, push to the branch's draft PR, and read each new test failing by name** in all four browsers. Each must fail for the right reason: our section missing, not a vendor refusal.
- [ ] **Step 2a: Measure Google on the test origin.** The pre-merge site is `https://127.0.0.1:<PORT>`, which the DEV Google client does not list (it names `https://dev.shytalk.app` only; Apple's popup URL names our id and return address whatever the origin). With the Task 5 code in place, read the first green-or-red run: if Google draws its button and opens its popup on that origin, keep the tests as written. If it refuses the origin (its console error "The given origin is not allowed for the given client ID"), the Google draw and popup assertions move to the DEV smoke (Task 7), and the pre-merge test asserts our container, the Google script loaded with no CSP refusal, and nothing more. Record which on #712. Adding a local origin to the Google client is not done: that client is DEV's, and Google does not take IP addresses as origins.
- [ ] **Step 3: Write the lines** (5 languages), run the Google read-back, record the writer/reader table in `apps/web/src/i18n/read-back/`.
- [ ] **Step 4: Write `ProviderSignIn.astro` and its script.** Load each vendor script with the page's language code; Google: `initialize` once with `client_id` and `callback` (no nonce: the server's Google path takes none, as the app's does, `sign-in.ts` `credentials`), `renderButton` with the theme from `matchMedia('(prefers-color-scheme: dark)')`, re-rendered on its `change` event; Apple: `init` with `clientId`, `scope: 'openid'`, `redirectURI: '<origin>/sign-in/'`, a fresh `nonce` per press, `usePopup: true`, `data-color` by scheme. Each answer goes through `providerBody` → `call('sign-in/<provider>', ...)` → `nextStep`; `join` shows `#provider-join`; with the box ticked the next token is sent with `terms: LEGAL_VERSION`; the buttons are inert while a call is in flight (Review Focus 1); `secondStep` uses the same display function the email code uses (move it into one function in `SignIn.astro`). A vendor script's `error` event hides the section (Review Focus 5).
- [ ] **Step 5: Push and read the end-to-end tests green by name** in all four browsers.
- [ ] **Step 6: Commit** `feat(web): Sign in with Google and Sign in with Apple on the sign-in page (Refs #712)`.

### Task 6: The server half of joining and the second step, through the site's body

**Files:**
- Test: `tests/integration/app-sign-in.test.ts`

- [ ] **Step 1: Write the failing integration tests** (local JWKS, real D1), each with the exact body `providerBody` makes: an unknown Google identity with no terms → 401 `no_account`, no member; the same with `terms: LEGAL_VERSION` while sign-ups are open → 200 with cookie, member and terms row made; sign-ups closed → 403, no member (Review Focus 3); a member holding TOTP → challenge, no cookie (Review Focus 4); an Apple token with the raw nonce from `newNonce()` → 200.
- [ ] **Step 2: Push and read them** (green ones that already pass show the server needed no change; any red is fixed in `sign-in.ts` by its own red-green step).
- [ ] **Step 3: Commit** `test: joining and the second step through the website's Google and Apple sign-in (Refs #712)`.

### Task 7: The DEV smoke draws both buttons

**Files:**
- Modify: the after-deploy smoke checks (`.github/workflows/smoke.yml` and the check script it runs; read them first) and its fixture site for the pull-request rehearsal.

- [ ] **Step 1: Add the check** "the sign-in page draws Sign in with Google and Sign in with Apple" (the two containers hold the vendors' buttons; plus, if Task 5 Step 2a moved them here, Google's popup naming the DEV client id) to the smoke, failing first against the fixture site that lacks them; read it red by name on the PR rehearsal.
- [ ] **Step 2: Give the fixture site the two containers; read it green.**
- [ ] **Step 3: Commit** `test(smoke): DEV's sign-in page draws the Google and Apple buttons (Refs #712)`.

### Task 8: Merge, deploy DEV, prove on DEV, tick the ACs

- [ ] **Step 1:** PR ready, every required check passed on the head SHA by name, squash-merge; DEV deploy and smoke green.
- [ ] **Step 2:** AC1: screenshots of `https://dev.shytalk.app/<lang>/sign-in/` in light and dark, five languages; read-back table linked. Tick.
- [ ] **Step 3:** AC2, AC3: per the parked AC4 ruling. Recommended route: one real sign-in by each button on DEV in Shyden's Chrome (his existing DEV member: lands on the account page; a fresh Google or Apple account: the join panel, then the account), recorded on #712 with D1 read-backs of the session and audit rows. Until ruled, these stay unticked and #712 stays open.
- [ ] **Step 4:** AC4: the end-to-end run ids from Task 5 (red then green by name). Tick only as the ruling allows.
