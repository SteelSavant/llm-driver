import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';

class FakeSocket extends EventEmitter {
  sent: string[] = [];
  pings = 0;
  terminated = false;
  send(data: string): void {
    this.sent.push(data);
  }
  ping(): void {
    this.pings++;
  }
  terminate(): void {
    this.terminated = true;
  }
}

const register = (socket: FakeSocket, machineId: string): void => {
  socket.emit(
    'message',
    Buffer.from(
      JSON.stringify({ type: 'agent:register', machineId, version: '1', maxSessions: 2, os: 'linux' }),
    ),
  );
};

describe('AgentHandler reconnect and liveness', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let handler: AgentHandler;

  beforeEach(() => {
    vi.useFakeTimers();
    app = Fastify();
    dal = createDAL(initDatabase(':memory:'));
    handler = new AgentHandler(app, dal, initDatabase(':memory:'), '/tmp/chq-rec-test');
  });

  afterEach(async () => {
    handler.dispose();
    vi.useRealTimers();
    await app.close();
  });

  it('closing a stale socket keeps the newer one connected and starts no offline timer', () => {
    const a = new FakeSocket();
    const b = new FakeSocket();
    handler.handleConnection(a as unknown as WebSocket);
    handler.handleConnection(b as unknown as WebSocket);
    register(a, 'm1');
    register(b, 'm1');

    a.emit('close');
    vi.advanceTimersByTime(61000);

    expect(handler.getConnectedAgentIds()).toEqual(['m1']);
    expect(dal.getMachine('m1')?.status).toBe('online');
    expect(handler.sendToAgent('m1', { type: 'hub:ping' } as never)).toBe(true);
    expect(b.sent).toHaveLength(1);
    expect(a.sent).toHaveLength(0);
  });

  it('closing the current socket evicts the agent and marks it offline after 60s', () => {
    const a = new FakeSocket();
    handler.handleConnection(a as unknown as WebSocket);
    register(a, 'm1');

    a.emit('close');
    expect(handler.getConnectedAgentIds()).toEqual([]);
    vi.advanceTimersByTime(60001);

    expect(dal.getMachine('m1')?.status).toBe('offline');
  });

  it('pings periodically and terminates a socket that never pongs', () => {
    const a = new FakeSocket();
    handler.handleConnection(a as unknown as WebSocket);

    vi.advanceTimersByTime(30000);
    expect(a.pings).toBe(1);
    a.emit('pong');
    vi.advanceTimersByTime(30000);
    expect(a.pings).toBe(2);
    expect(a.terminated).toBe(false);

    vi.advanceTimersByTime(30000);
    expect(a.terminated).toBe(true);
  });
});
