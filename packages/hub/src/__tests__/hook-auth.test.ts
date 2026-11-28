import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { createAuditLogger } from '../audit-log.js';
import { hookRoutes } from '../routes/hooks.js';
import { approvalRoutes } from '../routes/approvals.js';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = 'test-hook-token';

describe('hook token auth', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    const db = initDatabase(':memory:');
    const dal = createDAL(db);
    app = Fastify();
    await hookRoutes(app, dal);
    // Short long-poll window: these tests assert auth only, not the approval wait (T-014).
    await approvalRoutes(app, db, createAuditLogger(db), () => {}, { waitMs: 50 });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const post = (url: string, headers: Record<string, string> = {}) =>
    app.inject({ method: 'POST', url, headers, payload: { session_id: SESSION_ID } });

  const urls = ['/hooks/stop', '/hooks/permission-request'];

  describe('CHQ_HOOK_TOKEN set', () => {
    beforeEach(() => {
      vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
      vi.stubEnv('CHQ_INSECURE_DEV', '');
    });

    for (const url of urls) {
      it(`${url}: 401 without token`, async () => {
        expect((await post(url)).statusCode).toBe(401);
      });
      it(`${url}: 401 with wrong token`, async () => {
        expect((await post(url, { 'x-hook-token': 'nope' })).statusCode).toBe(401);
      });
      it(`${url}: not 401 with right token`, async () => {
        expect((await post(url, { 'x-hook-token': TOKEN })).statusCode).not.toBe(401);
      });
    }
  });

  describe('CHQ_HOOK_TOKEN unset', () => {
    beforeEach(() => {
      vi.stubEnv('CHQ_HOOK_TOKEN', '');
    });

    for (const url of urls) {
      it(`${url}: 401 without CHQ_INSECURE_DEV`, async () => {
        vi.stubEnv('CHQ_INSECURE_DEV', '');
        expect((await post(url)).statusCode).toBe(401);
      });
      it(`${url}: allowed with CHQ_INSECURE_DEV=1`, async () => {
        vi.stubEnv('CHQ_INSECURE_DEV', '1');
        expect((await post(url)).statusCode).not.toBe(401);
      });
    }
  });
});

describe('hook events for sessions the hub has not seen', () => {
  let app: FastifyInstance;
  let dal: ReturnType<typeof createDAL>;

  beforeEach(async () => {
    vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
    const db = initDatabase(':memory:'); // foreign_keys = ON
    dal = createDAL(db);
    app = Fastify();
    await hookRoutes(app, dal);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const hookUrls = [
    '/hooks/pre-tool-use',
    '/hooks/post-tool-use',
    '/hooks/stop',
    '/hooks/session-start',
    '/hooks/notification',
    '/hooks/subagent-start',
    '/hooks/subagent-stop',
    '/hooks/pre-compact',
  ];

  for (const url of hookUrls) {
    it(`${url}: 200 and registers the session (no FOREIGN KEY failure)`, async () => {
      const res = await app.inject({
        method: 'POST',
        url,
        headers: { 'x-hook-token': TOKEN, 'x-chq-machine': 'devbox' },
        payload: { session_id: SESSION_ID, cwd: '/home/dev/Projects/demo', tool_name: 'Bash' },
      });
      expect(res.statusCode).toBe(200);
      expect(dal.getSession(SESSION_ID)).toMatchObject({ machine_id: 'devbox', cwd: '/home/dev/Projects/demo', source: 'agent_view' });
      expect(dal.listSessionEvents(SESSION_ID)).toHaveLength(1);
    });
  }

  it('falls back to machine "unknown" for a missing or unsafe x-chq-machine header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/hooks/stop',
      headers: { 'x-hook-token': TOKEN, 'x-chq-machine': 'bad id;' },
      payload: { session_id: SESSION_ID },
    });
    expect(res.statusCode).toBe(200);
    expect(dal.getSession(SESSION_ID)).toMatchObject({ machine_id: 'unknown' });
  });
});
