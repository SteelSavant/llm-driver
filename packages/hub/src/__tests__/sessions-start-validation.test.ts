import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { createAuditLogger } from '../audit-log.js';
import { sessionRoutes } from '../routes/sessions.js';
import type { AgentHandler } from '../ws/agent-handler.js';

describe('POST /api/sessions validation', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let sent: HubToAgentMessage[];

  beforeEach(async () => {
    const db = initDatabase(':memory:');
    dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 4 });
    sent = [];
    const fake = {
      sendToAgent: (_id: string, msg: HubToAgentMessage): boolean => {
        sent.push(msg);
        return true;
      },
    };
    app = Fastify();
    await app.register(async (a) => {
      await sessionRoutes(a, dal, fake as unknown as AgentHandler, createAuditLogger(db), db);
    });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  const post = (over: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/api/sessions',
      payload: { machineId: 'm1', prompt: 'hi', cwd: '/work', ...over },
    });

  it('accepts absolute cwd and allowlisted flags', async () => {
    const res = await post({ flags: ['--model', 'opus', '--verbose', '--max-turns=5'] });
    expect(res.statusCode).toBe(201);
    expect(sent).toHaveLength(1);
  });

  it('rejects unknown flag with 400', async () => {
    const res = await post({ flags: ['--mcp-config', '/tmp/x.json'] });
    expect(res.statusCode).toBe(400);
    expect(sent).toHaveLength(0);
  });

  it('rejects stray positional token with 400', async () => {
    const res = await post({ flags: ['--verbose', 'rm'] });
    expect(res.statusCode).toBe(400);
  });

  it('rejects relative cwd with 400', async () => {
    const res = await post({ cwd: 'relative/dir' });
    expect(res.statusCode).toBe(400);
  });

  it('rejects cwd containing .. with 400', async () => {
    const res = await post({ cwd: '/work/../etc' });
    expect(res.statusCode).toBe(400);
  });
});
