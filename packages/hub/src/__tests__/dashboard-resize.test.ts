import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';

class FakeSocket extends EventEmitter {
  readyState = 1;
  send(): void {}
  terminate(): void {}
}

const emit = (s: FakeSocket, msg: unknown): void => {
  s.emit('message', Buffer.from(JSON.stringify(msg)));
};

describe('dashboard session:resize forwarding', () => {
  let app: FastifyInstance;
  let handler: DashboardHandler;
  let sent: Array<{ machineId: string; msg: HubToAgentMessage }>;
  let socket: FakeSocket;

  beforeEach(() => {
    app = Fastify();
    const dal = createDAL(initDatabase(':memory:'));
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: 's1', machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    sent = [];
    handler = new DashboardHandler(app, dal);
    handler.setAgentSender((machineId, msg) => {
      sent.push({ machineId, msg });
      return true;
    });
    socket = new FakeSocket();
    handler.handleConnection(socket as unknown as WebSocket);
  });

  afterEach(async () => {
    handler.dispose();
    await app.close();
  });

  it('forwards a clamped resize to the session machine when subscribed', () => {
    emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
    emit(socket, { type: 'session:resize', sessionId: 's1', cols: 450, rows: 24 });
    expect(sent).toEqual([
      { machineId: 'm1', msg: { type: 'hub:session:resize', sessionId: 's1', cols: 400, rows: 24 } },
    ]);
  });

  it('ignores resize from a socket not subscribed to the session', () => {
    emit(socket, { type: 'session:resize', sessionId: 's1', cols: 80, rows: 24 });
    expect(sent).toHaveLength(0);
  });

  it('ignores resize for an unknown session', () => {
    emit(socket, { type: 'subscribe', resource: 'session', id: 'nope' });
    emit(socket, { type: 'session:resize', sessionId: 'nope', cols: 80, rows: 24 });
    expect(sent).toHaveLength(0);
  });
});
