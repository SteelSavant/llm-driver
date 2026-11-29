import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { createAuditLogger, type AuditLogger } from '../audit-log.js';
import { sessionRoutes } from '../routes/sessions.js';
import type { AgentHandler } from '../ws/agent-handler.js';

const TERM = '11111111-1111-4111-8111-111111111111';
const IDLE = '22222222-2222-4222-8222-222222222222';
const BUSY = '33333333-3333-4333-8333-333333333333';

interface Fake {
  sent: HubToAgentMessage[];
  bgEvents: EventEmitter;
  online: boolean;
  reply: ((msg: HubToAgentMessage) => Record<string, unknown> | null) | null;
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
}

describe('POST /api/sessions/:id/rehost', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let dal: DAL;
  let audit: AuditLogger;
  let fake: Fake;

  beforeEach(async () => {
    db = initDatabase(':memory:');
    dal = createDAL(db);
    audit = createAuditLogger(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 1 });
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: TERM, kind: 'terminal', status: 'running', cwd: '/w', startedAt: 1, attachable: true },
      { sessionId: IDLE, kind: 'interactive', status: 'idle', cwd: '/w', startedAt: 1, attachable: true },
      { sessionId: BUSY, kind: 'interactive', status: 'working', cwd: '/w', startedAt: 1, attachable: true },
    ]);
    fake = {
      sent: [],
      bgEvents: new EventEmitter(),
      online: true,
      reply: (msg) =>
        msg.type === 'hub:session:rehost'
          ? { type: 'agent:session:rehosted', requestId: msg.requestId, sessionId: msg.sessionId, ok: true }
          : null,
      sendToAgent(_m, msg) {
        if (!fake.online) return false;
        fake.sent.push(msg);
        const r = fake.reply?.(msg);
        if (r) queueMicrotask(() => fake.bgEvents.emit('bg', r));
        return true;
      },
      getConnectedAgentIds: () => (fake.online ? ['m1'] : []),
    };
    app = Fastify();
    await app.register(async (a) => {
      await sessionRoutes(a, dal, fake as unknown as AgentHandler, audit, db);
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  const post = (id: string, payload?: unknown) =>
    app.inject({ method: 'POST', url: `/api/sessions/${id}/rehost`, payload: payload as object | undefined });

  it('404 for an unknown session', async () => {
    const res = await post('99999999-9999-4999-8999-999999999999');
    expect(res.statusCode).toBe(404);
  });

  it('409 for a terminal, nothing sent or audited', async () => {
    const res = await post(TERM);
    expect(res.statusCode).toBe(409);
    expect(fake.sent).toHaveLength(0);
    expect(audit.list({ entityType: 'session', entityId: TERM })).toHaveLength(0);
  });

  it('409 session_working for a working session without interrupt', async () => {
    const res = await post(BUSY, {});
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('session_working');
    expect(fake.sent).toHaveLength(0);
  });

  it('working session with interrupt:true -> sends rehost, 200, audits interrupt', async () => {
    const res = await post(BUSY, { interrupt: true });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ type: 'hub:session:rehost', sessionId: BUSY });
    const entries = audit.list({ entityType: 'session', entityId: BUSY });
    expect(entries.map((e) => e.action)).toEqual(['session.rehost']);
    expect(JSON.parse(entries[0]!.details ?? '{}')).toEqual({ interrupt: true });
  });

  it('idle session -> 200 without a body', async () => {
    const res = await post(IDLE);
    expect(res.statusCode).toBe(200);
    expect(fake.sent).toHaveLength(1);
  });

  it('agent error -> 502 with the agent message', async () => {
    fake.reply = (msg) =>
      msg.type === 'hub:session:rehost'
        ? { type: 'agent:session:rehosted', requestId: msg.requestId, sessionId: msg.sessionId, ok: false, error: 'claude did not exit' }
        : null;
    const res = await post(IDLE);
    expect(res.statusCode).toBe(502);
    expect(res.json().error).toBe('claude did not exit');
  });

  it('agent offline -> 409, nothing audited', async () => {
    fake.online = false;
    const res = await post(IDLE);
    expect(res.statusCode).toBe(409);
    expect(audit.list({ entityType: 'session', entityId: IDLE })).toHaveLength(0);
  });

  it('a reply for another requestId is ignored; closing the app resolves the wait', async () => {
    fake.reply = (msg) =>
      msg.type === 'hub:session:rehost'
        ? { type: 'agent:session:rehosted', requestId: 'other', sessionId: msg.sessionId, ok: true }
        : null;
    const pending = post(IDLE);
    await new Promise((r) => setTimeout(r, 20));
    await app.close();
    const res = await pending;
    expect(res.statusCode).toBe(502);
    app = Fastify();
    await app.ready();
  });

  it('400 on an unknown body field', async () => {
    const res = await post(IDLE, { interrupt: 'yes' });
    expect(res.statusCode).toBe(400);
  });
});
