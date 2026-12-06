import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';

class FakeSocket extends EventEmitter {
  send(): void {}
  ping(): void {}
  terminate(): void {}
}

const register = (socket: FakeSocket, extra: Record<string, unknown>): void => {
  socket.emit(
    'message',
    Buffer.from(
      JSON.stringify({
        type: 'agent:register',
        machineId: 'm1',
        version: '1',
        maxSessions: 2,
        os: 'linux',
        ...extra,
      }),
    ),
  );
};

describe('AgentHandler auth_unsafe registration', () => {
  let app: FastifyInstance;
  let handler: AgentHandler;
  let errors: unknown[][];

  beforeEach(() => {
    vi.useFakeTimers();
    app = Fastify();
    errors = [];
    vi.spyOn(app.log, 'error').mockImplementation(((...args: unknown[]) => {
      errors.push(args);
    }) as never);
    handler = new AgentHandler(
      app,
      createDAL(initDatabase(':memory:')),
      initDatabase(':memory:'),
      '/tmp/chq-rec-test',
    );
  });

  afterEach(async () => {
    handler.dispose();
    vi.useRealTimers();
    await app.close();
  });

  it('logs an error naming the machine when it registers with authUnsafe', () => {
    const s = new FakeSocket();
    handler.handleConnection(s as unknown as WebSocket);
    register(s, { authUnsafe: true });
    const call = errors.find((c) => /auth_unsafe/.test(String(c[1])));
    expect(call?.[0]).toEqual({ machineId: 'm1' });
  });

  it.each([{}, { authUnsafe: false }])('logs no auth_unsafe error for %j', (extra) => {
    const s = new FakeSocket();
    handler.handleConnection(s as unknown as WebSocket);
    register(s, extra);
    expect(errors.some((c) => /auth_unsafe/.test(String(c[1])))).toBe(false);
  });
});
