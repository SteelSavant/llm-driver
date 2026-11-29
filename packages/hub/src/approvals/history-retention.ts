import type Database from 'better-sqlite3';

const SECONDS_PER_DAY = 86400;

/**
 * Deletes policy-resolved approval history rows older than the retention window.
 * Pending rows and rows resolved by a user or by timeout are never deleted.
 * @param db - Hub database
 * @param maxAgeDays - Retention window in days
 * @param now - Current Unix epoch seconds (defaults to the clock)
 * @returns Number of rows deleted
 */
export function pruneApprovalHistory(
  db: Database.Database,
  maxAgeDays: number,
  now: number = Math.floor(Date.now() / 1000),
): number {
  const cutoff = now - maxAgeDays * SECONDS_PER_DAY;
  return db
    .prepare(
      "DELETE FROM approval_requests WHERE resolved_by = 'policy' AND status != 'pending' AND resolved_at < ?",
    )
    .run(cutoff).changes;
}
