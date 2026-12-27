# Plan 6.1a: the document's screens and the version floor

Approved by Shyden on 26 December 2026 as its own plan, to build now: Tasks 2 to 4 of
[plan 6.1](2026-11-22-plan-06-1-app-and-server-screens.md). The other tasks of plan 6.1 (1 and 5 to 12) need the phones
and stay unapproved.

| Task | Plan 6.1 section | Story |
| --- | --- | --- |
| 2 | Task 2: The document's screens, schema version 2 | shyden-labs/ShyTalk#432 |
| 3 | Task 3: The version floor on every app route | shyden-labs/ShyTalk#77 (AC 1-2) |
| 4 | Task 4: Staff permissions and the floor page | shyden-labs/ShyTalk#77 (AC 3-4) |

Each task is built on its own branch from a fresh `origin/develop`, with its tests written and seen failing first. The
scratch pull request shyden-labs/ShyTalk#315 is a reference only: nothing is copied from it.

Where a story's acceptance criteria ask for more than the plan, the story wins. For Task 2, #432 AC3 (a version 1
document still validates through a migration) differs from the plan, which refuses version 1. That question is with
Shyden (shyden-labs/ShyTalk#432, 26 December), and the version 1 handling waits for his answer.
