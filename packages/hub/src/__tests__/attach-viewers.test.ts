import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';
import { AttachViewers } from '../ws/attach-viewers.js';

const SID = '11111111-1111-4111-8111-111111111111';

class FakeSocket extends EventEmitter {
  readyState = 1;
  send(): void {}
  terminate(): void {}
}

const emit = (s: FakeSocket, msg: unknown): void => {
  s.emit('message', Buffer.from(JSON.stringify(msg)));
};

describe('AttachViewers via DashboardHandler', () => {
  let app: FastifyInstance;
  let handler: DashboardHandler;
  let sent: Array<{ machineId: string; msg: HubToAgentMessage }>;
  let a: FakeSocket;
  let b: FakeSocket;
  const sub = (s: FakeSocket, id?: string): void =>
    emit(s, { type: 'subscribe', resource: 'session', ...(id ? { id } : {}) });
  const unsub = (s: FakeSocket, id?: string): void =>
    emit(s, { type: 'unsubscribe', resource: 'session', ...(id ? { id } : {}) });

  beforeEach(() => {
    vi.useFakeTimers();
    app = Fastify();
    const dal = createDAL(initDatabase(':memory:'));
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: SID, machineId: 'm1', prompt: 'p', cwd: '/tmp' });
    sent = [];
    handler = new DashboardHandler(app, dal);
    handler.setAgentSender((machineId, msg) => {
      sent.push({ machineId, msg });
      return true;
    });
    a = new FakeSocket();
    b = new FakeSocket();
    handler.handleConnection(a as unknown as WebSocket);
    handler.handleConnection(b as unknown as WebSocket);
    handler.attachViewers.markAttached(SID);
  });

  afterEach(async () => {
    handler.dispose();
    await app.close();
    vi.useRealTimers();
  });

  it('does not detach while another viewer remains', () => {
    sub(a, SID);
    sub(b, SID);
    unsub(a, SID);
    vi.advanceTimersByTime(10_000);
    expect(sent).toHaveLength(0);
  });

  it('detaches after 5s once both viewers leave, not before', () => {
    sub(a, SID);
    sub(b, SID);
    unsub(a, SID);
    unsub(b, SID);
    vi.advanceTimersByTime(4_999);
    expect(sent).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(sent).toEqual([{ machineId: 'm1', msg: { type: 'hub:bg:detach', sessionId: SID } }]);
  });

  it('rejoin within grace cancels the detach', () => {
    sub(a, SID);
    unsub(a, SID);
    vi.advanceTimersByTime(3_000);
    sub(b, SID);
    vi.advanceTimersByTime(10_000);
    expect(sent).toHaveLength(0);
  });

  it('socket close counts as leaving', () => {
    sub(a, SID);
    a.emit('close');
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
  });

  it('wildcard subscriber does not count as a viewer', () => {
    sub(a);
    expect(handler.attachViewers.viewerCount(SID)).toBe(0);
    sub(b, SID);
    unsub(b, SID);
    vi.advanceTimersByTime(5_000);
    expect(sent).toHaveLength(1);
  });

  it('detached event clears the pending grace timer', () => {
    sub(a, SID);
    unsub(a, SID);
    handler.attachViewers.markDetached(SID);
    vi.advanceTimersByTime(10_000);
    expect(sent).toHaveLength(0);
  });
});

describe('AttachViewers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('markAttached with no viewers starts the grace', () => {
    const detach = vi.fn();
    const v = new AttachViewers({ detach });
    v.markAttached('s');
    vi.advanceTimersByTime(5_000);
    expect(detach).toHaveBeenCalledWith('s');
  });
});
