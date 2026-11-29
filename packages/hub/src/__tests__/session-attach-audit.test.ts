import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { createAuditLogger, type AuditLogger } from '../audit-log.js';
import { sessionRoutes } from '../routes/sessions.js';
import { AttachViewers } from '../ws/attach-viewers.js';
import type { AgentHandler } from '../ws/agent-handler.js';

const SID = '11111111-1111-4111-8111-111111111111';

interface FakeAgent {
  sent: HubToAgentMessage[];
  bgEvents: EventEmitter;
  connected: boolean;
  reply?: (msg: HubToAgentMessage) => void;
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
}

function makeFake(): FakeAgent {
  const fake: FakeAgent = {
    sent: [],
    bgEvents: new EventEmitter(),
    connected: true,
    sendToAgent(_machineId, msg) {
      if (!fake.connected) return false;
      fake.sent.push(msg);
      fake.reply?.(msg);
      return true;
    },
    getConnectedAgentIds() {
      return fake.connected ? ['m1'] : [];
    },
  };
  return fake;
}

describe('attach/detach audit', () => {
  let app: FastifyInstance;
  let fake: FakeAgent;
  let audit: AuditLogger;

  beforeEach(async () => {
    const db = initDatabase(':memory:');
    const dal = createDAL(db);
    audit = createAuditLogger(db);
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

  const rows = (action: string) => audit.list({ entityId: SID, action });

  it('attach writes session.attach with mode and outcome', async () => {
    fake.reply = (msg) => {
      if (msg.type === 'hub:bg:attach') {
        fake.bgEvents.emit('bg', { type: 'agent:bg:attached', sessionId: SID, sharedSize: false });
      }
    };
    const res = await app.inject({
      method: 'POST',
      url: `/api/sessions/${SID}/attach`,
      payload: { mode: 'readonly' },
    });
    expect(res.statusCode).toBe(200);
    const found = rows('session.attach');
    expect(found).toHaveLength(1);
    expect(found[0]?.actor).toBe('dashboard');
    expect(JSON.parse(found[0]?.details ?? '{}')).toEqual({ mode: 'readonly', outcome: 'attached' });
  });

  it('REST detach writes session.detach with reason requested', async () => {
    const res = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/detach` });
    expect(res.statusCode).toBe(202);
    const found = rows('session.detach');
    expect(found).toHaveLength(1);
    expect(found[0]?.actor).toBe('dashboard');
    expect(JSON.parse(found[0]?.details ?? '{}')).toEqual({ reason: 'requested' });
  });

  it('automatic detach after the grace writes session.detach by hub with reason last_viewer', () => {
    vi.useFakeTimers();
    const detach = vi.fn();
    const viewers = new AttachViewers({ graceMs: 5000, detach, audit });
    const client = {};
    viewers.markAttached(SID);
    viewers.viewerJoined(client, SID);
    viewers.viewerLeft(client, SID);
    expect(rows('session.detach')).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    expect(detach).toHaveBeenCalledWith(SID);
    const found = rows('session.detach');
    expect(found).toHaveLength(1);
    expect(found[0]?.actor).toBe('hub');
    expect(JSON.parse(found[0]?.details ?? '{}')).toEqual({ reason: 'last_viewer' });
    viewers.dispose();
  });

  it('writes no audit row when the agent is offline (409)', async () => {
    fake.connected = false;
    const a = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/attach`, payload: {} });
    const d = await app.inject({ method: 'POST', url: `/api/sessions/${SID}/detach` });
    expect(a.statusCode).toBe(409);
    expect(d.statusCode).toBe(409);
    expect(audit.list({ entityId: SID })).toHaveLength(0);
  });
});
