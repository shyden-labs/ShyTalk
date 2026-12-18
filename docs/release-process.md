# How a ticket reaches production (shyden-labs/ShyTalk#597)

ShyTalk releases the way every Shyden Labs project does, as Shyden ruled on
2026-11-29 (shyden-labs/repo-template#231). There are three environments:

- **DEV**: the work in progress on `main`, possibly several tickets at once,
  behind the DEV pass.
- **TEST**: a release believed to be stable, for beta testing before it goes
  live. It is identical to production but has its own database.
- **PROD**: what the public uses: the release GitHub marks latest.

DEV and TEST deploy with no approval. Only the production deploy waits for
Shyden, and only once every automated check on the release is green.

There is one long-lived branch, `main`, and a release is a version tag on it.
Nothing reaches `main` but a merged pull request.

## Steps

1. **A ticket gets its own branch off main.** One branch per ticket, named
   `<type>/<issue>-<slug>`. Tests are written first and seen failing, then the
   code. The pre-commit hook formats and lints the staged files.
2. **Its pull request is squash-merged into main when every check is green.**
   `pull-request.yml` calls repo-template's checks at one release (build,
   format, lint, types, unit tests with coverage, integration, dependency
   review, title, SonarCloud and the workflow checks), and `web-e2e.yml` runs
   the end-to-end suite on each browser. A session merges it without asking
   once every check has passed on the pull request's head commit, as one
   commit per ticket. Dependabot's patch and minor updates merge themselves.
3. **main deploys to DEV.** Every push to `main` deploys DEV
   (`deploy-dev.yml`), with no approval. When the deploy finishes, the smoke
   checks DEV is healthy, and a failed smoke fails the deploy.
4. **Shyden says when to release.** A session cuts a release only when Shyden
   asks, or asks him once a milestone's tickets are all closed and `main`
   is green. A release is a semantic version tag, `vX.Y.Z`, on a `main`
   commit: the first number for a breaking change, the second for a new
   feature, the third for a fix. Versions only go up, including releases that
   never reach production.
5. **The tag deploys to TEST.** Pushing the tag runs `deploy-test.yml`: it
   refuses a tag on a commit `main` does not hold, deploys that
   commit to TEST with no
   approval, and publishes a GitHub pre-release for the tag holding two change
   logs since the previous release (`scripts/changelog.ts`): a technical one
   (each ticket's squashed commit and its ticket) and one in plain English
   (each ticket's story).
6. **TEST is tested.** The end-to-end suites run against TEST, and the full
   device run (every phone and browser) posts its result on the tag's commit.
   Beta testing happens here.
7. **A bad release is never promoted.** It stays on TEST and never goes live.
   The fix goes forward on `main` and ships as a new tag, whose change logs
   say what changed since the bad one.
8. **Production waits for every check, then for Shyden.** `deploy-prod.yml`
   is started by hand from `main` with the tag. Its first job
   (`scripts/prod-gate.ts`) refuses, naming each one, while any check listed
   in the tag's `release-checks.json` is missing or red: `required` on the
   tag's commit, `pullRequest` on the pull request it was merged from, since a
   squash merge is a new commit. It also refuses a commit `main` does not
   hold. Only then
   does the deploy job reach the `production` environment and wait for
   Shyden's one approval. It deploys exactly the commit the gate judged
   (refusing a tag moved since) with the same website
   script TEST uses (database, UI document, Worker and its secrets), puts the
   mail secrets, and deploys the TEST and DEV front doors, which live in the
   production account.
9. **The release is marked live.** After the deploy, the same job
   (`scripts/promote.ts`) marks the GitHub release as the latest as ShyTalk's
   App, with both change logs since the previous release that went live.
   Nothing deploys production on a push to `main`.
10. **Security fixes from Dependabot** open against `main` like every other
    pull request, and are released the same way: tag, TEST, every check,
    Shyden's approval.
11. **A rollback redeploys the previous good tag.** When fixing forward is too
    slow, Shyden approves a production deploy of the last good tag, through
    the same job. An open issue tracks the
    rollback until a fixed tag goes live. An urgent fix otherwise takes the
    normal path above.

## Rehearsals

Every pull request rehearses both production jobs on a local tag over
`main`, in `production-rehearsal`, an environment that holds nothing: the
Workers are only bundled, and nothing moves or is published. The TEST deploy
rehearses the same way in `test-rehearsal`. A hand-started `deploy-prod` run
with `rehearsal` ticked checks a real tag without deploying it.

## Where the secrets live

Each environment holds its own secrets, listed per environment in
`.github/release-secrets.json`; each deploy's first step after Node is set up
fails, naming each one missing, before anything installs. The App's client id
(`APP_CLIENT_ID`) and its production-only private key (`APP_PRIVATE_KEY`)
live in `production` alone.

## Branch rules

repo-template's `scripts/repo-setup.ts` sets them, and Shyden runs it with
admin rights (repo-template's `docs/adopting.md`, step 5). `main` takes pull
requests only, by squash only, with every required check run on an up-to-date
branch, and refuses force pushes and deletion, with no one let past.
