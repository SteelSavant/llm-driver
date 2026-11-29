import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';

class FakeSocket extends EventEmitter {
  readyState = 1;
  sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  terminate(): void {}
  ping(): void {}
}

const emit = (s: FakeSocket, msg: unknown): void => {
  s.emit('message', Buffer.from(JSON.stringify(msg)));
};

const outputTypes = (s: FakeSocket): string[] =>
  s.sent.map((d) => (JSON.parse(d) as { type: string }).type).filter((t) => t === 'session:output');

describe('session:output fan-out', () => {
  let app: FastifyInstance;
  let agent: AgentHandler;
  let dash: DashboardHandler;
  let agentSocket: FakeSocket;
  let a: FakeSocket;
  let b: FakeSocket;
  let c: FakeSocket;
  let d: FakeSocket;

  beforeEach(() => {
    app = Fastify();
    const db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: 'X', machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    agent = new AgentHandler(app, dal, db, '/tmp');
    dash = new DashboardHandler(app, dal);
    agent.setDashboardBroadcast((msg) => dash.broadcast(msg));
    agent.setSubscriberBroadcast((r, id, msg) => dash.broadcastToSubscribers(r, id, msg));
    agentSocket = new FakeSocket();
    agent.handleConnection(agentSocket as unknown as WebSocket);
    [a, b, c, d] = [new FakeSocket(), new FakeSocket(), new FakeSocket(), new FakeSocket()];
    for (const s of [a, b, c, d]) dash.handleConnection(s as unknown as WebSocket);
    emit(a, { type: 'subscribe', resource: 'session', id: 'X' });
    emit(b, { type: 'subscribe', resource: 'session', id: 'Y' });
    emit(c, { type: 'subscribe', resource: 'session', id: '*' });
  });

  afterEach(async () => {
    agent.dispose();
    dash.dispose();
    await app.close();
  });

  it('delivers output only to matching and wildcard subscribers', () => {
    emit(agentSocket, {
      type: 'agent:session:output',
      sessionId: 'X',
      chunks: [{ ts: 1, data: 'hi' }],
    });
    expect(outputTypes(a)).toHaveLength(1);
    expect(outputTypes(c)).toHaveLength(1);
    expect(outputTypes(b)).toHaveLength(0);
    expect(outputTypes(d)).toHaveLength(0);
  });

  it('delivers nothing when no subscriber sender is wired', () => {
    const dal = createDAL(initDatabase(':memory:'));
    const bare = new AgentHandler(app, dal, initDatabase(':memory:'), '/tmp');
    bare.setDashboardBroadcast((msg) => dash.broadcast(msg));
    const sock = new FakeSocket();
    bare.handleConnection(sock as unknown as WebSocket);
    emit(sock, { type: 'agent:session:output', sessionId: 'X', chunks: [{ ts: 1, data: 'hi' }] });
    expect(outputTypes(c)).toHaveLength(0);
    bare.dispose();
  });
});
