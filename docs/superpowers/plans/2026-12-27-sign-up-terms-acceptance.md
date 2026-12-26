# Sign-up notice and terms acceptance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A new member reads what the account keeps, ticks an unticked box agreeing to the terms before any code is
sent, and the server stores proof of that acceptance on the member's record (shyden-labs/ShyTalk#142).

**Architecture:** The website's email step sends `terms: LEGAL_VERSION`; `email/start` refuses a sign-up without the
current version and stores it on the emailed-code row; `email/verify` copies it to the sign-up token; the member's
creation (`memberStatements`) writes a `terms_acceptance` row; `GET /api/app/terms-acceptances` reads it back.

**Tech Stack:** Cloudflare Worker (TypeScript), D1, Astro, Vitest (unit, integration), Playwright (end-to-end).

**Spec:** `docs/superpowers/specs/2026-12-27-sign-up-terms-acceptance-design.md`

## Global Constraints

- The version is `LEGAL_VERSION` from `apps/web/src/legal/legal.ts`; it moves to the date the privacy text changes.
- The box is never pre-ticked; it is the only checkbox on the sign-up step (no optional consent exists).
- Links come from `legalPath(locale, doc)`: `/id/...` for `id`, English (with `?from=`) otherwise.
- Every new line in en, id, th, vi, zh (UI) and en, id (privacy) is read back by `node scripts/i18n/google-read-back.ts`
  before it is committed; the table goes beside the lines (`apps/web/src/legal/read-back-id.md` for legal text,
  `apps/web/src/i18n/read-back/` for UI).
