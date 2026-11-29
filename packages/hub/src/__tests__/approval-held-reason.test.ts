import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { approvalRequestSchema } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createAuditLogger } from '../audit-log.js';
import { approvalRoutes } from '../routes/approvals.js';

const TOKEN = 'held-reason-token';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';

describe('approval held_reason and policy history', () => {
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

  const hook = (tool: string, input: unknown) =>
    app.inject({
      method: 'POST',
      url: '/hooks/permission-request',
      headers: { 'x-hook-token': TOKEN },
      payload: { session_id: SESSION_ID, tool_name: tool, tool_input: input, cwd: '/work' },
    });

  it('records an auto-approved request as resolved policy history', async () => {
    await build(100);
    const res = await hook('Read', { file_path: '/x' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toBe(
      JSON.stringify({
        hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } },
      }),
    );

    const rows = db.prepare('SELECT * FROM approval_requests').all() as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.status).toBe('approved');
    expect(row.resolved_by).toBe('policy');
    expect(row.policy_rule_id).toEqual(expect.any(String));
    expect(String(row.held_reason).length).toBeGreaterThan(0);
    expect(Number.isInteger(row.resolved_at)).toBe(true);
    expect(Number.isInteger(row.created_at)).toBe(true);
    expect(Number.isInteger(row.timeout_at)).toBe(true);
    expect(broadcasts).toHaveLength(0);

    const list = await app.inject({ method: 'GET', url: '/api/approvals?status=approved' });
    const [listed] = list.json() as Record<string, unknown>[];
    expect(listed!.held_reason).toBe(row.held_reason);
  });

  it('does not change the hook response when the history insert fails', async () => {
    await build(100);
    db.exec('DROP TABLE approval_requests');
    const res = await hook('Read', { file_path: '/x' });

    expect(res.statusCode).toBe(200);
    expect(res.json().hookSpecificOutput.decision).toEqual({ behavior: 'allow' });
  });

  it('stores a non-empty held_reason on a pending hook request', async () => {
    await build(5000);
    const p = hook('WebFetch', { file_path: '/x' });
    let id = '';
    for (let i = 0; i < 100 && !id; i++) {
      const row = db.prepare("SELECT id FROM approval_requests WHERE status = 'pending'").get() as
        | { id: string }
        | undefined;
      if (row) id = row.id;
      else await new Promise((r) => setTimeout(r, 10));
    }
    expect(id).not.toBe('');

    const detail = await app.inject({ method: 'GET', url: `/api/approvals/${id}` });
    const body = detail.json() as Record<string, unknown>;
    expect(typeof body.held_reason).toBe('string');
    expect((body.held_reason as string).length).toBeGreaterThan(0);

    const parsed = approvalRequestSchema.safeParse(
      Object.fromEntries(Object.entries(body).filter(([, v]) => v !== null)),
    );
    expect(parsed.success).toBe(true);

    await app.inject({
      method: 'POST',
      url: `/api/approvals/${id}/respond`,
      payload: { decision: 'approve' },
    });
    await p;
  });
});
