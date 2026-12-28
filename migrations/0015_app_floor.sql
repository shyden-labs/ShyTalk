-- shyden-labs/ShyTalk#77: the oldest app version each phone platform may use (plan 6.1 Task 3). An app under its
-- platform's floor is answered 426 on every app route but health, and shows the sealed update screen. No row means no
-- floor. The website has none: it deploys with the server, so it is never older than it. `set_at` is unix
-- milliseconds; `set_by` names who moved it (the staff floor page, Task 4).
CREATE TABLE app_floor (
  platform TEXT PRIMARY KEY NOT NULL CHECK (platform IN ('android', 'ios')),
  min_version TEXT NOT NULL,
  set_at INTEGER NOT NULL,
  set_by TEXT NOT NULL
);
