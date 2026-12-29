# Static checks: typecheck, lint, format

Every code file is typechecked, linted and format-checked (issue shyden-labs/repo-template#61). A
finding fails the build: CI's required `checks / verify` job, repo-template's
`checks.yml`, runs each one as a named step before the unit suite. The
pre-commit hook formats and lints the staged files.

| Command | What it runs |
| --- | --- |
| `npm run typecheck` | `tsc --noEmit -p .` over every `.ts` and `.js` file |
| `npm run lint` | ESLint with no warnings allowed |
| `npm run format:check` | Prettier's check; `npm run format` rewrites |

`npm install` (or `npm ci`) installs the hook: the `prepare` script runs
husky, which points git at `.husky/`, and lint-staged runs on the staged files
alone. Nothing runs on push, and the hook runs no test suite: run
`npm run test:unit` by hand before each push, and leave every other suite to CI.

## Settings, and why

- **`tsconfig.json`** is `strict`, with `noUncheckedIndexedAccess` and
  `exactOptionalPropertyTypes`. Node runs these files by stripping types, so
  nothing is emitted and only erasable syntax is allowed
  (`erasableSyntaxOnly`). Relative imports name their `.ts` file, as Node
  needs (`nodenext`).
- **`eslint.config.js`** starts from Shyden Labs' shared settings,
  `@shyden-labs/eslint-config` (shyden-labs/repo-template#391): `@eslint/js`
  recommended and typescript-eslint's `strictTypeChecked`, with type
  information, an unused disable comment as an error, and two named options:
  `restrict-template-expressions` allows numbers (`` `line ${n}` ``), and
  `no-unused-vars` ignores rest siblings. ShyTalk only adds to them, never
  loosening one: its ignored folders, and a default project for the Astro
  config, which sits outside `tsconfig.json`. The config is `.js` because
  ESLint needs the `jiti` package to load a `.ts` config.
- **Prettier** takes the same package's settings (`"prettier"` in
  `package.json`): width 140 with single quotes.
  `.prettierignore` leaves out files that tools write (`package-lock.json`,
  `coverage/`) and Markdown, which is prose kept as written.

## When a check finds something

Fix it in the code. A disable comment, a `@ts-ignore` or an `as any` hides the
finding; a cast is used only to state an invariant the types cannot see, with a
comment saying what it is.

No exemption exists: a disable comment, or a rule loosened in
`eslint.config.js`, needs the operator's ruling first.

`tests/unit/static-checks.test.ts` pins the scripts, the hook and
these settings; `tests/unit/lint-config.test.ts` pins the lint config's own
choices.
