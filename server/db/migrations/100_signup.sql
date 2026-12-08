-- Self-service sign-up and password reset.
-- signup_status: '' for accounts created by an administrator (or demo/bootstrap),
--   'pending_verification' (waiting for the person to confirm their email),
--   'pending_approval' (waiting for an administrator), 'approved', 'rejected'.
ALTER TABLE users ADD COLUMN signup_status TEXT NOT NULL DEFAULT '';
ALTER TABLE users ADD COLUMN email_verified_at TEXT;

-- One-time tokens for email verification and password reset. Only a SHA-256 hash is stored.
CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,                       -- sha256(token)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  purpose TEXT NOT NULL,                     -- verify_email | reset_password
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_auth_tokens_user ON auth_tokens(user_id, purpose);
