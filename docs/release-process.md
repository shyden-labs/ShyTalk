# How a ticket reaches production (shyden-labs/ShyTalk#597)

ShyTalk releases the way every Shyden Labs project does, as Shyden ruled on
2026-11-29 (shyden-labs/repo-template#231). There are three environments:

- **DEV**: the work in progress on `develop`, possibly several tickets at once,
  behind the DEV pass.
- **TEST**: a release believed to be stable, for beta testing before it goes
  live. It is identical to production but has its own database.
- **PROD**: what the public uses. `main` always holds exactly this.

DEV and TEST deploy with no approval. Only the production deploy waits for
Shyden, and only once every automated check on the release is green.

`main` is the default branch, because it holds the stable, live code.
`develop` is where work happens. There are no release branches: a release is
a version tag.

## Steps

1. **A ticket gets its own branch off develop.** One branch per ticket, named
   `<type>/<issue>-<slug>`. Tests are written first and seen failing, then the
   code. Every branch takes `main` in, by a merge and never a rebase
   (shyden-labs/repo-template#236): before each push the pre-push hook merges
   `origin/main` into a branch that lacks it and stops, so the next push runs
   every check on the merged code; a conflict stops it naming the files. Then
   it waits its turn in the machine-wide queue and runs format, lint and
   typecheck. CI fails any pull request whose branch lacks `origin/main`.
2. **Its pull request is squash-merged into develop when every check is
   green.** CI (`ci.yml`) runs the unit, integration and end-to-end suites,
   coverage and SonarCloud on the pull request. A session merges it without
   asking once every check has passed on the pull request's head commit, as
   one commit per ticket.
3. **develop deploys to DEV.** Every push to `develop` deploys DEV
   (`deploy-dev.yml`), with no approval. When the deploy finishes, the smoke
   checks DEV is healthy, and a failed smoke fails the deploy.
4. **Shyden says when to release.** A session cuts a release only when Shyden
   asks, or asks him once a milestone's tickets are all closed and `develop`
   is green. A release is a semantic version tag, `vX.Y.Z`, on a `develop`
   commit: the first number for a breaking change, the second for a new
   feature, the third for a fix. Versions only go up, including releases that
   never reach production.
5. **The tag deploys to TEST.** Pushing the tag runs `deploy-test.yml`: it
   refuses a tag on a commit neither `develop` nor `main` holds, deploys that
   commit to TEST with no
   approval, and publishes a GitHub pre-release for the tag holding two change
   logs since the previous release (`scripts/changelog.ts`): a technical one
   (each ticket's squashed commit and its ticket) and one in plain English
   (each ticket's story).
6. **TEST is tested.** The end-to-end suites run against TEST, and the full
   device run (every phone and browser) posts its result on the tag's commit.
   Beta testing happens here.
7. **A bad release is never promoted.** It stays on TEST and never goes live.
   The fix goes forward on `develop` and ships as a new tag, whose change logs
   say what changed since the bad one.
8. **Production waits for every check, then for Shyden.** `deploy-prod.yml`
   is started by hand from `main` with the tag. Its first job
   (`scripts/prod-gate.ts`) refuses, naming each one, while any check listed
   in `release-checks.json` is missing or red on the tag's commit, or the
   commit is on neither `develop` nor `main`. Only then
   does the deploy job reach the `production` environment and wait for
   Shyden's one approval. It deploys exactly the commit the gate judged
   (refusing a tag moved since) with the same website
   script TEST uses (database, UI document, Worker and its secrets), puts the
   mail secrets, and deploys the TEST and DEV front doors, which live in the
   production account.
9. **main moves to the live tag.** After the deploy, the same job
   (`scripts/promote.ts`) fast-forwards `main` to the tag as ShyTalk's App
   (never a force push), and marks the GitHub release as the latest, with
   both change logs since the previous release that went live. Nothing
   deploys on a push to `main`.
10. **Security fixes from Dependabot land on main first.** GitHub opens
    Dependabot's security pull requests only against the default branch, and
    CI refuses any other pull request into `main`. Each one is released from
    `main` the same way: tag, TEST, every check, Shyden's approval. `main` then
    reaches `develop` through the next branch that takes it in, whose pull
    request lands as a merge commit, never a squash, so `main`'s history stays
    inside `develop` and the next release can still fast-forward `main` (the
    git-flow standard). That is the only merge commit `develop` takes: CI
    refuses one that brings nothing from `main`. Routine version updates
    target `develop`.
11. **A rollback redeploys the previous good tag.** When fixing forward is too
    slow, Shyden approves a production deploy of the last good tag, through
    the same job. `main` never moves backwards. An open issue tracks the
    rollback until a fixed tag goes live. An urgent fix otherwise takes the
    normal path above.

## Rehearsals

Every pull request rehearses both production jobs on a local tag over
`develop`, in `production-rehearsal`, an environment that holds nothing: the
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

`scripts/branch-rules-setup.ts` sets them, and Shyden runs it with admin
rights: `node scripts/branch-rules-setup.ts shyden-labs/ShyTalk --app-id <the
App id> <each required check>`.

- `develop`: pull requests only, by squash or by the merge commit that brings
  `main` in, with every required check run on an up-to-date branch.
- `main`: no deletion, no force push and signed commits, with no one let past.
- `main-merges`: pull requests by merge commit only, with every required
  check; only ShyTalk's App passes it, to fast-forward `main` to a release.
- Each required check is taken from GitHub Actions alone.
