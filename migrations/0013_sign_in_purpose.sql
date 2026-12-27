-- Email codes sign in, and a second step's challenge is a one-time token
-- (shyden-labs/ShyTalk#677,
-- docs/superpowers/specs/2026-12-26-second-step-sign-in-design.md). SQLite
-- cannot change a CHECK, so each table is rebuilt with every row copied and
-- its indexes made again.

CREATE TABLE email_code_new (
  id INTEGER PRIMARY KEY,
  address_hash TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-up', 'recovery', 'sign-in')),
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  wrong_tries INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
INSERT INTO email_code_new (id, address_hash, purpose, code_hash, expires_at, wrong_tries, created_at)
  SELECT id, address_hash, purpose, code_hash, expires_at, wrong_tries, created_at FROM email_code;
DROP TABLE email_code;
ALTER TABLE email_code_new RENAME TO email_code;
CREATE INDEX email_code_address ON email_code (address_hash, purpose);
CREATE INDEX email_code_expiry ON email_code (expires_at);

-- Sign-up tokens hold the confirmed address; recovery tokens hold the member;
-- second-step challenges hold both, for 10 minutes.
CREATE TABLE one_time_token_new (
  token_hash TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('sign-up', 'recovery', 'second-step')),
  user_id TEXT,
  email TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
);
INSERT INTO one_time_token_new (token_hash, purpose, user_id, email, expires_at, used_at)
  SELECT token_hash, purpose, user_id, email, expires_at, used_at FROM one_time_token;
DROP TABLE one_time_token;
ALTER TABLE one_time_token_new RENAME TO one_time_token;
CREATE INDEX one_time_token_expiry ON one_time_token (expires_at);
CREATE INDEX one_time_token_user ON one_time_token (user_id, purpose);
