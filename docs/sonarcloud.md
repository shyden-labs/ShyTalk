# SonarCloud

Every repository runs SonarCloud on every pull request, and a failed quality
gate blocks it (issue shyden-labs/repo-template#27). Shyden, 2026-10-18: *"it needs to check. we
discussed this already before and i told you to make sure we check the results
and fail the workflow if it fails"*, after *"don't pass if it doesn't run"*.
Then, asked how: every project adopts SonarCloud, blocking.

## How it runs

- `.github/workflows/pull-request.yml` calls repo-template's `sonarcloud.yml`
  after the checks. It fails when `SONAR_TOKEN` is missing, then scans, reading
  the coverage report the checks uploaded in the same run.
- The gate is SonarCloud's own check, `SonarCloud Code Analysis`, posted by its
  GitHub App and required by `main`'s ruleset: no step of ours reads the gate.
- `sonar-project.properties` holds the settings that are ShyTalk's own.
- `tests/unit/workflow-honesty.test.ts` refuses, in every workflow, a swallowed
  failure (`|| true`, `|| exit 0`, `|| :`, `continue-on-error: true`) and a step
  gated on the token.

## One-time setup for a new repository

1. On [sonarcloud.io](https://sonarcloud.io), sign in with GitHub, open the
   `shyden-labs` organisation, choose **Analyze new project**, and pick the
   repository. Note the project key (usually `shyden-labs_<repo>`).
2. In the project, open **Administration → Analysis Method** and turn
   **Automatic Analysis** off: CI runs the scan.
3. In **Administration → New Code**, set the new-code definition to
   **Previous version**, or to the branch your project diffs against.
4. Under **My Account → Security**, generate a token.
5. In the GitHub repository, open **Settings → Secrets and variables →
   Actions** and add it as `SONAR_TOKEN`. Then do the same under **Dependabot**
   secrets: Dependabot pull requests don't receive Actions secrets, and they
   are scanned too.
6. Call the workflow from `pull-request.yml`, as ShyTalk's does, and make
   `sonarcloud / sonarcloud` and `SonarCloud Code Analysis` required checks on
   `main`.
