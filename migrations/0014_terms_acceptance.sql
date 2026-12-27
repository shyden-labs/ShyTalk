-- Joining accepts the terms first (shyden-labs/ShyTalk#142,
-- docs/superpowers/specs/2026-12-27-sign-up-terms-acceptance-design.md): the
-- version of the legal pages the sign-up page showed, the page's language and
-- the time travel with the emailed code, then the sign-up token, and are kept
-- for the member once the account is made (UU 27/2022 Art. 24: proof of the
-- acceptance). Other purposes leave the columns empty.

ALTER TABLE email_code ADD COLUMN terms_version TEXT;
ALTER TABLE email_code ADD COLUMN terms_locale TEXT;
ALTER TABLE email_code ADD COLUMN terms_at INTEGER;

ALTER TABLE one_time_token ADD COLUMN terms_version TEXT;
ALTER TABLE one_time_token ADD COLUMN terms_locale TEXT;
ALTER TABLE one_time_token ADD COLUMN terms_at INTEGER;

CREATE TABLE terms_acceptance (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  version TEXT NOT NULL,
  locale TEXT NOT NULL,
  accepted_at INTEGER NOT NULL
);
CREATE INDEX terms_acceptance_user ON terms_acceptance (user_id);
