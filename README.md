# ShyTalk

[![Shyden's coding progress](https://shyden-labs.github.io/hands-on/card.svg)](https://progress.shyden.co.uk)

Learn languages and cultures by talking.

Progress to launch: [ShyTalk: the road to launch](https://claude.ai/artifact/K58mvus5Tnn6e1D25KvLYT).

ShyTalk is a friendly place to learn languages and cultures by talking with people around the world. It is about language and cultural exchange, never dating, and strict community rules keep it welcoming for every learner. ShyTalk is made by Shyden Labs ([shyden.co.uk](https://shyden.co.uk)); the app is coming to the App Store and Google Play, and the website to [shytalk.app](https://shytalk.app).

## Where things live

| Folder | What it holds |
| --- | --- |
| `apps/web` | The website (Astro): the home page, closed testing, sign-up, sign-in, the account page and the legal pages, in English, Indonesian, Thai, Vietnamese and Chinese. |
| `workers/web` | The site's Cloudflare Worker: it serves the built pages and answers `/api/*`, including sign-in (Better Auth), passkeys, authenticator apps, recovery codes and the closed-testing form. |
| `workers/door` | The front doors at test.shytalk.app and dev.shytalk.app: each passes every request to its environment's Worker with that environment's door secret, which the Worker requires. |
| `packages/environment` | The checks every Worker shares: the door secret and the marker that ties each Worker to its own database. |
| `packages/mail` | The rules for the mail ShyTalk sends, and how a send's result is read. |
| `packages/ui-document` | The app's UI document (menus, colours, sizes and words sent by the server) and its validation. |
| `migrations` | The database (Cloudflare D1) migrations, applied by each deploy. |
| `tests/unit` | Unit tests: fast, in-process, with every outside service stood in. |
| `tests/integration`, `tests/end-to-end`, `tests/phones` | Integration tests, the browser end-to-end suite (Chromium, Firefox, WebKit and Edge) and the real-phone runs. |
| `scripts` | Tools for CI, the dependency audit, releases and the project board. |
| `docs` | How the board, releases, SonarCloud and the static checks work. |
| `brand` | The ShyTalk icon and wordmark. |

## Checks

Install, then run the checks this Mac runs. Every other suite runs in CI through a pull request.

```sh
node scripts/npm-ci.ts   # install exactly what package-lock.json names
npm run test:unit        # unit tests
npm run typecheck        # TypeScript, strict
npm run lint             # ESLint, no warnings allowed
npm run format:check     # Prettier
```

Work happens on one branch per ticket from `develop`, squash-merged once CI is green; a release is a `vX.Y.Z` tag on `develop`, which deploys TEST, and production deploys that tag after every check is green and Shyden approves (`docs/release-process.md`). Tickets live on the [ShyTalk Stories board](https://github.com/orgs/shyden-labs/projects/5) (`docs/project-board.md`).

## After each deploy

The smoke runs after a deploy has finished, never before a merge, to prove the environment just deployed is healthy (Shyden, 2026-11-30). Pre-merge suites are called end-to-end, journey or integration, never smoke, and `tests/unit/no-smoke-before-merge.test.ts` fails if anything before a merge uses the word.

- **When it runs.** `deploy-dev.yml` calls `.github/workflows/smoke.yml` as its last job, `smoke-dev`, with the address the deploy step wrote. A failed smoke fails the deploy run, naming each check that broke and what it got. TEST and production deploys will call the same workflow (shyden-labs/ShyTalk#597). A pull request's deploy rehearsal runs it against `tests/fixtures/smoke-site`, served on 127.0.0.1.
- **What it checks.** `smoke-checks.json` lists a few fast checks: `ceilingSeconds` (1 to 300) and `checks`, each with a unique `name` and a `path` starting with one `/`. The kinds are `page` (the page answers 200 and holds `marker`), `signin` (the same, and it holds a sign-in form) and `ready` (in headless Chromium, the element with `role` and accessible name `label` comes to read `text`). A `ready` check can instead name a CSS `selector` (with no `role`, `label` or `text`): it passes once a matching element is on the page, and a failure lists the `data-state` of every element that has one. For another product's embedded piece, use the `selector` form with the hook that product promises, which stays the same in every language: ShyTalk's support page checks ShyDesk's piece with `shydesk-support[data-state="ready"]`. All checks run at once under one ceiling, with no retry, and no redirect is followed.
- **DEV doors.** The deploy says whether its address sits behind a DEV door: `smoke.yml`'s `dev-door` input, which `deploy-dev.yml` sets true on a real deploy and false on the rehearsal. Behind a door the smoke first swaps the `dev` environment's Access service token (secrets `DEV_ACCESS_CLIENT_ID` and `DEV_ACCESS_CLIENT_SECRET`, variable `DEV_PASS_SIGNIN`) for a 1-hour machine pass for that host alone (`scripts/smoke-pass.ts`), before anything is installed. The pass is masked, sent as `X-Dev-Pass` to that host only, and set in the browser as a `__Host-devpass` cookie for that host only. It is never printed.

## Licence

Code: Apache-2.0 (`LICENSE`, `NOTICE`). The ShyTalk name and brand: see `TRADEMARKS.md`.
