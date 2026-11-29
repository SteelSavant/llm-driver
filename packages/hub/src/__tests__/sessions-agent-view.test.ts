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
    sendToAgent(_machineId, msg) {
      fake.sent.push(msg);
      fake.reply?.(msg);
      return true;
    },
    getConnectedAgentIds() {
      return fake.connected;
    },
  };
  return fake;
}

describe('agent-view session routes', () => {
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
      { sessionId: SID2, kind: 'interactive', status: 'running', cwd: '/w', startedAt: 1, attachable: false },
    ]);
    dal.insertSession({ id: 'hub-1', machineId: 'm1', prompt: 'p', cwd: '/w', status: 'running' });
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

  const start = (body: unknown, machine = 'm1') =>
    app.inject({ method: 'POST', url: `/api/machines/${machine}/bg-sessions`, payload: body as object });

  it('start -> 201 when agent reports started', async () => {
    fake.reply = (msg) => {
      if (msg.type !== 'hub:bg:start') return;
      fake.bgEvents.emit('bg', {
        type: 'agent:bg:started', requestId: msg.requestId, machineId: 'm1', sessionId: SID, name: 'n', cwd: '/w',
      });
    };
    const res = await start({ prompt: 'hi', cwd: '/w' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ sessionId: SID, name: 'n' });
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
    expect(audit.list().some((r) => r.action === 'session.bg_start')).toBe(true);
  });

  it('start -> 502 on agent error', async () => {
    fake.reply = (msg) => {
      if (msg.type !== 'hub:bg:start') return;
      fake.bgEvents.emit('bg', { type: 'agent:bg:error', requestId: msg.requestId, op: 'start', message: 'boom' });
    };
    const res = await start({ prompt: 'hi', cwd: '/w' });
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'boom', op: 'start' });
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('start -> 202 pending on timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const p = start({ prompt: 'hi', cwd: '/w' });
    await vi.waitFor(() => expect(fake.sent).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await p;
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ pending: true });
    expect(fake.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('start -> 404 unknown machine, 409 offline', async () => {
    expect((await start({ prompt: 'hi', cwd: '/w' }, 'nope')).statusCode).toBe(404);
    fake.connected = [];
    expect((await start({ prompt: 'hi', cwd: '/w' })).statusCode).toBe(409);
  });

  it('start -> 400 for relative or .. cwd', async () => {
    expect((await start({ prompt: 'hi', cwd: 'rel' })).statusCode).toBe(400);
    expect((await start({ prompt: 'hi', cwd: '/a/../b' })).statusCode).toBe(400);
    expect(fake.sent).toHaveLength(0);
  });

  it('attach -> 404 for hub session', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/sessions/hub-1/attach', payload: {} });
    expect(res.statusCode).toBe(404);
  });

  it('attach -> 409 when attachable=false', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID2}/attach`, payload: {} });
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toContain("cannot be attached");
  });

  it('attach -> 409 when agent offline', async () => {
    fake.connected = [];
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/attach`, payload: {} });
    expect(res.statusCode).toBe(409);
  });

  it('attach -> 202 and sends hub:bg:attach', async () => {
    vi.useFakeTimers();
    const pending = app.inject({ method: 'POST', url: `/api/sessions/${SID}/attach`, payload: { cols: 80, rows: 24 } });
    await vi.advanceTimersByTimeAsync(5_100);
    const res = await pending;
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'attaching' });
    expect(fake.sent[0]).toEqual({ type: 'hub:bg:attach', sessionId: SID, cols: 80, rows: 24 });
  });

  it('a completed agent_view session that reappears (idle/dormant) is running and attachable again', async () => {
    // Simulates the old agent dropping a `done` session: the hub marked it completed.
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: SID2, kind: 'interactive', status: 'running', cwd: '/w', startedAt: 1, attachable: false },
    ]);
    expect(dal.getSession(SID)?.status).toBe('completed');

    dal.applyAgentViewSnapshot('m1', [
      { sessionId: SID, kind: 'background', status: 'dormant', cwd: '/w', startedAt: 1, attachable: true },
      { sessionId: SID2, kind: 'interactive', status: 'running', cwd: '/w', startedAt: 1, attachable: false },
    ]);
    const revived = dal.getSession(SID);
    expect(revived?.status).toBe('running');
    expect(revived?.agent_status).toBe('dormant');
    expect(revived?.ended_at ?? null).toBeNull();

    vi.useFakeTimers();
    const pending = app.inject({ method: 'POST', url: `/api/sessions/${SID}/attach`, payload: {} });
    await vi.advanceTimersByTimeAsync(5_100);
    const res = await pending;
    expect(res.statusCode).toBe(202);
    expect(fake.sent[0]).toMatchObject({ type: 'hub:bg:attach', sessionId: SID });
  });

  it('detach -> 202 sends hub:bg:detach', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/detach` });
    expect(res.statusCode).toBe(202);
    expect(fake.sent[0]).toEqual({ type: 'hub:bg:detach', sessionId: SID });
  });

  it('stop -> 202 sends hub:bg:stop and audits', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/stop` });
    expect(res.statusCode).toBe(202);
    expect(fake.sent[0]).toEqual({ type: 'hub:bg:stop', sessionId: SID });
    expect(audit.list().some((r) => r.action === 'session.bg_stop')).toBe(true);
  });

  it('input forwards for agent_view sessions', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/input`, payload: { input: 'x' } });
    expect(res.statusCode).toBe(200);
    expect(fake.sent[0]).toMatchObject({ type: 'hub:session:input', sessionId: SID, input: 'x' });
  });
});
