import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { registerAuth, signSession } from '../auth.js';
import { createAttentionEngine, type AttentionMessage } from '../attention/engine.js';
import { createAttentionStore } from '../attention/store.js';
import { createAuditLogger } from '../audit-log.js';
import { AgentHandler } from '../ws/agent-handler.js';
import { attentionRoutes } from '../routes/attention.js';

const SECRET = 'test-secret';
const SID = '11111111-1111-4111-8111-111111111111';
const SID2 = '22222222-2222-4222-8222-222222222222';
const FORK = '33333333-3333-4333-8333-333333333333';

class FakeSocket extends EventEmitter {
  sent: Array<Record<string, unknown>> = [];
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  ping(): void {}
  terminate(): void {}
}

describe('POST /api/attention/:id/reply', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let handler: AgentHandler;
  let socket: FakeSocket;
  let sent: AttentionMessage[];
  let cookie: string;
  let engine: ReturnType<typeof createAttentionEngine>;
  let audit: ReturnType<typeof createAuditLogger>;

  const connect = (machineId: string): void => {
    socket = new FakeSocket();
    handler.handleConnection(socket as unknown as WebSocket);
    socket.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'agent:register', machineId, version: '1', maxSessions: 2, os: 'linux' })),
    );
  };
  const agentSays = (msg: Record<string, unknown>): void => {
    socket.emit('message', Buffer.from(JSON.stringify(msg)));
  };
  const openItem = (sessionId: string): string =>
    engine.apply({ sessionId, event: { kind: 'stop', lastAssistantMessage: 'Which one?' } }).upserted!.id;
  const post = (id: string, payload: unknown) =>
    app.inject({ method: 'POST', url: `/api/attention/${id}/reply`, headers: { cookie }, payload: payload as object });

  beforeEach(async () => {
    db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: SID, machineId: 'm1', prompt: 'p', cwd: '/w' });
    dal.insertSession({ id: SID2, machineId: 'm1', prompt: 'q', cwd: '/w' });
    db.prepare("UPDATE sessions SET source = 'agent_view', kind = 'background', attachable = 1 WHERE id = ?").run(SID);
    sent = [];
    engine = createAttentionEngine({ store: createAttentionStore(db), dal, broadcast: (m) => sent.push(m) });
    audit = createAuditLogger(db);
    app = Fastify();
    handler = new AgentHandler(app, dal, db, '/tmp/rec');
    await registerAuth(app, { dashboardToken: 'tok', sessionSecret: SECRET });
    await attentionRoutes(app, db, engine, { agentHandler: handler, audit, broadcast: (m) => sent.push(m) });
    await app.ready();
    cookie = `chq_session=${signSession(SECRET, Date.now() + 100000)}`;
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
    db.close();
  });

  it('sends hub:bg:reply, returns 202, resolves on ok and audits fork', async () => {
    connect('m1');
    const id = openItem(SID);
    sent.length = 0;
    const res = await post(id, { text: 'option A' });
    expect(res.statusCode).toBe(202);
    expect(socket.sent).toContainEqual({ type: 'hub:bg:reply', sessionId: SID, text: 'option A' });
    expect(sent).toHaveLength(0);

    agentSays({ type: 'agent:bg:replied', sessionId: SID, ok: true, forkedSessionId: FORK });
    expect(sent).toContainEqual({ type: 'attention:resolved', id, resolution: 'replied' });
    const rows = audit.list({ entityType: 'attention', entityId: id });
    expect(rows.map((r) => r.action).sort()).toEqual(['attention.reply', 'attention.reply_result']);
    expect(rows.find((r) => r.action === 'attention.reply_result')!.details).toContain(FORK);
  });

  it('keeps item open with error when agent reports failure', async () => {
    connect('m1');
    const id = openItem(SID);
    await post(id, { text: 'hi' });
    agentSays({ type: 'agent:bg:replied', sessionId: SID, ok: false, error: 'session gone' });
    const row = db.prepare('SELECT resolved_at, error FROM attention_items WHERE id = ?').get(id) as {
      resolved_at: number | null;
      error: string | null;
    };
    expect(row).toEqual({ resolved_at: null, error: 'session gone' });
  });

  it('times out after 60s leaving item open with error', async () => {
    connect('m1');
    const id = openItem(SID);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const res = await post(id, { text: 'hi' });
    expect(res.statusCode).toBe(202);
    vi.advanceTimersByTime(60_001);
    const row = db.prepare('SELECT resolved_at, error FROM attention_items WHERE id = ?').get(id) as {
      resolved_at: number | null;
      error: string | null;
    };
    expect(row.resolved_at).toBeNull();
    expect(row.error).toMatch(/in time/);
  });

  it('broadcasts the item with its error on agent failure and on timeout', async () => {
    connect('m1');
    const id = openItem(SID);
    sent.length = 0;
    await post(id, { text: 'hi' });
    agentSays({ type: 'agent:bg:replied', sessionId: SID, ok: false, error: 'session gone' });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'attention:upserted', item: { id, error: 'session gone' } });

    sent.length = 0;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await post(id, { text: 'again' });
    vi.advanceTimersByTime(60_001);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'attention:upserted', item: { id, error: expect.stringMatching(/in time/) } });
  });

  it('409 when machine not connected', async () => {
    const id = openItem(SID);
    expect((await post(id, { text: 'hi' })).statusCode).toBe(409);
  });

  it('422 for non-background sessions', async () => {
    connect('m1');
    const id = openItem(SID2);
    expect((await post(id, { text: 'hi' })).statusCode).toBe(422);
    expect(socket.sent).toHaveLength(0);
  });

  it('422 for an interactive (terminal) session reported by the agent view', async () => {
    connect('m1');
    db.prepare(
      "UPDATE sessions SET source = 'agent_view', kind = 'interactive', attachable = 0 WHERE id = ?",
    ).run(SID2);
    const id = openItem(SID2);
    expect((await post(id, { text: 'hi' })).statusCode).toBe(422);
    expect(socket.sent).toHaveLength(0);
  });

  it('400 on bad body, 404 unknown, 409 already resolved, 401 no cookie', async () => {
    connect('m1');
    const id = openItem(SID);
    expect((await post(id, { text: '' })).statusCode).toBe(400);
    expect((await post(id, { text: 'x'.repeat(65537) })).statusCode).toBe(400);
    expect((await post('nope', { text: 'hi' })).statusCode).toBe(404);
    expect(
      (await app.inject({ method: 'POST', url: `/api/attention/${id}/reply`, payload: { text: 'hi' } })).statusCode,
    ).toBe(401);
    engine.resolve(id, 'dismissed');
    expect((await post(id, { text: 'hi' })).statusCode).toBe(409);
  });
});
