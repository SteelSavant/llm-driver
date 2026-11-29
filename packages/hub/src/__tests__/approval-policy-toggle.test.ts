import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createAuditLogger } from '../audit-log.js';
import { approvalRoutes } from '../routes/approvals.js';

const TOKEN = 'policy-toggle-token';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';

describe('PATCH /api/approval-policies/:id', () => {
  let app: FastifyInstance;
  let db: Database.Database;

  beforeEach(async () => {
    vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
    db = initDatabase(':memory:');
    app = Fastify();
    await approvalRoutes(app, db, createAuditLogger(db), () => {}, { waitMs: 50 });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const hookRead = () =>
    app.inject({
      method: 'POST',
      url: '/hooks/permission-request',
      headers: { 'x-hook-token': TOKEN },
      payload: { session_id: SESSION_ID, tool_name: 'Read', tool_input: { file_path: '/x' }, cwd: '/w' },
    });

  const patch = (id: string, payload: unknown) =>
    app.inject({ method: 'PATCH', url: `/api/approval-policies/${id}`, payload: payload as object });

  const readRuleId = (): string => {
    const row = db
      .prepare(
        "SELECT id FROM approval_policy_rules WHERE action = 'auto_approve' AND match_tool_name LIKE '%\"Read\"%' ORDER BY priority ASC",
      )
      .get() as { id: string };
    return row.id;
  };

  it('disabling an auto-approve rule stops auto-approval and re-enabling restores it', async () => {
    const id = readRuleId();
    expect((await hookRead()).json().hookSpecificOutput.decision).toEqual({ behavior: 'allow' });

    const off = await patch(id, { enabled: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ id, enabled: false });
    const held = await hookRead();
    expect(held.body).toBe('');
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM approval_requests WHERE status = 'timed_out'").get(),
    ).toEqual({ n: 1 });

    const on = await patch(id, { enabled: true });
    expect(on.json()).toMatchObject({ id, enabled: true });
    expect((await hookRead()).json().hookSpecificOutput.decision).toEqual({ behavior: 'allow' });
  });

  it('returns 404 for an unknown id', async () => {
    const res = await patch('missing', { enabled: false });
    expect(res.statusCode).toBe(404);
  });

  it.each([
    ['non-boolean', { enabled: 'false' }],
    ['missing key', {}],
    ['unknown key', { enabled: true, name: 'x' }],
  ])('rejects %s body with 400', async (_label, body) => {
    const res = await patch(readRuleId(), body);
    expect(res.statusCode).toBe(400);
  });
});
