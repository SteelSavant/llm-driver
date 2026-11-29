import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { createAuditLogger, type AuditLogger } from '../audit-log.js';
import { sessionRoutes } from '../routes/sessions.js';
import type { AgentHandler } from '../ws/agent-handler.js';

const SID = '11111111-1111-4111-8111-111111111111';
const SID2 = '22222222-2222-4222-8222-222222222222';
const FORK = '33333333-3333-4333-8333-333333333333';

interface FakeAgent {
  sent: HubToAgentMessage[];
  connected: string[];
  bgEvents: EventEmitter;
  reply?: (msg: HubToAgentMessage) => void;
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
}

function makeFake(): FakeAgent {
  const fake: FakeAgent = {
    sent: [],
    connected: ['m1'],
    bgEvents: new EventEmitter(),
    sendToAgent(_m, msg) {
      fake.sent.push(msg);
      fake.reply?.(msg);
      return true;
    },
    getConnectedAgentIds: () => fake.connected,
  };
  return fake;
}

describe('session access routes', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let audit: AuditLogger;
  let fake: FakeAgent;

  beforeEach(async () => {
    const db = initDatabase(':memory:');
    dal = createDAL(db);
    audit = createAuditLogger(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 4 });
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: SID, kind: 'bg', status: 'running', cwd: '/w', startedAt: 1, attachable: true },
    ]);
    dal.insertSession({ id: SID2, machineId: 'm1', prompt: 'p', cwd: '/w', status: 'running' });
    fake = makeFake();
    app = Fastify();
    await app.register(async (a) => {
      await sessionRoutes(a, dal, fake as unknown as AgentHandler, audit, db);
    });
    await app.ready();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  const transcript = (id = SID, qs = '') => app.inject({ method: 'GET', url: `/api/sessions/${id}/transcript${qs}` });
  const cont = (payload: unknown, id = SID) =>
    app.inject({ method: 'POST', url: `/api/sessions/${id}/continue`, payload: payload as object });

  const answerTranscript = (extra: Record<string, unknown>) => {
    fake.reply = (msg) => {
      if (msg.type !== 'hub:session:transcript') return;
      fake.bgEvents.emit('bg', { type: 'agent:session:transcript', requestId: msg.requestId, sessionId: SID, ...extra });
    };
  };
  const answerReply = (extra: Record<string, unknown>) => {
    fake.reply = (msg) => {
      if (msg.type !== 'hub:bg:reply') return;
      fake.bgEvents.emit('bg', { type: 'agent:bg:replied', sessionId: SID, ...extra });
    };
  };

  it('transcript -> 200 with messages and the requested limit', async () => {
    answerTranscript({ ok: true, messages: [{ role: 'user', text: 'hi' }], truncated: true });
    const res = await transcript(SID, '?limit=5');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ messages: [{ role: 'user', text: 'hi' }], truncated: true });
    expect(fake.sent[0]).toMatchObject({ type: 'hub:session:transcript', sessionId: SID, limit: 5 });
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('transcript -> 404 for a non agent-view session', async () => {
    expect((await transcript(SID2)).statusCode).toBe(404);
  });

  it('transcript -> 409 when the agent is offline', async () => {
    fake.connected = [];
    const res = await transcript();
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: 'Agent is not connected' });
  });

  it('transcript -> 504 on timeout and cleans up', async () => {
    vi.useFakeTimers();
    const p = transcript();
    await vi.advanceTimersByTimeAsync(10_001);
    const res = await p;
    expect(res.statusCode).toBe(504);
    expect(res.json()).toEqual({ error: 'Agent did not answer in time' });
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('transcript -> 502 on agent error', async () => {
    answerTranscript({ ok: false, error: 'no transcript' });
    const res = await transcript();
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'no transcript' });
  });

  it('continue -> 200 without forkedSessionId; audits length not text', async () => {
    answerReply({ ok: true });
    const res = await cont({ text: 'secret text' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
    const row = audit.list().find((r) => r.action === 'session.continue');
    expect(JSON.stringify(row)).toContain('11');
    expect(JSON.stringify(row)).not.toContain('secret text');
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('continue -> 200 with forkedSessionId', async () => {
    answerReply({ ok: true, forkedSessionId: FORK });
    const res = await cont({ text: 'go' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, forkedSessionId: FORK });
  });

  it('continue -> 400 on invalid body', async () => {
    expect((await cont({ text: '' })).statusCode).toBe(400);
    expect((await cont({ text: 'x', extra: 1 })).statusCode).toBe(400);
  });

  it('continue -> 502 on agent failure', async () => {
    answerReply({ ok: false, error: 'nope' });
    const res = await cont({ text: 'go' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'nope' });
  });

  it('continue -> 409 on double submit, then allowed after completion', async () => {
    const first = cont({ text: 'one' });
    await vi.waitFor(() => expect(fake.sent.length).toBe(1));
    const second = await cont({ text: 'two' });
    expect(second.statusCode).toBe(409);
    fake.bgEvents.emit('bg', { type: 'agent:bg:replied', sessionId: SID, ok: true });
    expect((await first).statusCode).toBe(200);
    answerReply({ ok: true });
    expect((await cont({ text: 'three' })).statusCode).toBe(200);
  });

  it('continue -> 504 on timeout', async () => {
    vi.useFakeTimers();
    const p = cont({ text: 'go' });
    await vi.advanceTimersByTimeAsync(60_001);
    expect((await p).statusCode).toBe(504);
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });
});
