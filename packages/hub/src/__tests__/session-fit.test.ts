import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { createAuditLogger } from '../audit-log.js';
import { sessionRoutes } from '../routes/sessions.js';
import type { AgentHandler } from '../ws/agent-handler.js';

const SID = '11111111-1111-4111-8111-111111111111';

interface FakeAgent {
  sent: HubToAgentMessage[];
  bgEvents: EventEmitter;
  reply?: (msg: HubToAgentMessage) => void;
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
}

function makeFake(): FakeAgent {
  const fake: FakeAgent = {
    sent: [],
    bgEvents: new EventEmitter(),
    sendToAgent(_machineId, msg) {
      fake.sent.push(msg);
      fake.reply?.(msg);
      return true;
    },
    getConnectedAgentIds() {
      return ['m1'];
    },
  };
  return fake;
}

describe('attach mode and fit-to-screen routes', () => {
  let app: FastifyInstance;
  let fake: FakeAgent;

  beforeEach(async () => {
    const db = initDatabase(':memory:');
    const dal = createDAL(db);
    const audit = createAuditLogger(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 4 });
    dal.applyAgentViewSnapshot('m1', [
      { sessionId: SID, kind: 'bg', status: 'running', cwd: '/w', startedAt: 1, attachable: true },
    ]);
    fake = makeFake();
    app = Fastify();
    await app.register(async (a) => {
      await sessionRoutes(a, dal, fake as unknown as AgentHandler, audit, db);
    });
    await app.ready();
  });

  afterEach(async () => {
    vi.useRealTimers();
    await app.close();
  });

  const attach = (payload: object) =>
    app.inject({ method: 'POST', url: `/api/sessions/${SID}/attach`, payload });
  const fit = (id = SID) => app.inject({ method: 'POST', url: `/api/sessions/${id}/fit` });

  it('forwards mode on hub:bg:attach and returns 200 with sharedSize when attached', async () => {
    fake.reply = (msg) => {
      if (msg.type === 'hub:bg:attach') {
        fake.bgEvents.emit('bg', { type: 'agent:bg:attached', sessionId: SID, sharedSize: true });
      }
    };
    const res = await attach({ mode: 'readonly' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'attached', sharedSize: true, mode: 'readonly' });
    expect(fake.sent[0]).toMatchObject({ type: 'hub:bg:attach', sessionId: SID, mode: 'readonly' });
  });

  it('returns 502 when the agent reports an attach error', async () => {
    fake.reply = (msg) => {
      if (msg.type === 'hub:bg:attach') {
        fake.bgEvents.emit('bg', { type: 'agent:bg:error', sessionId: SID, op: 'attach', message: 'boom' });
      }
    };
    const res = await attach({});
    expect(res.statusCode).toBe(502);
    expect(res.json()).toEqual({ error: 'boom' });
  });

  it('returns 202 attaching when the agent does not answer in time', async () => {
    vi.useFakeTimers();
    const pending = attach({ cols: 80, rows: 24 });
    await vi.advanceTimersByTimeAsync(5_100);
    const res = await pending;
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'attaching' });
  });

  it('fit -> 202 and sends hub:session:fit', async () => {
    const res = await fit();
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'fitting' });
    expect(fake.sent[0]).toEqual({ type: 'hub:session:fit', sessionId: SID });
  });

  it('fit -> 409 when the last attach was read-only, and allowed again after detach', async () => {
    fake.reply = (msg) => {
      if (msg.type === 'hub:bg:attach') {
        fake.bgEvents.emit('bg', { type: 'agent:bg:attached', sessionId: SID });
      }
    };
    await attach({ mode: 'readonly' });
    fake.sent.length = 0;
    const blocked = await fit();
    expect(blocked.statusCode).toBe(409);
    expect(fake.sent).toHaveLength(0);

    fake.bgEvents.emit('bg', { type: 'agent:bg:detached', sessionId: SID, reason: 'requested' });
    const ok = await fit();
    expect(ok.statusCode).toBe(202);
  });

  it('fit -> 404 for unknown session', async () => {
    const res = await fit('99999999-9999-4999-8999-999999999999');
    expect(res.statusCode).toBe(404);
  });
});
