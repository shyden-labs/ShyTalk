# Sign-up: notice and terms acceptance (shyden-labs/ShyTalk#142)

Status: self-approved 2026-12-27 (nonstop run; Shyden's ruling on #142, 2026-12-26: "Contract basis (Recommended)").

## Intent

A new member sees, before giving their email address, what the account keeps and why, with links to the privacy
policy and the terms in their language. They agree to the terms by ticking a box before any code is sent. The server
keeps proof of each acceptance (UU 27/2022 Art. 24): when, which version of the legal pages, and in which language.
The account rests on the contract (the terms), as the privacy policy already says ("The legal basis is providing the
account the member asked for"), so consent is asked only for optional purposes, and there are none today.

## Goals

- The website's sign-up step (all five languages) shows the notice and an unticked, required box: "Accept the Terms of
  use and confirm the Privacy policy has been read" (no first person, as public copy asks), each name a link (`legalPath`: `/id/...` for `id`, English otherwise).
- `POST /api/app/email/start` with purpose `sign-up` is refused unless it carries `terms: <LEGAL_VERSION>`.
- The acceptance (time, version, the language of the page) travels with the emailed code, then the sign-up token, and
  is stored in a new `terms_acceptance` table when the member is made, in the same batch as `CREATE_USER_SQL`.
- A member reads their own acceptances back: `GET /api/app/terms-acceptances` (signed in) answers
  `{acceptances: [{acceptedAt, version, locale}]}`. It is in the OpenAPI spec and the contract test.
- The privacy policy (en and id) lists the acceptance record among what the account keeps; `LEGAL_VERSION` moves to the
  date of that change.
- A test pins that the sign-up step asks no consent: exactly one checkbox (the terms), unticked.

## Non-goals

- Optional-purpose consent (none exists; AC4 pins that none is asked).
- The app's sign-up screen (plan 6.2; the app has no code yet). The API requirement holds for it when it comes.
- Re-accepting changed terms for existing members (a later story when the terms change after launch; never released,
  so DEV members made before this simply have no row).
- Showing acceptances on the account page.

## Anti-goals

- A pre-ticked box, or "by continuing you agree" wording (browsewrap) instead of an explicit action.
- Storing more personal data than the account holds: no internet address, no device description, no copy of the text.
- Answering differently for an address that already has an account (the existing no-enumeration behaviour stays).

## Approaches

1. **Chosen: the box on the email step, carried by the server.** The notice is shown when the email address is
   collected (GDPR Art. 13 and UU 27/2022 Art. 21: information at collection), the explicit act comes before the
   server keeps anything, and the server refuses a sign-up without it. Industry standard: clickwrap with an unticked
   box (ICO guidance on consent and contracts; US case law, e.g. Berkson v. Gogo 2015, Meyer v. Uber 2017, favours an
   explicit act next to visible links).
2. Acceptance at the last step ("Agree and create account" on each of the three finish buttons). The address would be
   collected before the notice; three buttons to change; rejected.
3. "By continuing you agree" text without a box. Weaker proof of an explicit act, and AC1 asks for one; rejected.

## Design

- **Version:** `LEGAL_VERSION` (apps/web/src/legal/legal.ts) is the version. The page sends the value it was built
  with; the Worker compares it to its own. A mismatch (a page opened before a deploy) answers 409
  `{error: 'terms_changed'}`, and the page says to reload. A missing or non-string value answers 400 as any bad body.
- **Migration 0014** (renumbered if #77's `0014_app_floor.sql` lands first): `email_code` and `one_time_token` gain
  `terms_version TEXT`, `terms_locale TEXT`, `terms_at INTEGER` (null for other purposes); new table
  `terms_acceptance (id INTEGER PRIMARY KEY, user_id TEXT NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  version TEXT NOT NULL, locale TEXT NOT NULL, accepted_at INTEGER NOT NULL)` with an index on `user_id`, as the
  session, account and passkey tables tie their rows to the member.
- **email/start** stores the three values on the sign-up code row (`terms_at` = the request's time).
  **email/verify** copies them from the spent code to the sign-up token. **setupIdentity** reads them with the token;
  **memberStatements** adds the `terms_acceptance` insert and `audit` `terms.accept` (detail: version, locale).
- **Copy:** new `account.signUpNotice`, `account.termsAgree` (with `{terms}` and `{privacy}` link slots),
  `account.termsChanged`, in en, id, th, vi, zh; every line read back by Google before commit. Privacy policy:
  `privacy.account9` in en and id, read back.

## Left to the builder

Exact SQL, how the link slots are rendered (split the line on the slots, so no HTML lives in the translations), and
test placement (unit for parsing and statements, integration for the carried acceptance and the read-back route,
end-to-end for the page in `id` and `en` through real input).
