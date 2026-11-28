-- Attention inbox: one open item per (session, reason); resolved items kept as history.
-- last_activity_at already exists on sessions (002); only attention_state is added.

CREATE TABLE IF NOT EXISTS attention_items (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  state TEXT NOT NULL,
  reason TEXT NOT NULL,
  summary TEXT NOT NULL,
  last_assistant_message TEXT,
  notification_type TEXT,
  waiting_for TEXT,
  error TEXT,
  auto_continue_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_attention_open_session_reason
  ON attention_items(session_id, reason) WHERE resolved_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_attention_session ON attention_items(session_id, resolved_at);
CREATE INDEX IF NOT EXISTS idx_attention_open ON attention_items(resolved_at, created_at);

ALTER TABLE sessions ADD COLUMN attention_state TEXT;
