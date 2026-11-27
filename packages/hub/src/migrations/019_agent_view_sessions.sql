-- Agent-view (claude --bg) sessions ingested from agents.
-- source: 'hub' (spawned by hub) | 'agent_view' (discovered via agent view).
-- The claude_session_id index is NON-unique: resumed hub sessions may share a
-- claude_session_id with their parent. Uniqueness for agent_view rows is
-- enforced by using id = claude session id and upserting ON CONFLICT(id).

ALTER TABLE sessions ADD COLUMN source TEXT NOT NULL DEFAULT 'hub';
ALTER TABLE sessions ADD COLUMN kind TEXT;
ALTER TABLE sessions ADD COLUMN display_name TEXT;
ALTER TABLE sessions ADD COLUMN agent_status TEXT;
ALTER TABLE sessions ADD COLUMN attachable INTEGER;

CREATE INDEX IF NOT EXISTS idx_sessions_claude_session_id ON sessions(claude_session_id);
