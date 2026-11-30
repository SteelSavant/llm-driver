import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { registerAuth, signSession } from '../auth.js';
import { reviewRoutes } from '../routes/review.js';

const SECRET = 'test-secret';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe('review routes', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let cookie: string;
  const now = Math.floor(Date.now() / 1000);

  beforeEach(async () => {
    db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
    dal.insertSession({ id: A, machineId: 'm1', prompt: 'a', cwd: '/x' });
    dal.insertSession({ id: B, machineId: 'm1', prompt: 'b', cwd: '/x' });
    db.prepare("UPDATE sessions SET status = 'completed', started_at = ?, ended_at = ? WHERE id = ?").run(now - 100, now - 50, A);
    db.prepare("UPDATE sessions SET status = 'completed', started_at = ?, ended_at = ? WHERE id = ?").run(now - 20 * 86400, now - 19 * 86400, B);
    app = Fastify();
    await registerAuth(app, { dashboardToken: 'tok', sessionSecret: SECRET });
    await reviewRoutes(app, dal);
    await app.ready();
    cookie = `chq_session=${signSession(SECRET, Date.now() + 100000)}`;
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  const get = (url: string, withCookie = true) =>
    app.inject({ method: 'GET', url, headers: withCookie ? { cookie } : {} });
  const post = (url: string) => app.inject({ method: 'POST', url, headers: { cookie } });

  it('401 without cookie', async () => {
    expect((await get('/api/review', false)).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: `/api/sessions/${A}/reviewed` })).statusCode).toBe(401);
  });

  it('marks reviewed and drops it from the digest', async () => {
    expect((await get('/api/review')).json().sessions.map((s: { id: string }) => s.id)).toEqual([A]);
    const res = await post(`/api/sessions/${A}/reviewed`);
    expect(res.statusCode).toBe(200);
    expect(res.json().id).toBe(A);
    expect(res.json().reviewed_at).toBeGreaterThanOrEqual(now);
    expect((await get('/api/review')).json().sessions).toEqual([]);
  });

  it('404 reviewing unknown session', async () => {
    const res = await post('/api/sessions/nope/reviewed');
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Session not found' });
  });

  it('digest honours since and rejects bad since', async () => {
    const body = (await get(`/api/review?since=${now - 30 * 86400}`)).json();
    expect(body.since).toBe(now - 30 * 86400);
    expect(body.sessions.map((s: { id: string }) => s.id).sort()).toEqual([A, B].sort());
    expect((await get('/api/review?since=abc')).statusCode).toBe(400);
    expect((await get('/api/review?limit=0')).statusCode).toBe(400);
  });

  it('events carry offsets, labels, tool_name, no payload', async () => {
    const ins = db.prepare('INSERT INTO session_events (session_id, event_type, payload, received_at) VALUES (?, ?, ?, ?)');
    ins.run(A, 'pre_tool_use', JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'SECRET=hunter2' } }), now - 90);
    ins.run(A, 'stop', '{"last_assistant_message":"hunter2"}', now - 60);
    ins.run(A, 'weird_type', 'not json', now - 200);
    const res = await get(`/api/sessions/${A}/events`);
    expect(res.statusCode).toBe(200);
    const ev = res.json();
    expect(ev.map((e: { event_type: string }) => e.event_type)).toEqual(['weird_type', 'pre_tool_use', 'stop']);
    expect(ev[0]).toMatchObject({ offset_ms: 0, label: 'weird_type' });
    expect(ev[1]).toMatchObject({ offset_ms: 10000, label: 'Tool', tool_name: 'Bash' });
    expect(ev[2]).toMatchObject({ offset_ms: 40000, label: 'Stop' });
    expect(ev[2].tool_name).toBeUndefined();
    expect(res.body).not.toContain('hunter2');
    expect(res.body).not.toContain('payload');
  });

  it('events 404 for unknown session', async () => {
    expect((await get('/api/sessions/nope/events')).statusCode).toBe(404);
  });
});
