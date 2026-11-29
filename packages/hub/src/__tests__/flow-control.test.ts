import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { DashboardHandler } from '../ws/dashboard-handler.js';
import { OutputFlowControl } from '../ws/flow-control.js';

const HIGH = 1000;
const LOW = 200;

describe('OutputFlowControl', () => {
  let calls: Array<[string, boolean]>;
  let fc: OutputFlowControl;
  const a = {};
  const b = {};

  beforeEach(() => {
    calls = [];
    fc = new OutputFlowControl({ high: HIGH, low: LOW, send: (s, p) => calls.push([s, p]) });
  });

  it('pauses once when an ACK-capable client crosses high', () => {
    fc.acked(a, 's1', 0);
    fc.sent(a, 's1', HIGH);
    expect(calls).toEqual([]);
    fc.sent(a, 's1', 1);
    fc.sent(a, 's1', 500);
    expect(calls).toEqual([['s1', true]]);
  });

  it('resumes once when ACKs bring unacked below low', () => {
    fc.acked(a, 's1', 0);
    fc.sent(a, 's1', HIGH + 100);
    fc.acked(a, 's1', 500);
    expect(calls).toEqual([['s1', true]]);
    fc.acked(a, 's1', 400);
    fc.acked(a, 's1', 10);
    expect(calls).toEqual([['s1', true], ['s1', false]]);
  });

  it('never pauses for a client that has not ACKed', () => {
    fc.sent(a, 's1', HIGH * 10);
    expect(calls).toEqual([]);
  });

  it('resumes when the slowest client leaves', () => {
    fc.acked(a, 's1', 0);
    fc.acked(b, 's1', 0);
    fc.sent(a, 's1', HIGH + 1);
    fc.sent(b, 's1', 10);
    expect(calls).toEqual([['s1', true]]);
    fc.viewerLeft(a, 's1');
    expect(calls).toEqual([['s1', true], ['s1', false]]);
  });

  it('resumes when the slowest client disconnects', () => {
    fc.acked(a, 's1', 0);
    fc.sent(a, 's1', HIGH + 1);
    fc.clientGone(a);
    expect(calls).toEqual([['s1', true], ['s1', false]]);
  });

  it('tracks sessions independently', () => {
    fc.acked(a, 's1', 0);
    fc.acked(a, 's2', 0);
    fc.sent(a, 's1', HIGH + 1);
    expect(calls).toEqual([['s1', true]]);
    fc.sent(a, 's2', 10);
    fc.acked(a, 's1', HIGH + 1);
    expect(calls).toEqual([['s1', true], ['s1', false]]);
  });

  it('floors unacked at 0 on over-ACK', () => {
    fc.acked(a, 's1', 0);
    fc.sent(a, 's1', 100);
    fc.acked(a, 's1', 10_000);
    fc.sent(a, 's1', HIGH);
    expect(calls).toEqual([]);
  });
});

class FakeSocket extends EventEmitter {
  readyState = 1;
  send(): void {}
  terminate(): void {}
}

describe('flow control via DashboardHandler', () => {
  const SID = '11111111-1111-4111-8111-111111111111';
  let app: FastifyInstance;
  let handler: DashboardHandler;
  let sent: Array<{ machineId: string; msg: HubToAgentMessage }>;
  let sock: FakeSocket;
  const emit = (msg: unknown): void => {
    sock.emit('message', Buffer.from(JSON.stringify(msg)));
  };
  const output = (n: number): void =>
    handler.broadcastToSubscribers('session', SID, {
      type: 'session:output',
      sessionId: SID,
      chunks: [{ ts: 1, data: 'x'.repeat(n) }],
    });

  beforeEach(() => {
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
    sock = new FakeSocket();
    handler.handleConnection(sock as unknown as WebSocket);
    emit({ type: 'subscribe', resource: 'session', id: SID });
  });

  afterEach(async () => {
    handler.dispose();
    await app.close();
  });

  it('pauses then resumes the agent around an ACK-capable subscriber', () => {
    emit({ type: 'session:ack', sessionId: SID, bytes: 0 });
    output(400 * 1024);
    expect(sent).toEqual([]);
    output(200 * 1024);
    expect(sent).toEqual([
      { machineId: 'm1', msg: { type: 'hub:session:flow', sessionId: SID, paused: true } },
    ]);
    emit({ type: 'session:ack', sessionId: SID, bytes: 590 * 1024 });
    expect(sent).toHaveLength(2);
    expect(sent[1]?.msg).toEqual({ type: 'hub:session:flow', sessionId: SID, paused: false });
  });

  it('does not pause for a subscriber that never ACKs', () => {
    output(2 * 1024 * 1024);
    expect(sent).toEqual([]);
  });
});
