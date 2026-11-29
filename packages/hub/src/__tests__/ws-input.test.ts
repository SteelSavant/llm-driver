import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';

class FakeSocket extends EventEmitter {
  readyState = 1;
  send(): void {}
  terminate(): void {}
}

const emit = (s: FakeSocket, msg: unknown): void => {
  s.emit('message', Buffer.from(JSON.stringify(msg)));
};

const BG_ID = '11111111-1111-4111-8111-111111111111';

describe('dashboard session:input forwarding', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let handler: DashboardHandler;
  let sent: Array<{ machineId: string; msg: HubToAgentMessage }>;
  let socket: FakeSocket;

  beforeEach(() => {
    app = Fastify();
    dal = createDAL(initDatabase(':memory:'));
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: 's1', machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    dal.updateSessionStatus('s1', 'running');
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

  it('forwards input to the agent when subscribed and controllable', () => {
    emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'ls\r' });
    expect(sent).toEqual([
      { machineId: 'm1', msg: { type: 'hub:session:input', sessionId: 's1', input: 'ls\r' } },
    ]);
  });

  it('allows a wildcard subscriber', () => {
    emit(socket, { type: 'subscribe', resource: 'session' });
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'x' });
    expect(sent).toHaveLength(1);
  });

  it('drops input from an unsubscribed client', () => {
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'x' });
    expect(sent).toHaveLength(0);
  });

  it('drops input for a session that is not running', () => {
    dal.updateSessionStatus('s1', 'completed');
    emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'x' });
    expect(sent).toHaveLength(0);
  });

  it('drops input for a view-only agent_view session and forwards for an attachable one', () => {
    const base = { kind: 'bg', status: 'running', cwd: '/tmp', startedAt: 1 };
    dal.upsertAgentViewSession('m1', { ...base, sessionId: BG_ID, attachable: false });
    emit(socket, { type: 'subscribe', resource: 'session', id: BG_ID });
    emit(socket, { type: 'session:input', sessionId: BG_ID, input: 'x' });
    expect(sent).toHaveLength(0);

    dal.upsertAgentViewSession('m1', { ...base, sessionId: BG_ID, attachable: true });
    emit(socket, { type: 'session:input', sessionId: BG_ID, input: 'y' });
    expect(sent).toEqual([
      { machineId: 'm1', msg: { type: 'hub:session:input', sessionId: BG_ID, input: 'y' } },
    ]);
  });

  it('rejects input over 64 KiB and accepts exactly 64 KiB', () => {
    emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'a'.repeat(65537) });
    expect(sent).toHaveLength(0);
    emit(socket, { type: 'session:input', sessionId: 's1', input: 'a'.repeat(65536) });
    expect(sent).toHaveLength(1);
  });

  it('accepts session:ack without error or forwarding', () => {
    emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
    expect(() => emit(socket, { type: 'session:ack', sessionId: 's1', bytes: 1024 })).not.toThrow();
    expect(sent).toHaveLength(0);
  });
});
