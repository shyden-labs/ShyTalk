# Sign-in starts with Google, Apple or an email code; passkeys and codes are a second step

Ticket: shyden-labs/ShyTalk#677. Rulings: Shyden 2026-12-26, *"we will only use google/apple and email sign-in and
registration"*; passkey, authenticator and recovery codes are *"2FA not primary and solo login methods"*; the second
step is **optional: offered at sign-up, never required** ("Optional at sign-up", 2026-12-26). Supersedes the 2026-11-08
ruling that a passkey is the everyday sign-in (#134) and that an email code serves only sign-up and recovery (#133).

## Industry standards adopted

- **The session is issued only after every required factor** (OWASP Multifactor Authentication Cheat Sheet, "Implementing
  MFA"; NIST SP 800-63B-4 §4.2). A first step that needs a second answers a short-lived challenge, never a session.
- **The challenge is short-lived, single-use and bound to one member**: Better Auth's own two-factor plugin, which this
  project's auth library ships, answers `twoFactorRedirect` and keeps a signed challenge for 10 minutes
  (`twoFactorCookieMaxAge`, default 600 s). Adopted: 10 minutes, spent by the right answer.
- **The same reply for known and unknown addresses** (OWASP Authentication Cheat Sheet, "Authentication and Error
  Messages"): `email/start` for a sign-in answers 202 either way, as sign-up and recovery already do.
- **Wrong second-step answers are rate-limited and locked** (OWASP MFA Cheat Sheet, "Rate limiting"): the existing
  `sign_in_lock` rules, keyed by the member's address hash, unchanged.

## What changes

### 1. The first step

| Route | Today | After |
|---|---|---|
| `POST /api/app/sign-in/google`, `/apple` | session | session, or a challenge when the member has a second step |
| `POST /api/app/email/start {purpose:'sign-in'}` | 400 | mails a sign-in code to a member; a non-member's address gets a "no account" mail; both answer 202 |
| `POST /api/app/email/verify {purpose:'sign-in'}` | 400 | session, or a challenge |

A member **has a second step** when they hold a passkey (a `passkey` row) or an authenticator (a `sign_in_method` row). Recovery codes come
with a method and never count alone.

The challenge answer is `200 {secondStep: {challenge, methods}}`, `methods` listing what the member holds
(`passkey`, `totp`, `recovery-code`). The challenge is a random token stored only as its hash in `one_time_token` with
purpose `second-step`, the member's id and `expires_at = now + 10 min`. Google and Apple sign-in make their session inside
Better Auth; when the member has a second step, that session is deleted before the challenge is answered, so none
survives.

### 2. The second step

`sign-in/totp` and `sign-in/recovery-code` take `{challenge, code}` instead of `{email, code}`.
`passkey/sign-in/options` and `/verify` take `{challenge}` too. With no live challenge, each answers the same 401 and
creates no session (#677 AC1). A right answer spends the challenge and starts the session; a wrong one counts against the
member's lock as today; a spent or expired challenge is 401. A passkey whose member is not the challenge's is refused:
the session the plugin made is deleted and the answer is 401.

### 3. Sign-up without a second step

`POST /api/app/sign-up/finish {signUpToken}` spends the sign-up token and makes the member with no method, then a
session. Sign-up still offers a passkey or authenticator first (the existing token routes, unchanged); skipping it
calls `sign-up/finish`. A member adds one later from the account page (existing signed-in routes; the first method gets
recovery codes).

### 4. Recovery

Unchanged: a member who lost their second step proves the address by email code, waits 24 hours, and sets up a new
method. A member with no second step needs no recovery: an email code signs them in.

### 5. Data

Migration `0013_sign_in_purpose.sql` rebuilds `email_code` and `one_time_token` (SQLite cannot alter a `CHECK`) to allow
purposes `sign-in` (email codes) and `second-step` (tokens), copying every row.

### 6. The website

`/sign-in/` (5 languages) asks for the email address, then its code; on a challenge it shows the member's second-step
choices (passkey, authenticator code, recovery code). Sign-up's page offers a passkey or authenticator, and a "Skip for
now" that finishes the account. Every new line goes through the Google read-back table, light and dark proven. Google and
Apple buttons on the website are out of scope (the website has neither today): filed as their own ticket.

### 7. No phone numbers

No route, page or translation offers a phone number or text message (#677 AC4): a unit test reads the app's route table
and every locale's lines for `phone`, `SMS` and `text message`.

## Tests (red first)

- Unit, per route: no challenge → 401 and no session; first step with and without a second step; wrong, replayed and
  expired challenge; another member's passkey; the lock after five wrong codes; email sign-in for known and unknown
  addresses (same reply, same work); `sign-up/finish` with a live, spent and expired token.
- Integration (real D1, R2, Durable Objects, in CI): email sign-in end to end with and without a second step; the
  challenge spent once; Google's session deleted when a second step is due.
- End to end (CI): the website's sign-in in all 5 languages, light and dark, through real typing.

## Out of scope

Google and Apple on the website; the app's screens (plan 6.2); making the second step required (Shyden ruled optional).
