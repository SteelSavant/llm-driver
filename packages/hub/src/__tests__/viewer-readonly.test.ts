import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { dashboardToHubSchema, type HubToAgentMessage } from '@chq/shared';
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

describe('session:viewer-mode', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let handler: DashboardHandler;
  let sent: HubToAgentMessage[];
  let viewer: FakeSocket;
  let controller: FakeSocket;

  const input = (s: FakeSocket, data = 'x'): void =>
    emit(s, { type: 'session:input', sessionId: 's1', input: data });
  const resize = (s: FakeSocket, claim = true): void =>
    emit(s, { type: 'session:resize', sessionId: 's1', cols: 80, rows: 24, claim });
  const types = (): string[] => sent.map((m) => m.type);

  beforeEach(() => {
    app = Fastify();
    dal = createDAL(initDatabase(':memory:'));
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: 's1', machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    dal.updateSessionStatus('s1', 'running');
    sent = [];
    handler = new DashboardHandler(app, dal);
    handler.setAgentSender((_machineId, msg) => {
      sent.push(msg);
      return true;
    });
    viewer = new FakeSocket();
    controller = new FakeSocket();
    handler.handleConnection(viewer as unknown as WebSocket);
    handler.handleConnection(controller as unknown as WebSocket);
    emit(viewer, { type: 'subscribe', resource: 'session', id: 's1' });
    emit(controller, { type: 'subscribe', resource: 'session', id: 's1' });
  });

  afterEach(async () => {
    handler.dispose();
    await app.close();
  });

  it('drops input and resize from a read-only viewer but not from a control viewer', () => {
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    input(viewer);
    resize(viewer);
    expect(sent).toHaveLength(0);
    input(controller, 'y');
    resize(controller);
    expect(types()).toEqual(['hub:session:input', 'hub:session:resize']);
  });

  it('restores input when switched back to readonly:false', () => {
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    input(viewer);
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: false });
    input(viewer);
    expect(types()).toEqual(['hub:session:input']);
  });

  it('clears the read-only state on unsubscribe', () => {
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    emit(viewer, { type: 'unsubscribe', resource: 'session', id: 's1' });
    emit(viewer, { type: 'subscribe', resource: 'session', id: 's1' });
    input(viewer);
    expect(types()).toEqual(['hub:session:input']);
  });

  it('clears the read-only state on disconnect and leaves other viewers alone', () => {
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    emit(controller, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    viewer.emit('close');
    input(controller);
    expect(sent).toHaveLength(0);
    expect((handler as unknown as { readonlyViewers: Map<string, Set<unknown>> }).readonlyViewers.get('s1')?.size).toBe(1);
    controller.emit('close');
    expect((handler as unknown as { readonlyViewers: Map<string, Set<unknown>> }).readonlyViewers.size).toBe(0);
  });

  it('a read-only viewer leaving does not affect another viewer', () => {
    emit(viewer, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    viewer.emit('close');
    input(controller);
    expect(types()).toEqual(['hub:session:input']);
  });

  it('ignores viewer-mode for a session the client is not subscribed to', () => {
    const other = new FakeSocket();
    handler.handleConnection(other as unknown as WebSocket);
    emit(other, { type: 'session:viewer-mode', sessionId: 's1', readonly: true });
    emit(other, { type: 'subscribe', resource: 'session', id: 's1' });
    input(other);
    expect(types()).toEqual(['hub:session:input']);
  });

  it('schema rejects a missing readonly', () => {
    expect(
      dashboardToHubSchema.safeParse({ type: 'session:viewer-mode', sessionId: 's1' }).success,
    ).toBe(false);
    expect(
      dashboardToHubSchema.safeParse({ type: 'session:viewer-mode', sessionId: 's1', readonly: true }).success,
    ).toBe(true);
  });
});
