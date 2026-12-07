import { beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import type { HubToDashboardMessage } from '@chq/shared';
import { initDatabase } from '../../db.js';
import { createAuditLogger, type AuditLogger } from '../../audit-log.js';
import { createDriverStore, type DriverStore } from '../store.js';

const P = 'demo';
const OTHER = 'other';

interface Harness {
  db: Database.Database;
  audit: AuditLogger;
  store: DriverStore;
  sent: HubToDashboardMessage[];
  clock: { t: number };
}

function setup(): Harness {
  const db = initDatabase(':memory:');
  const audit = createAuditLogger(db);
  const sent: HubToDashboardMessage[] = [];
  const clock = { t: 1000 };
  let n = 0;
  const store = createDriverStore({
    db,
    audit,
    broadcast: (m) => sent.push(m),
    now: () => clock.t,
    newId: () => `id-${++n}`,
  });
  store.syncProjects([P, OTHER]);
  return { db, audit, store, sent, clock };
}

function auditRows(h: Harness): {
  action: string;
  entity_type: string;
  entity_id: string;
  actor: string | null;
  details: unknown;
}[] {
  return h.audit
    .list({ limit: 1000 })
    .reverse()
    .filter((r) => r.action.startsWith('driver.'))
    .map((r) => ({
      action: r.action,
      entity_type: r.entity_type,
      entity_id: r.entity_id,
      actor: r.actor,
      details: JSON.parse(r.details ?? 'null'),
    }));
}

function mustOk<T>(r: { ok: true; value: T } | { ok: false; error: { code: string } }): T {
  if (!r.ok) throw new Error(`expected ok, got ${r.error.code}`);
  return r.value;
}

/** Record session `s` on project P and make P ACTIVE with it. */
function activeWithSession(h: Harness, s = 's1', project = P): void {
  mustOk(h.store.recordSession({ sessionId: s, projectId: project, machineId: 'm1' }));
  mustOk(h.store.applyProjectEvent(project, { type: 'activate', sessionId: s }));
  h.sent.length = 0;
}

describe('driver state', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('is seeded STOPPED(manual) by the migration', () => {
    expect(h.store.getDriverState().driver).toEqual({ state: 'STOPPED', reason: 'manual' });
  });

  it('writes an audit row and broadcasts driver:state on a transition', () => {
    h.clock.t = 1500;
    const r = h.store.applyDriverEvent({ type: 'start' }, 'user');
    expect(r.ok && r.value).toEqual({ driver: { state: 'RUNNING' }, updatedAt: 1500 });
    expect(auditRows(h)).toEqual([
      {
        action: 'driver.state',
        entity_type: 'driver',
        entity_id: 'driver',
        actor: 'user',
        details: {
          from: { state: 'STOPPED', reason: 'manual' },
          to: { state: 'RUNNING' },
          event: { type: 'start' },
        },
      },
    ]);
    expect(h.sent).toEqual([
      { type: 'driver:state', state: { driver: { state: 'RUNNING' }, updatedAt: 1500 } },
    ]);
  });

  it('clears resume_at in the row when leaving WAITING_RESET', () => {
    h.store.applyDriverEvent({ type: 'start' });
    h.store.applyDriverEvent({ type: 'rate_limited', resumeAt: 5555 });
    const waiting = h.db.prepare('SELECT resume_at FROM driver_state').get() as {
      resume_at: number | null;
    };
    expect(waiting.resume_at).toBe(5555);
    h.store.applyDriverEvent({ type: 'stop', reason: 'manual' });
    const row = h.db.prepare('SELECT state, reason, resume_at FROM driver_state').get();
    expect(row).toEqual({ state: 'STOPPED', reason: 'manual', resume_at: null });
    expect(h.store.getDriverState().driver).toEqual({ state: 'STOPPED', reason: 'manual' });
  });

  it('defaults the actor to driver', () => {
    h.store.applyDriverEvent({ type: 'start' });
    expect(auditRows(h)[0]?.actor).toBe('driver');
  });

  it('returns illegal_transition and writes nothing for an illegal event', () => {
    const r = h.store.applyDriverEvent({ type: 'resume' });
    expect(!r.ok && r.error.code).toBe('illegal_transition');
    expect(auditRows(h)).toEqual([]);
    expect(h.sent).toEqual([]);
    expect(h.store.getDriverState().driver).toEqual({ state: 'STOPPED', reason: 'manual' });
  });

  it('round-trips WAITING_RESET resumeAt through a second store on the same db', () => {
    h.store.applyDriverEvent({ type: 'start' });
    h.store.applyDriverEvent({ type: 'rate_limited', resumeAt: 5555 });
    const again = createDriverStore({ db: h.db, audit: h.audit, broadcast: () => undefined });
    expect(again.getDriverState().driver).toEqual({ state: 'WAITING_RESET', resumeAt: 5555 });
  });
});

