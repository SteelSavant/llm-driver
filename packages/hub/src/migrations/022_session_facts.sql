-- Session facts: branch, diff stats, outcome summary and reviewed time. pr_url is joined from jobs, not stored.
ALTER TABLE sessions ADD COLUMN branch TEXT;
ALTER TABLE sessions ADD COLUMN head_sha TEXT;
ALTER TABLE sessions ADD COLUMN diff_files INTEGER;
ALTER TABLE sessions ADD COLUMN diff_insertions INTEGER;
ALTER TABLE sessions ADD COLUMN diff_deletions INTEGER;
ALTER TABLE sessions ADD COLUMN outcome_summary TEXT;
ALTER TABLE sessions ADD COLUMN reviewed_at INTEGER;

-- Digest query: finished sessions by ended_at that are not yet reviewed.
CREATE INDEX IF NOT EXISTS idx_sessions_unreviewed_ended
  ON sessions(ended_at) WHERE reviewed_at IS NULL;
