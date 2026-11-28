import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createAuditLogger } from '../audit-log.js';
import { approvalRoutes } from '../routes/approvals.js';
import { evaluatePolicy } from '../approvals/engine.js';

describe('remember-as-rule scoping for non-shell tools', () => {
  let app: FastifyInstance;
  let db: Database.Database;

  beforeEach(async () => {
    db = initDatabase(':memory:');
    app = Fastify();
    await approvalRoutes(app, db, createAuditLogger(db), () => undefined);
    await app.ready();
    db.prepare("INSERT INTO machines (id, last_seen, status) VALUES ('m1', unixepoch(), 'offline')").run();
    db.prepare(
      "INSERT INTO sessions (id, machine_id, prompt, cwd, status) VALUES ('s1', 'm1', '', '/w', 'running')",
    ).run();
  });

  afterEach(async () => {
    await app.close();
  });

  async function remember(
    tool: string,
    input: Record<string, unknown>,
  ): Promise<{ ruleCreated: boolean }> {
    db.prepare(
      `INSERT INTO approval_requests (id, session_id, machine_id, request_type, source, tool_name, tool_input,
       risk_level, status, timeout_seconds, timeout_action, timeout_at)
       VALUES ('a1', 's1', 'm1', 'permission', 'hook', ?, ?, 'low', 'pending', 60, 'deny', unixepoch() + 60)`,
    ).run(tool, JSON.stringify(input));
    const res = await app.inject({
      method: 'POST',
      url: '/api/approvals/a1/respond',
      payload: { decision: 'approve', rememberAsRule: true },
    });
    expect(res.statusCode).toBe(200);
    return res.json() as { ruleCreated: boolean };
  }

  const ruleCount = (): number =>
    (
      db
        .prepare('SELECT COUNT(*) AS c FROM approval_policy_rules WHERE created_from_approval_id = ?')
        .get('a1') as { c: number }
    ).c;

  const action = (tool: string, input: Record<string, unknown>): string =>
    evaluatePolicy(db, {
      requestType: 'permission',
      toolName: tool,
      toolInput: JSON.stringify(input),
      riskLevel: 'low',
    }).action;

  it('MultiEdit: scopes the rule to the exact file path', async () => {
    const r = await remember('MultiEdit', { file_path: '/w/a.ts', edits: [] });
    expect(r.ruleCreated).toBe(true);
    expect(action('MultiEdit', { file_path: '/w/a.ts' })).toBe('auto_approve');
    expect(action('MultiEdit', { file_path: '/w/b.ts' })).not.toBe('auto_approve');
  });

  it('MultiEdit: no rule for a sensitive path', async () => {
    const r = await remember('MultiEdit', { file_path: '/home/u/.ssh/config', edits: [] });
    expect(r.ruleCreated).toBe(false);
    expect(ruleCount()).toBe(0);
  });

  it('NotebookEdit: no rule for a sensitive path', async () => {
    const r = await remember('NotebookEdit', { file_path: '/home/u/.ssh/config' });
    expect(r.ruleCreated).toBe(false);
    expect(ruleCount()).toBe(0);
  });

  it.each(['WebFetch', 'mcp__x__do'])('%s: creates no tool-wide rule', async (tool) => {
    const r = await remember(tool, { url: 'https://example.com' });
    expect(r.ruleCreated).toBe(false);
    expect(ruleCount()).toBe(0);
    expect(action(tool, { url: 'https://other.example' })).not.toBe('auto_approve');
  });
});
