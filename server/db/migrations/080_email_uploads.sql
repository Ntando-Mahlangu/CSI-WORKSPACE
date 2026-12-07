-- Email notifications: an outbox the sender drains, so notify() never blocks on the network.
CREATE TABLE email_outbox (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_text TEXT NOT NULL,
  body_html TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'immediate',   -- immediate | digest | test
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | sent | failed | skipped
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  next_attempt_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  sent_at TEXT
);
CREATE INDEX idx_email_outbox_status ON email_outbox(status, next_attempt_at);
CREATE UNIQUE INDEX idx_email_outbox_dedupe ON email_outbox(user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- Notifications already delivered by an immediate email are left out of the daily digest.
ALTER TABLE notifications ADD COLUMN emailed_at TEXT;

-- Uploaded files (stored on the server's disk); link-only attachments leave these NULL.
ALTER TABLE attachments ADD COLUMN storage_key TEXT;
ALTER TABLE attachments ADD COLUMN file_name TEXT;
ALTER TABLE attachments ADD COLUMN mime_type TEXT;
ALTER TABLE attachments ADD COLUMN size_bytes INTEGER;
