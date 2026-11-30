import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { activityRoutes, type ActivityLanesResponse } from '../routes/activity.js';

describe('GET /api/activity/lanes', () => {
  let app: FastifyInstance;
  let db: Database.Database;
  let now: number;

  beforeEach(async () => {
    db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 4 });
    dal.upsertMachine({ id: 'm2', lastSeen: 1, status: 'online', maxSessions: 4 });
    app = Fastify();
    await activityRoutes(app, db);
    await app.ready();
    now = Math.floor(Date.now() / 1000);
  });

  afterEach(async () => {
    await app.close();
    db.close();
  });

  function session(
    id: string,
    o: { machine?: string; status: string; start: number; end?: number | null; name?: string | null; prompt?: string },
  ): void {
    db.prepare(
      `INSERT INTO sessions (id, machine_id, prompt, cwd, status, started_at, ended_at, display_name)
       VALUES (?, ?, ?, '/work/proj', ?, ?, ?, ?)`,
    ).run(id, o.machine ?? 'm1', o.prompt ?? 'p', o.status, o.start, o.end ?? null, o.name ?? null);
  }

  function attention(sid: string, a: number, b: number | null): void {
    db.prepare(
      `INSERT INTO attention_items (id, session_id, machine_id, state, reason, summary, created_at, resolved_at)
       VALUES (?, ?, 'm1', 'waiting', 'idle', 's', ?, ?)`,
    ).run(`a-${sid}-${a}`, sid, a, b);
  }

  async function lanes(qs = ''): Promise<ActivityLanesResponse> {
    const res = await app.inject({ method: 'GET', url: `/api/activity/lanes${qs}` });
    expect(res.statusCode).toBe(200);
    return res.json<ActivityLanesResponse>();
  }

  it('running session spans the window', async () => {
    session('s1', { status: 'running', start: now - 7200, name: 'Named' });
    const r = await lanes();
    expect(r.to - r.from).toBe(3600);
    expect(r.lanes).toHaveLength(1);
    expect(r.lanes[0]!.label).toBe('Named');
    expect(r.lanes[0]!.segments).toEqual([{ from: r.from, to: r.to, state: 'running' }]);
  });

  it('attention item splits lane into running/waiting/running', async () => {
    session('s1', { status: 'running', start: now - 3000 });
    attention('s1', now - 2000, now - 1000);
    const [lane] = (await lanes()).lanes;
    expect(lane!.segments.map((s) => s.state)).toEqual(['running', 'waiting', 'running']);
    expect(lane!.segments[1]).toMatchObject({ from: now - 2000, to: now - 1000 });
  });

  it('open attention item runs to now', async () => {
    session('s1', { status: 'running', start: now - 3000 });
    attention('s1', now - 600, null);
    const [lane] = (await lanes()).lanes;
    expect(lane!.segments.map((s) => s.state)).toEqual(['running', 'waiting']);
  });

  it('ended sessions are clipped and carry a done/failed marker', async () => {
    session('d', { status: 'completed', start: now - 5000, end: now - 600 });
    session('f', { status: 'cancelled', start: now - 1200, end: now - 300 });
    const r = await lanes();
    const d = r.lanes.find((l) => l.sessionId === 'd')!;
    expect(d.segments[0]).toEqual({ from: r.from, to: now - 600, state: 'running' });
    expect(d.segments.at(-1)).toEqual({ from: now - 600, to: now - 600, state: 'done' });
    const f = r.lanes.find((l) => l.sessionId === 'f')!;
    expect(f.segments.at(-1)).toEqual({ from: now - 300, to: now - 300, state: 'failed' });
    expect(r.lanes.map((l) => l.sessionId)).toEqual(['d', 'f']);
  });

  it('machineId filters; outside-window sessions excluded', async () => {
    session('a', { machine: 'm1', status: 'running', start: now - 600 });
    session('b', { machine: 'm2', status: 'running', start: now - 600 });
    session('old', { status: 'completed', start: now - 9000, end: now - 8000 });
    expect((await lanes()).lanes.map((l) => l.sessionId).sort()).toEqual(['a', 'b']);
    expect((await lanes('?machineId=m2')).lanes.map((l) => l.sessionId)).toEqual(['b']);
  });

  it('clamps minutes and rejects non-numeric', async () => {
    const lo = await lanes('?minutes=1');
    expect(lo.to - lo.from).toBe(300);
    const hi = await lanes('?minutes=9999');
    expect(hi.to - hi.from).toBe(240 * 60);
    const bad = await app.inject({ method: 'GET', url: '/api/activity/lanes?minutes=abc' });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toHaveProperty('error');
  });

  it('attention timestamps are epoch seconds, same unit as sessions', async () => {
    session('s1', { status: 'running', start: now - 1000 });
    attention('s1', now - 500, now - 100);
    const [lane] = (await lanes()).lanes;
    const w = lane!.segments.find((s) => s.state === 'waiting')!;
    expect(w).toEqual({ from: now - 500, to: now - 100, state: 'waiting' });
  });

  it('label falls back to prompt prefix', async () => {
    session('s1', { status: 'running', start: now - 100, prompt: 'x'.repeat(100) });
    expect((await lanes()).lanes[0]!.label).toBe('x'.repeat(60));
  });
});