- No translation holds HTML: link slots `{terms}` and `{privacy}` are split and rendered as elements.
- Stored per acceptance: `user_id`, `version`, `locale` (the page's language), `accepted_at` (ms). Nothing else.
- A sign-up for an address that already has an account answers exactly as today (202, the "exists" mail).
- Tests: unit tests use mocks only; integration tests use the real D1 (`tests/integration/d1.ts`); end-to-end through
  real typing and clicks; each end-to-end test is seen red on CI by name before its code exists.

## Review Focus

1. A sign-up body with `terms` as a number, an empty string or an old date: 400 for a non-string or empty, 409
   `terms_changed` for a string that is not the current version (Task 2).
2. A sign-in or recovery `email/start` without `terms`: unchanged, 202 (Task 2).
3. An emailed code from before the migration (null terms columns) verified for sign-up: refused as a dead code, so no
   member is made without proof (Task 3).
4. The page opened before a deploy that moved `LEGAL_VERSION`: the 409 shows `account.termsChanged` (Task 5).
5. Signed out, `GET /api/app/terms-acceptances` answers 401; other methods 405 (Task 4).

---

### Task 1: Copy and the privacy policy line

**Files:**
- Modify: `apps/web/src/i18n/{en,id,th,vi,zh}.json` (keys under `account`)
- Modify: `apps/web/src/legal/{en,id}.json` (`privacy.account9`), `apps/web/src/legal/legal.ts` (`LEGAL_VERSION`)
- Modify: the privacy page's list renderer if it enumerates `account1`..`account8` by name
- Read-back tables: `apps/web/src/legal/read-back-id.md`, `apps/web/src/i18n/read-back/`

**Interfaces:**
- Produces: `account.signUpNotice`, `account.termsAgree` (contains `{terms}` and `{privacy}`), `account.termsLink`,
  `account.privacyLink`, `account.termsChanged`; `privacy.account9`; `LEGAL_VERSION = '2026-12-27'`.

- [ ] **Step 1:** Write the English lines:
  - `signUpNotice`: "Your account keeps your email address, the ways you sign in and a record of what is done with it,
    so you can sign in and the account stays safe."
  - `termsAgree`: "Accept the {terms} and confirm the {privacy} has been read." (no first person: the copy guard); `termsLink`: "Terms of use";
    `privacyLink`: "Privacy policy" (the pages' own titles).
  - `termsChanged`: "The terms changed since this page opened. Reload the page to read them, then try again."
  - `privacy.account9`: "when the member agreed to the terms, which version of these pages they saw, and the language
    the sign-up page was shown in."
- [ ] **Step 2:** Write id, th, vi, zh (UI) and id (privacy); run the read-back for each locale with the new keys;
  compare Google's English to the English line; fix and re-read any line that drifts; copy each table in place.
- [ ] **Step 3:** Run `npm run -s test:unit`: the i18n parity and legal-page tests pass (they name a missing key).
- [ ] **Step 4:** Commit (`feat(web): sign-up notice and terms lines, read back; the privacy policy lists the acceptance`).

### Task 2: Migration and `email/start` requires the terms

**Files:**
- Create: `migrations/0014_terms_acceptance.sql`
- Modify: `workers/web/src/app/email-routes.ts` (`Start`, `startFrom`, `STORE_CODE_SQL`, `handleEmailStart`)
- Test: `tests/unit/email-start.test.ts`, `tests/integration/email-code.test.ts`

**Interfaces:**
- Produces: `Start.terms: string | null` (null for sign-in and recovery); `email_code.terms_version`,
  `terms_locale`, `terms_at`; table `terms_acceptance` (spec's columns, `ON DELETE CASCADE`, index on `user_id`);
  `one_time_token` gains the same three columns.

- [ ] **Step 1: Failing unit tests** in `email-start.test.ts`:
  - `a sign-up without terms is refused as a bad request, before anything is read or sent` (400, no `DB.batch`, no send)
  - `a sign-up naming other terms answers terms_changed` (`terms: '2026-11-23'` -> 409 `{error:'terms_changed'}`)
  - `a sign-up with terms that are not a string is refused` (`terms: 20261227` -> 400)
  - `a sign-up stores the version, the page's language and the time on its code` (the `STORE_CODE_SQL` bind holds
    `LEGAL_VERSION`, `'th'`, `started`)
  - `a sign-in and a recovery need no terms` (202, code stored with nulls)
  - `a sign-up for an address with an account still answers 202 with the exists mail` (terms given)
- [ ] **Step 2:** Run `npx vitest run --config vitest.unit.config.ts tests/unit/email-start.test.ts`: the new tests
  fail by name.
- [ ] **Step 3:** Write the migration and the code: `startFrom` answers a third state for the 409 (e.g. return
  `'terms_changed'`), validated before the rate limiter's DB work as the closed-sign-up check is.
- [ ] **Step 4:** Unit green; add to `tests/integration/email-code.test.ts`: `a sign-up's code row holds its terms`
  (reads the row back from D1).
- [ ] **Step 5:** Commit.

### Task 3: The acceptance travels to the member

**Files:**
- Modify: `workers/web/src/app/email-routes.ts` (`FIND_CODE_SQL`, `LiveCode`, `STORE_TOKEN_SQL` for sign-up)
- Modify: `workers/web/src/app/setup-identity.ts` (`TOKEN_SQL`, `TokenRow`, the sign-up identity)
- Modify: `workers/web/src/app/finish-setup.ts` (`memberStatements`)
- Test: `tests/unit/email-verify.test.ts`, `tests/unit/setup-identity.test.ts`, `tests/unit/finish-setup.test.ts`,
  `tests/integration/sign-up-finish.test.ts`, `tests/integration/finish-setup.test.ts`

**Interfaces:**
- Consumes: Task 2's columns.
- Produces: `interface TermsAccepted { version: string; locale: Locale; at: number }`; the sign-up `SetupIdentity`
  gains `terms: TermsAccepted`; `memberStatements(env, identity: { userId; email; terms: TermsAccepted }, now)` adds
  `INSERT INTO terms_acceptance (user_id, version, locale, accepted_at)` and `audit` action `terms.accept` (detail
  `{version, locale}`).

- [ ] **Step 1: Failing unit tests:** verify copies the code's three values to the sign-up token's bind; a code with
  null terms verified for sign-up is refused (401, no token stored); setupIdentity's sign-up identity carries `terms`;
  a sign-up token with null terms is refused; `memberStatements` returns the user insert, the acceptance insert
  (bind `userId, version, locale, at`) and both audits.
- [ ] **Step 2:** Run them: fail by name.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Unit green; integration tests `skipping the second step stores the member's acceptance` and
  `finishing with an authenticator stores the member's acceptance` read the `terms_acceptance` row from D1.
- [ ] **Step 5:** Commit.

### Task 4: The member reads their acceptances back

**Files:**
- Modify: `workers/web/src/app/methods.ts` (`METHODS_ROUTES`, `allowedMethod`, `handleMethods`)
- Modify: `workers/web/src/app/router.ts` (`isUnder(pathname, 'terms-acceptances')`)
- Modify: `docs/api/openapi.yaml` (`GET /api/app/terms-acceptances`, 200 schema, 401, 405)
- Test: `tests/unit/methods.test.ts`, `tests/unit/api-contract.test.ts` (no edit: it names the missing path),
  `tests/integration/methods.test.ts`

**Interfaces:**
- Produces: `GET /api/app/terms-acceptances` -> 200 `{acceptances: [{acceptedAt: string (ISO), version: string,
  locale: string}]}`, oldest first; 401 signed out; 405 `allow: GET` otherwise.

- [ ] **Step 1: Failing tests:** methods unit (200 shape from mocked rows, 401, 405); the contract test fails naming the
  path once it is in `METHODS_ROUTES`; integration: a member made by sign-up reads one acceptance.
- [ ] **Step 2:** Run: fail by name. **Step 3:** Implement and document. **Step 4:** Green. **Step 5:** Commit.

### Task 5: The sign-up page

**Files:**
- Modify: `apps/web/src/components/EmailCode.astro` (notice, box, `terms` in the `email/start` body for sign-up,
  `termsChanged` message for 409)
- Modify: `apps/web/src/account/answers.ts` (`startMessage(409) -> 'termsChanged'`) and its unit test
- Test: `tests/end-to-end/site.spec.ts`

**Interfaces:**
- Consumes: Task 1's keys, `LEGAL_VERSION`, `legalPath`.

- [ ] **Step 1: Failing tests (pushed alone, red on CI by name):**
  - Into the existing English skip-second-step journey: the notice text shows; the box is unticked and is the only
    checkbox in `#email-flow`; Send with the box unticked sends no mail and shows no status; the Terms and Privacy
    links point at `/terms` and `/privacy`; the box ticked by a real click, then the journey as before; after the
    account page, `GET /api/app/terms-acceptances` from the page holds one entry with `locale: 'en'` and the version.
  - Every other sign-up journey ticks the box by a real click before Send.
  - New test `joining in Indonesian shows the Indonesian notice and links, and records the Indonesian page`
    (`/id/sign-up`, links `/id/terms` and `/id/privacy`, read-back `locale: 'id'`).
  - Unit: `startMessage(409)` is `'termsChanged'`.
- [ ] **Step 2:** Implement: the link line split on `{terms}`/`{privacy}`; the checkbox `required` inside
  `#email-form`, so the browser's own validation stops an unticked Send.
- [ ] **Step 3:** Green on CI by name in all four browsers; light and dark axe on the step pass (the journey's axe
  check covers the email step too: add it there if it only runs after the code).
- [ ] **Step 4:** Commit; open the PR (`Refs #142`); tick ACs with evidence after merge.

### Task 6: Google and Apple sign-up accept the terms too

Found by the security review of e0219fa: Better Auth's id-token sign-in makes a member for an unknown identity
(implicit sign-up), with no terms and without the sign-up switch (#314).

**Files:**
- Modify: `workers/web/src/auth/better-auth.ts` (`disableImplicitSignUp: true` on `google` and `apple`)
- Modify: `workers/web/src/app/sign-in.ts` (body's optional `terms`; `requestSignUp`; the acceptance rows)
- Modify: `docs/api/openapi.yaml` (`terms` on both sign-in bodies; 403 closed, 409 terms_changed, the no-account answer)
- Test: `tests/unit/sign-in.test.ts` (or the file that holds `handleSignIn`'s tests), `tests/integration/app-sign-in.test.ts`

**Interfaces:**
- `POST /api/app/sign-in/{google,apple}` with no `terms` for an identity with no member: refused, naming
  `no_account` (so the app shows the sign-up notice and asks again with `terms`); with `terms` other than
  `LEGAL_VERSION`: 409 `terms_changed`; with `terms` while sign-ups are closed: 403 `signups_closed`; with the current
  `terms`: `requestSignUp: true`, and a member made by this call gets its `terms_acceptance` row (locale from the
  body's `locale`, default `en`) and `terms.accept` audit; if those writes fail, the new user and its session are
  deleted and the answer is 500.
- An existing member signs in exactly as before, `terms` or not.

- [ ] **Step 1: Failing tests** (unit: each answer above; integration: a first Google sign-in without terms makes no
  user, with terms makes one with one acceptance row). Red on CI by name before the code.
- [ ] **Step 2:** Implement. **Step 3:** Green. **Step 4:** Commit.
