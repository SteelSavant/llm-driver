import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createAuditLogger } from '../audit-log.js';
import { approvalRoutes } from '../routes/approvals.js';

const TOKEN = 'longpoll-token';
const SESSION_ID = '22222222-2222-4222-8222-222222222222';

describe('PermissionRequest long-poll', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  const broadcasts: unknown[] = [];

  async function build(waitMs: number): Promise<void> {
    db = initDatabase(':memory:');
    app = Fastify();
    await approvalRoutes(app, db, createAuditLogger(db), (m) => broadcasts.push(m), { waitMs });
    await app.ready();
  }

  beforeEach(() => {
    broadcasts.length = 0;
    vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const hook = (tool: string, input: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: 'POST',
      url: '/hooks/permission-request',
      headers: { 'x-hook-token': TOKEN, ...headers },
      payload: { session_id: SESSION_ID, tool_name: tool, tool_input: input, cwd: '/work' },
    });

  async function pendingId(): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const row = db.prepare("SELECT id FROM approval_requests WHERE status = 'pending'").get() as
        | { id: string }
        | undefined;
      if (row) return row.id;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error('no pending approval');
  }

  it('registers unknown session from header machine and returns allow on approve', async () => {
    await build(5000);
    const p = hook('WebFetch', { file_path: '/x' }, { 'x-chq-machine': 'box-1' });
    const id = await pendingId();
    const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(SESSION_ID) as Record<string, unknown>;
    expect(session.machine_id).toBe('box-1');
    expect(session.source).toBe('agent_view');
    expect(session.cwd).toBe('/work');
    expect(broadcasts).toContainEqual(expect.objectContaining({ type: 'approval:requested' }));

    const r = await app.inject({ method: 'POST', url: `/api/approvals/${id}/respond`, payload: { decision: 'approve' } });
    expect(r.statusCode).toBe(200);
    const res = await p;
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
    });
  });

  it('falls back to machine "unknown" for an invalid header', async () => {
    await build(100);
    await hook('WebFetch', {}, { 'x-chq-machine': 'bad machine!' });
    const session = db.prepare('SELECT machine_id FROM sessions WHERE id = ?').get(SESSION_ID) as { machine_id: string };
    expect(session.machine_id).toBe('unknown');
  });

  it('returns deny with message on deny', async () => {
    await build(5000);
    const p = hook('WebFetch', { file_path: '/x' });
    const id = await pendingId();
    await app.inject({
      method: 'POST',
      url: `/api/approvals/${id}/respond`,
      payload: { decision: 'deny', responseText: 'nope' },
    });
    const res = await p;
    expect(res.json()).toEqual({
      hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: 'nope' } },
    });
  });

  it('bulk respond releases the waiter', async () => {
    await build(5000);
    const p = hook('WebFetch', { file_path: '/x' });
    const id = await pendingId();
    await app.inject({
      method: 'POST',
      url: '/api/approvals/bulk/respond',
      payload: { approvalIds: [id], decision: 'deny' },
    });
    const res = await p;
    expect(res.json().hookSpecificOutput.decision).toEqual({
      behavior: 'deny',
      message: 'Denied via Claude HQ',
    });
  });

  it('times out with 200 empty body and non-pending row', async () => {
    await build(150);
    const res = await hook('WebFetch', { file_path: '/x' });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('');
    const row = db.prepare('SELECT status FROM approval_requests').get() as { status: string };
    expect(row.status).toBe('timed_out');
  });

  it('policy auto-approve path is unchanged', async () => {
    await build(100);
    const res = await hook('Read', { file_path: '/x' });
    expect(res.statusCode).toBe(200);
    expect(res.json().hookSpecificOutput.decision.behavior).toBe('allow');
    const rows = db
      .prepare('SELECT status, resolved_by, resolved_at FROM approval_requests')
      .all() as { status: string; resolved_by: string; resolved_at: number | null }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.status).toBe('approved');
    expect(rows[0]!.resolved_by).toBe('policy');
    expect(rows[0]!.resolved_at).not.toBeNull();
  });
});
