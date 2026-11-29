import { describe, it, expect, beforeEach } from 'vitest';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { pruneApprovalHistory } from '../approvals/history-retention.js';

const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const NOW = 2_000_000_000;
const DAY = 86400;

describe('pruneApprovalHistory', () => {
  let db: Database.Database;

  const insert = (id: string, status: string, resolvedBy: string | null, resolvedAt: number | null): void => {
    db.prepare(
      `INSERT INTO approval_requests
       (id, session_id, machine_id, request_type, source, tool_name, tool_input,
        risk_level, status, resolved_by, timeout_seconds, timeout_action, timeout_at,
        created_at, resolved_at)
       VALUES (?, ?, 'm1', 'permission', 'hook', 'Read', '{}', 'low', ?, ?, 0, 'deny', ?, ?, ?)`,
    ).run(id, SESSION_ID, status, resolvedBy, NOW, NOW - 100 * DAY, resolvedAt);
  };

  beforeEach(() => {
    db = initDatabase(':memory:');
    db.prepare("INSERT INTO machines (id, last_seen, status) VALUES ('m1', ?, 'offline')").run(NOW);
    db.prepare(
      `INSERT INTO sessions (id, machine_id, prompt, cwd, status, source, started_at, last_activity_at)
       VALUES (?, 'm1', '', '/work', 'running', 'agent_view', ?, ?)`,
    ).run(SESSION_ID, NOW, NOW);
  });

  it('deletes only old policy-resolved rows', () => {
    insert('old-policy', 'approved', 'policy', NOW - 40 * DAY);
    insert('new-policy', 'approved', 'policy', NOW - 5 * DAY);
    insert('old-user', 'approved', 'user', NOW - 40 * DAY);
    insert('old-pending', 'pending', null, null);

    const deleted = pruneApprovalHistory(db, 30, NOW);

    expect(deleted).toBe(1);
    const ids = (db.prepare('SELECT id FROM approval_requests ORDER BY id').all() as { id: string }[]).map(
      (r) => r.id,
    );
    expect(ids).toEqual(['new-policy', 'old-pending', 'old-user']);
  });
});
