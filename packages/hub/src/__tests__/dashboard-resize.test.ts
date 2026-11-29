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
  describe('size ownership', () => {
    let other: FakeSocket;
    const resize = (s: FakeSocket, cols: number, claim?: boolean): void =>
      emit(s, { type: 'session:resize', sessionId: 's1', cols, rows: 24, ...(claim ? { claim } : {}) });
    const colsSent = (): number[] =>
      sent.map((x) => (x.msg as { cols: number }).cols);

    beforeEach(() => {
      other = new FakeSocket();
      handler.handleConnection(other as unknown as WebSocket);
      emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
      emit(other, { type: 'subscribe', resource: 'session', id: 's1' });
    });

    it('drops a second client resize while the first owns', () => {
      resize(socket, 80);
      resize(other, 100);
      expect(colsSent()).toEqual([80]);
    });

    it('lets claim:true take over and forwards it', () => {
      resize(socket, 80);
      resize(other, 100, true);
      resize(socket, 90);
      expect(colsSent()).toEqual([80, 100]);
    });

    it('lets the next resize claim after the owner unsubscribes or closes', () => {
      resize(socket, 80);
      emit(socket, { type: 'unsubscribe', resource: 'session', id: 's1' });
      resize(other, 100);
      expect(colsSent()).toEqual([80, 100]);
      emit(other, { type: 'unsubscribe', resource: 'session', id: 's1' });
      emit(other, { type: 'subscribe', resource: 'session', id: 's1' });
      other.emit('close');
      resize(socket, 70);
      expect(colsSent()).toEqual([80, 100]);
      emit(socket, { type: 'subscribe', resource: 'session', id: 's1' });
      resize(socket, 70);
      expect(colsSent()).toEqual([80, 100, 70]);
    });

    it('applies the same rules to wildcard subscribers', () => {
      const wild = new FakeSocket();
      handler.handleConnection(wild as unknown as WebSocket);
      emit(wild, { type: 'subscribe', resource: 'session' });
      resize(wild, 60);
      resize(socket, 80);
      expect(colsSent()).toEqual([60]);
      resize(socket, 85, true);
      expect(colsSent()).toEqual([60, 85]);
      resize(wild, 61);
      expect(colsSent()).toEqual([60, 85]);
    });
  });
});
