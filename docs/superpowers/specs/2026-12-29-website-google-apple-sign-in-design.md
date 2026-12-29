# The website signs in with Google or Apple (shyden-labs/ShyTalk#712)

Written 29 December 2026, in the nonstop run. Self-reviewed; the one open question is parked for Shyden (end of file).

## Intent

A member who joined in the app with Google or Apple can sign in on the website with the same account, without an email
code each time. A Google or Apple account with no ShyTalk account joins from the website by the app's rules (decision
60 as changed 2026-11-10: the website signs up too). The second step from #677 follows either, as it follows the email
code.

## Goals

- "Sign in with Google" and "Sign in with Apple" on the website's sign-in page, all 5 languages, light and dark. A new
  member joins from there too (the sign-up page keeps the email code only: one place to join with a provider is
  enough, YAGNI).
- The existing server routes, `POST /api/app/sign-in/google {idToken}` and `POST /api/app/sign-in/apple {idToken,
  nonce}`, do the work: no second sign-in path on the server.
- A signed-in website visitor holds the same cookie session the email code gives.

## Non-goals

- One Tap, automatic sign-in prompts or any Google or Apple sign-in outside the two buttons.
- TEST and PROD buttons now: their Google client and Apple Services ID are made at release (ruling 27 Dec, Q12). A
  site built for an environment with no web id shows no button for that provider; nothing else changes there.
- Preview hosts (`<ticket>-dev.shytalk.app`): Apple takes no wildcard return URLs and the Google client names
  `https://dev.shytalk.app` only, so the buttons are proven on `dev.shytalk.app`.

## Anti-goals

- A sign-in that works but skips the second step, the terms acceptance, the sign-up switch or the member block.
- A client secret or key in the site or the Worker: ID-token sign-in needs neither.
- Our own imitation of either button: both vendors require their own (Google's branding rules, Apple's Human Interface
  Guidelines).

## Constraints (measured from the code, 29 Dec)

- `workers/web/src/app/sign-in.ts` `handleSignIn` checks the token through Better Auth's `signInSocial` against
  `GOOGLE_CLIENT_IDS` / `APPLE_AUDIENCES`, answers `401 no_account` for an unknown identity that sent no `terms`,
  makes the member when `terms` is the current `LEGAL_VERSION` and sign-ups are open, answers a #677 challenge when the
  member holds a second step, and otherwise `{token, userId}` with no cookie.
- The code sign-ins (`code-sign-in.ts`, `totp-routes.ts`) answer the token AND set Better Auth's signed session cookie
  (`sessionCookie`), so the app and the website share one route. `handleSignIn` is the only sign-in that sets none.
- The site reads per-environment values from the Worker's `wrangler.json` vars at build (`apps/web/src/support.ts`,
  `SHYDESK_ORIGIN`): the web ids follow the same pattern.
