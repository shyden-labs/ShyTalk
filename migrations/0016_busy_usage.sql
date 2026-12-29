-- shyden-labs/ShyTalk#428: the busy pause on sign-ups. `usage_reading` caches one UTC day's reading of the Cloudflare
-- account's usage (from its GraphQL Analytics API) for 5 minutes, so a sign-up does not read the API each time.
-- `busy_alert` records that the day's warn (80%) or pause (90%) email went to the operator, so each level mails at
-- most once a day; its primary key is the dedupe. Times are unix milliseconds; `day` is `YYYY-MM-DD` in UTC.
CREATE TABLE usage_reading (
  day TEXT PRIMARY KEY NOT NULL,
  read_at INTEGER NOT NULL,
  workers_requests INTEGER NOT NULL,
  d1_rows_read INTEGER NOT NULL,
  d1_rows_written INTEGER NOT NULL,
  do_requests INTEGER NOT NULL
);

CREATE TABLE busy_alert (
  day TEXT NOT NULL,
  level TEXT NOT NULL CHECK (level IN ('warn', 'pause')),
  sent_at INTEGER NOT NULL,
  PRIMARY KEY (day, level)
);