describe('project states', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('syncProjects creates IDLE rows and leaves existing rows alone, silently', () => {
    expect(h.store.listProjectStates().map((p) => [p.projectId, p.project.state])).toEqual([
      [P, 'IDLE'],
      [OTHER, 'IDLE'],
    ]);
    h.store.applyProjectEvent(P, { type: 'exhaust' });
    h.sent.length = 0;
    h.store.syncProjects([P, 'third']);
    expect(h.store.getProjectState(P)?.project).toEqual({ state: 'EXHAUSTED' });
    expect(h.store.getProjectState('third')?.project).toEqual({ state: 'IDLE' });
    expect(h.sent).toEqual([]);
    expect(auditRows(h).filter((r) => r.entity_id === 'third')).toEqual([]);
  });

  it('getProjectState returns null for an unknown project', () => {
    expect(h.store.getProjectState('nope')).toBeNull();
  });

  it('rejects events for an unknown project', () => {
    const r = h.store.applyProjectEvent('nope', { type: 'exhaust' });
    expect(!r.ok && r.error.code).toBe('unknown_project');
    const c = h.store.createHeldItem({
      projectId: 'nope',
      sessionId: null,
      reason: 'preflight',
      detail: {},
    });
    expect(!c.ok && c.error.code).toBe('unknown_project');
  });

  it('audits and broadcasts a project transition', () => {
    h.clock.t = 1200;
    const r = h.store.applyProjectEvent(P, { type: 'exhaust' }, 'loop');
    expect(r.ok && r.value).toEqual({
      projectId: P,
      project: { state: 'EXHAUSTED' },
      updatedAt: 1200,
    });
    expect(auditRows(h)).toEqual([
      {
        action: 'driver.project',
        entity_type: 'driver_project',
        entity_id: P,
        actor: 'loop',
        details: {
          from: { state: 'IDLE' },
          to: { state: 'EXHAUSTED' },
          event: { type: 'exhaust' },
        },
      },
    ]);
    expect(h.sent).toEqual([
      {
        type: 'driver:project',
        project: { projectId: P, project: { state: 'EXHAUSTED' }, updatedAt: 1200 },
      },
    ]);
  });

  it('returns illegal_transition for an illegal project event and writes nothing', () => {
    const r = h.store.applyProjectEvent(P, { type: 'ready' });
    expect(!r.ok && r.error.code).toBe('illegal_transition');
    expect(auditRows(h)).toEqual([]);
    expect(h.sent).toEqual([]);
  });
});

