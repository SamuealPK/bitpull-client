-- Sign-in (BitPull's library, server/bitpull.js): keep this file as it is.
CREATE TABLE IF NOT EXISTS _bp_users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE,
  name TEXT,
  password_hash TEXT,
  salt TEXT,
  provider TEXT,
  subject TEXT,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS _bp_users_identity ON _bp_users (provider, subject);
CREATE TABLE IF NOT EXISTS _bp_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS _bp_attempts (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS _bp_used_tokens (
  nonce TEXT PRIMARY KEY,
  expires_at BIGINT NOT NULL
);
