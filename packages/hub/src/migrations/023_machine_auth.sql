-- Subscription auth preflight (SUB-003): latest result reported by the agent. NULL = not reported yet.
ALTER TABLE machines ADD COLUMN auth_status TEXT;
ALTER TABLE machines ADD COLUMN auth_unsafe INTEGER;
ALTER TABLE machines ADD COLUMN auth_checked_at INTEGER;