- The site's content security policy (`workers/web/src/web.ts`) allows only `'self'` scripts outside the support pages.
- DEV ids (on #712): Google web client `415977447751-f2ccc7lkefoeq5q8na6gemfndlirp2as.apps.googleusercontent.com`
  (origin `https://dev.shytalk.app`), Apple Services ID `app.shytalk.web.dev` (return `https://dev.shytalk.app/sign-in/`).

## Approaches

1. **The vendors' own browser libraries, ID token sent to the existing routes (chosen).** Google Identity Services'
   Sign In With Google button returns an ID token to a callback; Sign in with Apple JS with `usePopup: true` returns
   one in a promise. The page posts it to the route the app uses. Industry standard: both vendors' documented web
   flows for a site that checks ID tokens on its own server. One server path for app and site.
2. Better Auth's redirect (authorization-code) flow, `/api/auth/sign-in/social`. Rejected: it needs each provider's
   client secret (Apple's a signed key) stored in the Worker, and it bypasses ShyTalk's own route, so the terms,
   sign-up switch, second step and audit rows would have to be rebuilt beside it.
3. A ShyTalk-drawn button opening the vendor page by hand. Rejected: against both vendors' branding rules, and more
   code than approach 1.

Adopted without asking (industry standard, per the global rule): approach 1.

## Design

### Server

- `handleSignIn` sets the session cookie beside `{token, userId}` on a plain sign-in, as the code sign-ins do
  (`withSession`). A challenge answer sets none (the second step sets it, as today).
- Each environment's `GOOGLE_CLIENT_IDS` / `APPLE_AUDIENCES` gains its web id where one exists (DEV now). New Worker
  vars `WEB_GOOGLE_CLIENT_ID` and `WEB_APPLE_SERVICES_ID` hold the id the site uses, empty where none exists; a unit
  test checks each non-empty one is also in its environment's accepted list.
- The sign-in page's policy adds exactly what each vendor documents: Google's "Content Security Policy"
  list for GIS (`https://accounts.google.com/gsi/client` script, `https://accounts.google.com/gsi/` frame and connect,
  `https://accounts.google.com/gsi/style` style) and Apple's script host (`https://appleid.cdn-apple.com`), on that
  page only, and only for a provider the environment names. Values read from the vendors' pages 29 Dec are in the plan.

### Site

- `SignIn.astro` renders each provider's button only when the build's environment names its web
  id, beside the email code, with the page's language passed to the vendor (Google `locale`, Apple's per-language
  script path). Light and dark: Google's `theme` (`outline` / `filled_black`) and Apple's `data-color` follow the
  page's colour scheme.
- Apple: the page makes a fresh random nonce per press (Web Crypto) and sends it with the token, as the app does.
- After the route answers, the page goes the same way as the email code: the account page, a #677 second step, or the
  existing messages (`signInRefused`, `memberBlocked`, `tooMany`, `failed`).
- `401 no_account`: the page shows the sign-up notice and the same terms checkbox the email sign-up uses (never
  pre-ticked); ticking it and pressing the provider's button again asks the vendor and sends the new token with `terms`. `403` sign-ups
  closed and `409 terms_changed` show the sign-up page's existing lines. (A Google or Apple ID token is used once;
  asking again is the vendors' flow, not a retry.)
- New lines (the "or" between the two ways in, the no-account notice) go in all 5 languages, each read back by Google
  Cloud Translation before commit, with the per-line writer/reader table.

### Tests (red first, each read failing by name before its code)

- Unit: the cookie on a plain sign-in and none on a challenge; the vars-in-lists check; the page policy per path and
  environment; the page's handling of each answer (pure functions, mocks only).
- Integration (local JWKS issuer, real D1, as `tests/integration/app-sign-in.test.ts`): the cookie session a site
  sign-in leaves is accepted by the account reads the site already makes with the email code's cookie; sign-up with terms from the site's body.
- End-to-end in CI against DEV, real input: each button is drawn, in each language and in light and dark, and a real
  press opens the vendor's own sign-in window naming our DEV client id and return address. What happens inside
  Google's and Apple's windows is the open question below.

## What is left to the builder

Exact file split, the vendor libraries' load order, the names of the new lines, and how the page's colour scheme is
read, all within the above.

## Parked for Shyden

- **How far CI's end-to-end tests go inside Google's and Apple's windows (AC4).** Context (vendor behaviour, not measured here yet): Google refuses
  sign-ins from automated browsers ("This browser or app may not be secure") and Apple asks a second factor on every
  new device, so a CI robot cannot finish a real Google or Apple sign-in; Playwright's own guidance is to avoid
  testing third-party sign-in pages. Industry standard: test up to the provider's door in CI and prove the token path
  with a test issuer (done here in integration tests). Recommended: (a) CI e2e to the vendor's real window, plus one
  real sign-in by each button on DEV measured in Shyden's Chrome (his Google and Apple accounts), recorded on #712.
  Other: (b) a test Google Workspace / Apple account kept for CI, which Google and Apple are likely to block; (c) leave
  AC4 open until a way exists. The build does not wait on this.
