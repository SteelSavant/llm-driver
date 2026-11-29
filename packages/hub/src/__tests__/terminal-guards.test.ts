import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { createAuditLogger, type AuditLogger } from '../audit-log.js';
import { createAttentionEngine } from '../attention/engine.js';
import { createAttentionStore } from '../attention/store.js';
import { sessionRoutes } from '../routes/sessions.js';
import { attentionRoutes } from '../routes/attention.js';
import type { AgentHandler } from '../ws/agent-handler.js';

const TERM = '11111111-1111-4111-8111-111111111111';
const BG = '22222222-2222-4222-8222-222222222222';

interface Fake {
  sent: HubToAgentMessage[];
  bgEvents: EventEmitter;
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
}

describe('terminal guards', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let dal: DAL;
  let audit: AuditLogger;
  let fake: Fake;
  let itemId: string;

  beforeEach(async () => {
    db = initDatabase(':memory:');
    dal = createDAL(db);
    audit = createAuditLogger(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 1 });
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: TERM, kind: 'terminal', status: 'running', cwd: '/w', startedAt: 1, attachable: true },
    ]);
    fake = {
      sent: [],
      bgEvents: new EventEmitter(),
      sendToAgent(_m, msg) {
        fake.sent.push(msg);
        return true;
      },
      getConnectedAgentIds: () => ['m1'],
    };
    const engine = createAttentionEngine({ store: createAttentionStore(db), dal, broadcast: () => undefined });
    itemId = engine.apply({ sessionId: TERM, event: { kind: 'stop', lastAssistantMessage: 'x' } }).upserted!.id;
    app = Fastify();
    await app.register(async (a) => {
      await sessionRoutes(a, dal, fake as unknown as AgentHandler, audit, db);
      await attentionRoutes(a, db, engine, {
        agentHandler: fake as unknown as AgentHandler,
        audit,
        broadcast: () => undefined,
      });
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  it('stop on a terminal -> 409, nothing sent, nothing audited', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${TERM}/stop` });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toMatch(/tmux/);
    expect(fake.sent).toHaveLength(0);
    expect(audit.list({ entityType: 'session', entityId: TERM })).toHaveLength(0);
  });

  it('stop on a non-terminal agent-view session still -> 202', async () => {
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: BG, kind: 'bg', status: 'running', cwd: '/w', startedAt: 1, attachable: true },
    ]);
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${BG}/stop` });
    expect(res.statusCode).toBe(202);
    expect(fake.sent).toHaveLength(1);
  });

  it('continue on a terminal -> 409, nothing sent', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${TERM}/continue`, payload: { text: 'hi' } });
    expect(res.statusCode).toBe(409);
    expect(fake.sent).toHaveLength(0);
  });

  it('inbox reply on a terminal item -> 409, nothing sent', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/attention/${itemId}/reply`, payload: { text: 'hi' } });
    expect(res.statusCode).toBe(409);
    expect(fake.sent).toHaveLength(0);
  });

  it('terminals do not count against machine capacity', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { machineId: 'm1', prompt: 'hello', cwd: '/w' },
    });
    expect(res.statusCode).not.toBe(400);
    expect(res.json().error).not.toBe('Machine at capacity');
  });

  it('real running sessions still hit capacity', async () => {
    dal.insertSession({ id: BG, machineId: 'm1', prompt: 'p', cwd: '/w', status: 'running' });
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { machineId: 'm1', prompt: 'hello', cwd: '/w' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('Machine at capacity');
  });
});
