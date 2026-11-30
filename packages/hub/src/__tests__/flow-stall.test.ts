import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';
import { OutputFlowControl } from '../ws/flow-control.js';

const HIGH = 100;
const LOW = 20;
const STALL = 1000;

describe('OutputFlowControl stall handling', () => {
  let calls: Array<[string, boolean]>;
  let flow: OutputFlowControl;
  const client = {};

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    flow = new OutputFlowControl({
      high: HIGH,
      low: LOW,
      stallMs: STALL,
      send: (id, paused) => calls.push([id, paused]),
    });
    flow.acked(client, 's', 0);
  });

  afterEach(() => {
    flow.dispose();
    vi.useRealTimers();
  });

  it('resumes once after stallMs and stops counting the stalled client', () => {
    flow.sent(client, 's', HIGH + 1);
    expect(calls).toEqual([['s', true]]);
    vi.advanceTimersByTime(STALL);
    expect(calls).toEqual([
      ['s', true],
      ['s', false],
    ]);
    flow.sent(client, 's', HIGH * 10);
    vi.advanceTimersByTime(STALL * 5);
    expect(calls).toHaveLength(2);
  });

  it('counts the client again after its next ACK', () => {
    flow.sent(client, 's', HIGH + 1);
    vi.advanceTimersByTime(STALL);
    flow.acked(client, 's', 0);
    flow.sent(client, 's', HIGH + 1);
    expect(calls.at(-1)).toEqual(['s', true]);
    expect(calls).toHaveLength(3);
  });

  it('never fires the stall resume when resumed normally first', () => {
    flow.sent(client, 's', HIGH + 1);
    flow.acked(client, 's', HIGH + 1);
    expect(calls).toEqual([
      ['s', true],
      ['s', false],
    ]);
    vi.advanceTimersByTime(STALL * 3);
    expect(calls).toHaveLength(2);
  });

  it('clears timers on dispose', () => {
    flow.sent(client, 's', HIGH + 1);
    flow.dispose();
    vi.advanceTimersByTime(STALL * 3);
    expect(calls).toEqual([['s', true]]);
  });
});

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];
  closed: Array<[number, string]> = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(code: number, reason: string): void {
    this.closed.push([code, reason]);
    this.readyState = 3;
    this.emit('close');
  }
  terminate(): void {}
  ping(): void {}
}

const emit = (s: FakeSocket, msg: unknown): void => {
  s.emit('message', Buffer.from(JSON.stringify(msg)));
};

describe('DashboardHandler slow consumer', () => {
  let app: FastifyInstance;
  let agent: AgentHandler;
  let dash: DashboardHandler;
  let agentSocket: FakeSocket;

  beforeEach(() => {
    app = Fastify();
    const db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: 'X', machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    agent = new AgentHandler(app, dal, db, '/tmp');
    dash = new DashboardHandler(app, dal);
    agent.setSubscriberBroadcast((r, id, msg) => dash.broadcastToSubscribers(r, id, msg));
    agentSocket = new FakeSocket();
    agent.handleConnection(agentSocket as unknown as WebSocket);
  });

  afterEach(async () => {
    agent.dispose();
    dash.dispose();
    await app.close();
  });

  it('closes a socket over 8 MiB buffered with 1013 and still feeds others', () => {
    const slow = new FakeSocket();
    const fast = new FakeSocket();
    for (const s of [slow, fast]) {
      dash.handleConnection(s as unknown as WebSocket);
      emit(s, { type: 'subscribe', resource: 'session', id: 'X' });
    }
    slow.bufferedAmount = 8 * 1024 * 1024 + 1;
    const outputs = (s: FakeSocket): number =>
      s.sent.filter((d) => (JSON.parse(d) as { type: string }).type === 'session:output').length;

    emit(agentSocket, {
      type: 'agent:session:output',
      sessionId: 'X',
      chunks: [{ ts: 1, data: 'hi' }],
    });

    expect(slow.closed).toEqual([[1013, 'slow consumer']]);
    expect(outputs(slow)).toBe(0);
    expect(outputs(fast)).toBe(1);
  });
});
