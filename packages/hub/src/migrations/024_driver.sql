-- Driver state store (DRV-002). Projects live in YAML, so no foreign keys.

CREATE TABLE driver_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  state TEXT NOT NULL,
  reason TEXT,
  resume_at INTEGER,
  updated_at INTEGER NOT NULL
);

-- Fail safe: a fresh hub never launches until the user presses Start.
INSERT INTO driver_state (id, state, reason, resume_at, updated_at)
VALUES (1, 'STOPPED', 'manual', NULL, CAST(strftime('%s', 'now') AS INTEGER));

CREATE TABLE driver_projects (
  project_id TEXT PRIMARY KEY,
  state TEXT NOT NULL,
  current_session_id TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE driver_sessions (
  session_id TEXT PRIMARY KEY,
  claude_session_id TEXT,
  project_id TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  ended_at INTEGER,
  outcome TEXT
);
CREATE UNIQUE INDEX idx_driver_sessions_claude
  ON driver_sessions(claude_session_id) WHERE claude_session_id IS NOT NULL;
CREATE INDEX idx_driver_sessions_project ON driver_sessions(project_id);

CREATE TABLE held_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  session_id TEXT,
  reason TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  resolution TEXT
);
CREATE INDEX idx_held_items_project ON held_items(project_id, resolved_at);
