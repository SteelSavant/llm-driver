import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';
import { createAttentionStore, type AttentionStore } from '../attention/store.js';
import {
  createAttentionEngine,
  type AttentionEngine,
  type AttentionMessage,
  type AttentionNotifyEvent,
} from '../attention/engine.js';
import { startAttentionSweeper, sweepAttention } from '../attention/sweeper.js';

const SID = '33333333-3333-4333-8333-333333333333';
const MACHINE = 'm1';

class FakeSocket extends EventEmitter {
  send(): void {}
  ping(): void {}
  terminate(): void {}
}

describe('attention sweeper and agent-view sync', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let dal: DAL;
  let store: AttentionStore;
  let engine: AttentionEngine;
  let handler: AgentHandler;
  let socket: FakeSocket;
  let broadcasts: AttentionMessage[];
  let notified: AttentionNotifyEvent[];

  const snapshot = (sessions: Array<Record<string, unknown>>): void => {
    socket.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'agent:bgsessions', machineId: MACHINE, sessions, at: Date.now() })),
    );
  };
  const view = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    sessionId: SID,
    kind: 'background',
    status: 'running',
    cwd: '/tmp',
    startedAt: Date.now(),
    ...extra,
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-28T12:00:00Z'));
    app = Fastify();
    db = initDatabase(':memory:');
    dal = createDAL(db);
    store = createAttentionStore(db);
    broadcasts = [];
    notified = [];
    engine = createAttentionEngine({
      store,
      dal,
      broadcast: (m) => broadcasts.push(m),
      notify: (e) => notified.push(e),
    });
    handler = new AgentHandler(app, dal, db, '/tmp/chq-rec-test');
    handler.setAttentionEngine(engine);
    socket = new FakeSocket();
    handler.handleConnection(socket as unknown as WebSocket);
    socket.emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'agent:register', machineId: MACHINE, version: '1', maxSessions: 2, os: 'linux' })),
    );
  });

  afterEach(async () => {
    handler.dispose();
    vi.useRealTimers();
    await app.close();
  });

  it('waitingFor in the snapshot opens one waiting_for item, notified once, no duplicates', () => {
    snapshot([view({ state: 'blocked', waitingFor: 'your answer' })]);
    snapshot([view({ state: 'blocked', waitingFor: 'your answer' })]);
    snapshot([view({ state: 'blocked', waitingFor: 'your answer', status: 'running' })]);

    const open = store.listOpenBySession(SID);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ reason: 'waiting_for', state: 'awaiting_reply', waitingFor: 'your answer' });
    expect(notified).toHaveLength(1);
    expect(broadcasts.filter((m) => m.type === 'attention:upserted')).toHaveLength(1);
  });

  it('approval-style waitingFor shares the permission_prompt item with hooks', () => {
    engine.apply({ sessionId: seedSession(), event: { kind: 'notification', notificationType: 'permission_prompt' } });
    snapshot([view({ state: 'blocked', waitingFor: 'approval of Bash' })]);
    expect(store.listOpenBySession(SID).filter((i) => i.reason === 'permission_prompt')).toHaveLength(1);
  });

  it('state working resolves agent-view waits and sets working', () => {
    snapshot([view({ state: 'blocked', waitingFor: 'your answer' })]);
    snapshot([view({ state: 'working', waitingFor: null })]);
    expect(store.listOpenBySession(SID)).toHaveLength(0);
    expect(broadcasts.some((m) => m.type === 'attention:resolved')).toBe(true);
    expect(db.prepare('SELECT attention_state AS s FROM sessions WHERE id = ?').get(SID)).toEqual({ s: 'working' });
  });

  it('blocked without waitingFor opens agent_needs_input', () => {
    snapshot([view({ state: 'blocked' })]);
    expect(store.listOpenBySession(SID)[0]?.reason).toBe('agent_needs_input');
  });

  it('a single empty snapshot does not end sessions; a second does and resolves items', () => {
    snapshot([view({ state: 'blocked', waitingFor: 'x' })]);
    snapshot([]);
    expect(dal.getSession(SID)?.status).toBe('running');
    snapshot([]);
    expect(dal.getSession(SID)?.status).toBe('completed');
    expect(store.listOpenBySession(SID)).toHaveLength(0);
  });

  it('hook idle_prompt then agent-view wait: one item (filled with waitingFor), one notification', () => {
    seedSession();
    engine.apply({ sessionId: SID, event: { kind: 'notification', notificationType: 'idle_prompt', message: 'Need input' } });
    snapshot([view({ state: 'blocked', waitingFor: 'your answer' })]);

    const open = store.listOpenBySession(SID);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ reason: 'idle_prompt', waitingFor: 'your answer', notificationType: 'idle_prompt' });
    expect(notified).toHaveLength(1);
  });

  it('agent-view wait then hook stop_question: one item updated by the hook, one notification', () => {
    snapshot([view({ state: 'blocked', waitingFor: 'your answer' })]);
    engine.apply({ sessionId: SID, event: { kind: 'stop', lastAssistantMessage: 'Which one?' } });

    const open = store.listOpenBySession(SID);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      reason: 'waiting_for',
      summary: 'Which one?',
      waitingFor: 'your answer',
      lastAssistantMessage: 'Which one?',
    });
    expect(notified).toHaveLength(1);
  });

  it('approval group: hook permission_prompt then agent-view approval wait, and the reverse, stay one item', () => {
    seedSession();
    engine.apply({ sessionId: SID, event: { kind: 'notification', notificationType: 'permission_prompt' } });
    snapshot([view({ state: 'blocked', waitingFor: 'approval of Bash' })]);
    expect(store.listOpenBySession(SID)).toHaveLength(1);
    expect(notified).toHaveLength(1);

    store.resolveAllForSession(SID, 'dismissed');
    notified.length = 0;
    snapshot([view({ state: 'blocked', waitingFor: 'approval of Edit' })]);
    engine.apply({ sessionId: SID, event: { kind: 'notification', notificationType: 'permission_prompt' } });
    expect(store.listOpenBySession(SID)).toHaveLength(1);
    expect(notified).toHaveLength(1);
  });

  function seedSession(): string {
    snapshot([view({ state: 'working' })]);
    return SID;
  }

  it('sweeper stalls working sessions idle for 10 min and not before', () => {
    seedSession();
    const t0 = Math.floor(Date.now() / 1000);
    db.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?').run(t0, SID);

    expect(sweepAttention({ db, engine }, t0 + 599)).toEqual([]);
    expect(sweepAttention({ db, engine }, t0 + 600)).toEqual([SID]);

    const open = store.listOpenBySession(SID);
    expect(open[0]).toMatchObject({ reason: 'stall', state: 'stalled' });
    expect(broadcasts.some((m) => m.type === 'attention:upserted' && m.item.reason === 'stall')).toBe(true);
    expect(sweepAttention({ db, engine }, t0 + 1200)).toEqual([]);
  });

  it('stalls a working session after repeated unchanged snapshots', () => {
    snapshot([view({ state: 'working' })]);
    const t0 = Math.floor(Date.now() / 1000);
    for (let i = 0; i < 125; i++) {
      vi.advanceTimersByTime(5000);
      snapshot([view({ state: 'working' })]);
    }
    const now = Math.floor(Date.now() / 1000);
    expect(now - t0).toBeGreaterThanOrEqual(600);
    expect(sweepAttention({ db, engine }, now)).toEqual([SID]);
  });

  it('sweeper stalls working sessions on an offline machine', () => {
    seedSession();
    db.prepare("UPDATE machines SET status = 'offline' WHERE id = ?").run(MACHINE);
    const now = Math.floor(Date.now() / 1000);
    expect(sweepAttention({ db, engine }, now)).toEqual([SID]);
    expect(store.listOpenBySession(SID)[0]?.summary).toMatch(/offline/);
  });

  it('startAttentionSweeper runs on the interval and the stop function clears it', () => {
    seedSession();
    db.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?').run(
      Math.floor(Date.now() / 1000) - 700,
      SID,
    );
    const stop = startAttentionSweeper({ db, engine, intervalMs: 1000 });
    vi.advanceTimersByTime(1000);
    expect(store.listOpenBySession(SID)[0]?.reason).toBe('stall');

    stop();
    expect(vi.getTimerCount()).toBe(1); // only the agent ping interval remains
  });
});