describe('sessions', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('records a session with startedAt from now', () => {
    h.clock.t = 1300;
    const s = mustOk(h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' }));
    expect(s).toEqual({
      sessionId: 's1',
      claudeSessionId: null,
      projectId: P,
      machineId: 'm1',
      startedAt: 1300,
      endedAt: null,
      outcome: null,
    });
    expect(h.store.getSession('s1')).toEqual(s);
    expect(h.store.getSession('zzz')).toBeNull();
    expect(h.sent).toEqual([]);
    expect(auditRows(h)).toEqual([]);
  });

  it('rejects a duplicate session id and an unknown project', () => {
    mustOk(h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' }));
    const dup = h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' });
    expect(!dup.ok && dup.error.code).toBe('duplicate_session');
    const unk = h.store.recordSession({ sessionId: 's2', projectId: 'nope', machineId: 'm1' });
    expect(!unk.ok && unk.error.code).toBe('unknown_project');
  });

  it('sets and finds by the Claude session id', () => {
    mustOk(h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' }));
    const s = mustOk(h.store.setClaudeSessionId('s1', 'claude-1'));
    expect(s.claudeSessionId).toBe('claude-1');
    expect(h.store.findSessionByClaudeId('claude-1')?.sessionId).toBe('s1');
    expect(h.store.findSessionByClaudeId('other')).toBeNull();
    const missing = h.store.setClaudeSessionId('nope', 'c');
    expect(!missing.ok && missing.error.code).toBe('not_found');
  });

  it('refuses a Claude session id already held by another session', () => {
    mustOk(h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' }));
    mustOk(h.store.recordSession({ sessionId: 's2', projectId: P, machineId: 'm1' }));
    mustOk(h.store.setClaudeSessionId('s1', 'claude-1'));
    const dup = h.store.setClaudeSessionId('s2', 'claude-1');
    expect(!dup.ok && dup.error.code).toBe('duplicate_session');
    expect(h.store.getSession('s2')?.claudeSessionId).toBeNull();
    expect(h.store.setClaudeSessionId('s1', 'claude-1').ok).toBe(true);
  });

  it('lists the latest ended_at per project and omits projects with no ended session', () => {
    const rec = (id: string, project: string): void => {
      mustOk(h.store.recordSession({ sessionId: id, projectId: project, machineId: 'm1' }));
    };
    rec('a1', P);
    rec('a2', P);
    rec('a3', P);
    rec('b1', OTHER);
    h.clock.t = 1100;
    mustOk(h.store.endSession('a1', 'done'));
    h.clock.t = 1300;
    mustOk(h.store.endSession('a2', 'done'));
    expect(h.store.listLastSessionEnds()).toEqual(new Map([[P, 1300]]));
  });

  it('ends a session once', () => {
    mustOk(h.store.recordSession({ sessionId: 's1', projectId: P, machineId: 'm1' }));
    h.clock.t = 1400;
    const s = mustOk(h.store.endSession('s1', 'done'));
    expect(s.endedAt).toBe(1400);
    expect(s.outcome).toBe('done');
    const again = h.store.endSession('s1', 'done');
    expect(!again.ok && again.error.code).toBe('session_ended');
    const missing = h.store.endSession('nope', 'done');
    expect(!missing.ok && missing.error.code).toBe('not_found');
  });

  it('refuses activate for an unknown, foreign or ended session', () => {
    const unknown = h.store.applyProjectEvent(P, { type: 'activate', sessionId: 'nope' });
    expect(!unknown.ok && unknown.error.code).toBe('unknown_session');

    mustOk(h.store.recordSession({ sessionId: 'x', projectId: OTHER, machineId: 'm1' }));
    const foreign = h.store.applyProjectEvent(P, { type: 'activate', sessionId: 'x' });
    expect(!foreign.ok && foreign.error.code).toBe('session_project_mismatch');

    mustOk(h.store.recordSession({ sessionId: 'e', projectId: P, machineId: 'm1' }));
    mustOk(h.store.endSession('e', 'done'));
    const ended = h.store.applyProjectEvent(P, { type: 'activate', sessionId: 'e' });
    expect(!ended.ok && ended.error.code).toBe('session_ended');

    expect(h.store.getProjectState(P)?.project).toEqual({ state: 'IDLE' });
    expect(auditRows(h)).toEqual([]);
  });
});

describe('held items', () => {
  let h: Harness;
  beforeEach(() => {
    h = setup();
  });

  it('holds an ACTIVE project and records audit rows and broadcasts', () => {
    activeWithSession(h);
    h.clock.t = 1100;
    const { item, project } = mustOk(
      h.store.createHeldItem(
        { projectId: P, sessionId: 's1', reason: 'question', detail: { q: 'which?' } },
        'hook',
      ),
    );
    expect(item).toEqual({
      id: 'id-1',
      projectId: P,
      sessionId: 's1',
      reason: 'question',
      detail: { q: 'which?' },
      createdAt: 1100,
      resolvedAt: null,
      resolution: null,
    });
    expect(project.project).toEqual({ state: 'HELD', sessionId: 's1' });
    expect(h.store.getHeldItem('id-1')).toEqual(item);
    expect(h.store.listHeldItems({ open: true })).toEqual([item]);

    const rows = auditRows(h).filter(
      (r) =>
        r.action !== 'driver.project' ||
        (r.details as { event: { type: string } }).event.type === 'hold',
    );
    expect(rows.map((r) => r.action)).toEqual(['driver.held.created', 'driver.project']);
    expect(rows[1]).toMatchObject({
      entity_type: 'driver_project',
      entity_id: P,
      actor: 'hook',
      details: {
        from: { state: 'ACTIVE', sessionId: 's1' },
        to: { state: 'HELD', sessionId: 's1' },
        event: { type: 'hold' },
      },
    });
    expect(rows[0]).toMatchObject({
      entity_type: 'held_item',
      entity_id: 'id-1',
      actor: 'hook',
      details: { projectId: P, sessionId: 's1', reason: 'question' },
    });
    expect(h.sent.map((m) => m.type).sort()).toEqual(['driver:held', 'driver:project']);
    expect(h.sent.find((m) => m.type === 'driver:held')).toEqual({ type: 'driver:held', item });
    expect(h.sent.find((m) => m.type === 'driver:project')).toEqual({
      type: 'driver:project',
      project,
    });
  });

  it('holds an IDLE project with a null session', () => {
    const { project } = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    expect(project.project).toEqual({ state: 'HELD', sessionId: null });
  });

  it('validates the session on createHeldItem but allows an ended one', () => {
    const unknown = h.store.createHeldItem({
      projectId: P,
      sessionId: 'nope',
      reason: 'danger',
      detail: {},
    });
    expect(!unknown.ok && unknown.error.code).toBe('unknown_session');
    mustOk(h.store.recordSession({ sessionId: 'x', projectId: OTHER, machineId: 'm1' }));
    const foreign = h.store.createHeldItem({
      projectId: P,
      sessionId: 'x',
      reason: 'danger',
      detail: {},
    });
    expect(!foreign.ok && foreign.error.code).toBe('session_project_mismatch');
    mustOk(h.store.recordSession({ sessionId: 'e', projectId: P, machineId: 'm1' }));
    mustOk(h.store.endSession('e', 'done'));
    const ended = h.store.createHeldItem({
      projectId: P,
      sessionId: 'e',
      reason: 'review',
      detail: {},
    });
    expect(ended.ok).toBe(true);
  });

  it('fails the whole call when the project is EXHAUSTED', () => {
    h.store.applyProjectEvent(P, { type: 'exhaust' });
    h.sent.length = 0;
    const before = auditRows(h).length;
    const r = h.store.createHeldItem({
      projectId: P,
      sessionId: null,
      reason: 'blocked',
      detail: {},
    });
    expect(!r.ok && r.error.code).toBe('illegal_transition');
    expect(h.store.listHeldItems()).toEqual([]);
    expect(auditRows(h).length).toBe(before);
    expect(h.sent).toEqual([]);
  });

  it('refuses activate while a hold is open and changes nothing', () => {
    activeWithSession(h);
    mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: 's1', reason: 'question', detail: {} }),
    );
    h.sent.length = 0;
    const before = auditRows(h).length;
    const r = h.store.applyProjectEvent(P, { type: 'activate', sessionId: 's1' });
    expect(!r.ok && r.error.code).toBe('open_hold');
    expect(h.store.getProjectState(P)?.project).toEqual({ state: 'HELD', sessionId: 's1' });
    expect(auditRows(h).length).toBe(before);
    expect(h.sent).toEqual([]);
  });

  it('refuses release from HELD while any hold is open', () => {
    mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    const r = h.store.applyProjectEvent(P, { type: 'release' });
    expect(!r.ok && r.error.code).toBe('open_hold');
  });

  it('resolves with then=activate: item resolved, project ACTIVE, audited', () => {
    activeWithSession(h);
    const { item } = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: 's1', reason: 'question', detail: {} }),
    );
    h.sent.length = 0;
    const before = auditRows(h).length;
    h.clock.t = 1600;
    const out = mustOk(
      h.store.resolveHeldItem(item.id, 'answered', { type: 'activate', sessionId: 's1' }, 'user'),
    );
    expect(out.item).toMatchObject({ resolvedAt: 1600, resolution: 'answered' });
    expect(out.project.project).toEqual({ state: 'ACTIVE', sessionId: 's1' });
    expect(h.store.listHeldItems({ open: true })).toEqual([]);
    expect(h.store.listHeldItems({ open: false })).toEqual([out.item]);

    const rows = auditRows(h).slice(before);
    expect(rows.map((r) => r.action)).toEqual(['driver.held.resolved', 'driver.project']);
    expect(rows[1]).toMatchObject({
      entity_type: 'driver_project',
      entity_id: P,
      actor: 'user',
      details: {
        from: { state: 'HELD', sessionId: 's1' },
        to: { state: 'ACTIVE', sessionId: 's1' },
        event: { type: 'activate', sessionId: 's1' },
      },
    });
    expect(rows[0]).toMatchObject({
      entity_type: 'held_item',
      entity_id: item.id,
      actor: 'user',
      details: { projectId: P, resolution: 'answered' },
    });
    expect(h.sent.map((m) => m.type).sort()).toEqual(['driver:held', 'driver:project']);
  });

  it('resolves without then and leaves the project HELD', () => {
    const { item } = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    h.sent.length = 0;
    const out = mustOk(h.store.resolveHeldItem(item.id, 'discarded'));
    expect(out.project.project).toEqual({ state: 'HELD', sessionId: null });
    expect(h.sent.map((m) => m.type)).toEqual(['driver:held']);
  });

  it('refuses to resolve twice and an unknown id', () => {
    const { item } = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    mustOk(h.store.resolveHeldItem(item.id, 'released'));
    const again = h.store.resolveHeldItem(item.id, 'released');
    expect(!again.ok && again.error.code).toBe('already_resolved');
    const missing = h.store.resolveHeldItem('nope', 'released');
    expect(!missing.ok && missing.error.code).toBe('not_found');
  });

  it('refuses then=release while a second hold is open, and rolls back the resolve', () => {
    const a = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'blocked', detail: {} }),
    );
    h.sent.length = 0;
    const before = auditRows(h).length;
    const r = h.store.resolveHeldItem(a.item.id, 'released', { type: 'release' });
    expect(!r.ok && r.error.code).toBe('open_hold');
    expect(h.store.getHeldItem(a.item.id)?.resolvedAt).toBeNull();
    expect(auditRows(h).length).toBe(before);
    expect(h.sent).toEqual([]);
  });

  it('allows release after the last hold is resolved', () => {
    const a = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    const out = mustOk(h.store.resolveHeldItem(a.item.id, 'released', { type: 'release' }));
    expect(out.project.project).toEqual({ state: 'IDLE' });
  });

  it('rolls back the resolve when then is illegal', () => {
    activeWithSession(h);
    const { item } = mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: 's1', reason: 'question', detail: {} }),
    );
    h.sent.length = 0;
    const before = auditRows(h).length;
    const r = h.store.resolveHeldItem(item.id, 'answered', { type: 'exhaust' });
    expect(!r.ok && r.error.code).toBe('illegal_transition');
    expect(h.store.getHeldItem(item.id)?.resolvedAt).toBeNull();
    expect(h.store.getHeldItem(item.id)?.resolution).toBeNull();
    expect(auditRows(h).length).toBe(before);
    expect(h.sent).toEqual([]);
  });

  it('filters held items by project', () => {
    mustOk(
      h.store.createHeldItem({ projectId: P, sessionId: null, reason: 'preflight', detail: {} }),
    );
    mustOk(
      h.store.createHeldItem({
        projectId: OTHER,
        sessionId: null,
        reason: 'preflight',
        detail: {},
      }),
    );
    expect(h.store.listHeldItems({ projectId: OTHER }).map((i) => i.projectId)).toEqual([OTHER]);
    expect(h.store.listHeldItems()).toHaveLength(2);
    expect(h.store.getHeldItem('nope')).toBeNull();
  });

  it('persists project and held state across stores on the same db', () => {
    mustOk(
      h.store.createHeldItem({
        projectId: P,
        sessionId: null,
        reason: 'preflight',
        detail: { a: 1 },
      }),
    );
    const again = createDriverStore({ db: h.db, audit: h.audit, broadcast: () => undefined });
    expect(again.getProjectState(P)?.project).toEqual({ state: 'HELD', sessionId: null });
    expect(again.listHeldItems({ open: true })[0]?.detail).toEqual({ a: 1 });
  });
});
