import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';
import { hookRoutes } from '../routes/hooks.js';

class FakeSocket extends EventEmitter {
  send(): void {}
  ping(): void {}
  terminate(): void {}
}

const CLAUDE_ID = '22222222-2222-4222-8222-222222222222';
const HOOK_ID = '33333333-3333-4333-8333-333333333333';

const emit = (socket: FakeSocket, msg: unknown): void => {
  socket.emit('message', Buffer.from(JSON.stringify(msg)));
};

describe('session facts, outcome and PR link ingest', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let dal: DAL;
  let handler: AgentHandler;
  let socket: FakeSocket;
  let broadcasts: Array<{ type: string; session?: { id: string; branch?: string } }>;

  const addSession = (id: string, machineId: string, claudeId?: string): void => {
    dal.upsertMachine({ id: machineId, lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id, machineId, prompt: 'p', cwd: '/w' });
    if (claudeId) dal.updateSession(id, { claudeSessionId: claudeId });
  };

  beforeEach(async () => {
    vi.stubEnv('CHQ_INSECURE_DEV', '1');
    vi.stubEnv('CHQ_HOOK_TOKEN', '');
    db = initDatabase(':memory:');
    dal = createDAL(db);
    app = Fastify();
    await hookRoutes(app, dal);
    handler = new AgentHandler(app, dal, db, '/tmp/chq-rec-test');
    broadcasts = [];
    handler.setDashboardBroadcast((m) => broadcasts.push(m as (typeof broadcasts)[number]));
    socket = new FakeSocket();
    handler.handleConnection(socket as unknown as WebSocket);
    emit(socket, { type: 'agent:register', machineId: 'm1', version: '1', maxSessions: 2, os: 'linux' });
    broadcasts.length = 0;
    await app.ready();
  });

  afterEach(async () => {
    handler.dispose();
    await app.close();
    vi.unstubAllEnvs();
  });

  it('stores facts and broadcasts the updated session', () => {
    addSession('s1', 'm1');
    emit(socket, {
      type: 'agent:session:facts',
      sessionId: 's1',
      branch: 'feat/x',
      headSha: 'abc123',
      diff: { filesChanged: 3, insertions: 10, deletions: 2 },
    });
    const s = dal.getSession('s1');
    expect(s).toMatchObject({ branch: 'feat/x', head_sha: 'abc123', diff_files: 3, diff_insertions: 10, diff_deletions: 2 });
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({ type: 'session:updated', session: { id: 's1', branch: 'feat/x' } });
  });

  it('ignores facts for another machine and for unknown sessions', () => {
    addSession('s2', 'm2');
    emit(socket, { type: 'agent:session:facts', sessionId: 's2', branch: 'evil' });
    emit(socket, { type: 'agent:session:facts', sessionId: 'nope', branch: 'x' });
    expect(dal.getSession('s2')?.branch).toBeUndefined();
    expect(broadcasts).toHaveLength(0);
  });

  const stop = (sessionId: string, message?: string) =>
    app.inject({
      method: 'POST',
      url: '/hooks/stop',
      payload: { session_id: sessionId, ...(message === undefined ? {} : { last_assistant_message: message }) },
    });

  it('Stop hook writes the outcome by session id (hook-registered session)', async () => {
    expect((await stop(HOOK_ID, '  Done: fixed it  ')).statusCode).toBe(200);
    expect(dal.getSession(HOOK_ID)?.outcome_summary).toBe('Done: fixed it');
  });

  it('Stop hook writes the outcome by claude_session_id and caps length', async () => {
    addSession('hub-1', 'm1', CLAUDE_ID);
    await stop(CLAUDE_ID, 'x'.repeat(3000));
    expect(dal.getSession('hub-1')?.outcome_summary).toHaveLength(2000);
  });

  it('empty or missing message writes nothing', async () => {
    addSession('hub-2', 'm1', CLAUDE_ID);
    await stop(CLAUDE_ID, '   ');
    await stop(CLAUDE_ID);
    expect(dal.getSession('hub-2')?.outcome_summary).toBeUndefined();
  });

  it('session reads include pr_url from the job, and omit it otherwise', () => {
    addSession('job-s', 'm1');
    addSession('plain-s', 'm1');
    db.prepare(`INSERT INTO repos (id, url, name, default_branch, auth_method) VALUES ('r1', 'u', 'r1', 'main', 'ssh_key')`).run();
    db.prepare(`INSERT INTO jobs (id, repo_id, title, prompt, status, pr_url) VALUES ('j1', 'r1', 't', 'p', 'completed', 'https://github.com/o/r/pull/1')`).run();
    db.prepare(`UPDATE sessions SET job_id = 'j1' WHERE id = 'job-s'`).run();
    expect(dal.getSession('job-s')?.pr_url).toBe('https://github.com/o/r/pull/1');
    expect(dal.listSessions().find((s) => s.id === 'job-s')?.pr_url).toBe('https://github.com/o/r/pull/1');
    expect(dal.getSession('plain-s')).not.toHaveProperty('pr_url');
  });
});
