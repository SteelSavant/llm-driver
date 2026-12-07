import { describe, expect, it } from 'vitest';
import type { ProjectConfig, ProjectState } from '@chq/shared';
import { initDatabase } from '../../db.js';
import { createAuditLogger } from '../../audit-log.js';
import { createDriverStore } from '../store.js';
import {
  exhaustedRecheckDue,
  parsePlannerReadiness,
  pickNext,
  readinessEvents,
  syncReadiness,
  type PickMachine,
  type ProjectPickState,
  type ProjectReadiness,
} from '../pick.js';

function project(id: string, over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    id,
    machine: 'm1',
    path: `/work/${id}`,
    priority: 0,
    enabled: true,
    requires: [],
    steering: [],
    ...over,
  };
}

const IDLE: ProjectPickState = { state: { state: 'IDLE' }, lastSessionEndedAt: null };
const idleEnded = (t: number): ProjectPickState => ({
  state: { state: 'IDLE' },
  lastSessionEndedAt: t,
});
const withState = (state: ProjectState): ProjectPickState => ({ state, lastSessionEndedAt: null });
const READY: ProjectReadiness = { readyTracks: ['1a'], ticketsLeft: 5 };
const left = (n: number | null): ProjectReadiness => ({ readyTracks: ['1a'], ticketsLeft: n });

function machine(id: string, over: Partial<PickMachine> = {}): PickMachine {
  return { id, online: true, capabilities: [], ...over };
}

interface World {
  projects: ProjectConfig[];
  states: Map<string, ProjectPickState>;
  readiness: Map<string, ProjectReadiness>;
  machines: Map<string, PickMachine>;
}

/** Every project IDLE and ready, every machine online. */
function world(projects: ProjectConfig[]): World {
  return {
    projects,
    states: new Map(projects.map((p) => [p.id, IDLE])),
    readiness: new Map(projects.map((p) => [p.id, READY])),
    machines: new Map(projects.map((p) => [p.machine, machine(p.machine)])),
  };
}

function run(w: World, limits?: { maxConcurrent?: number }): ReturnType<typeof pickNext> {
  return pickNext(w.projects, w.states, w.readiness, w.machines, limits);
}

describe('pickNext priority and ties', () => {
  it('picks the highest priority and lists eligible in priority order', () => {
    const w = world([
      project('low', { priority: 1, machine: 'm1' }),
      project('high', { priority: 9, machine: 'm2' }),
      project('mid', { priority: 5, machine: 'm3' }),
    ]);
    const r = run(w);
    expect(r.pick?.id).toBe('high');
    expect(r.eligible.map((p) => p.id)).toEqual(['high', 'mid', 'low']);
  });

  it('breaks a priority tie by earliest last session end', () => {
    const w = world([
      project('a', { machine: 'm1' }),
      project('b', { machine: 'm2' }),
      project('c', { machine: 'm3' }),
    ]);
    w.states.set('a', idleEnded(300));
    w.states.set('b', idleEnded(100));
    w.states.set('c', idleEnded(200));
    expect(run(w).eligible.map((p) => p.id)).toEqual(['b', 'c', 'a']);
  });

  it('puts a project that never ran before any that did', () => {
    const w = world([project('a', { machine: 'm1' }), project('b', { machine: 'm2' })]);
    w.states.set('a', idleEnded(1));
    expect(run(w).pick?.id).toBe('b');
  });

  it('breaks an equal-time tie by id using code-unit order', () => {
    const w = world([
      project('b', { machine: 'm1' }),
      project('a', { machine: 'm2' }),
      project('a1', { machine: 'm3' }),
    ]);
    w.states.set('a', idleEnded(5));
    w.states.set('b', idleEnded(5));
    w.states.set('a1', idleEnded(5));
    expect(run(w).eligible.map((p) => p.id)).toEqual(['a', 'a1', 'b']);
  });

  it('prefers priority over round robin', () => {
    const w = world([
      project('old', { priority: 1, machine: 'm1' }),
      project('hot', { priority: 2, machine: 'm2' }),
    ]);
    w.states.set('hot', idleEnded(999));
    expect(run(w).pick?.id).toBe('hot');
  });
});

describe('pickNext tickets left', () => {
  function tied(a: number | null, b: number | null): World {
    const w = world([project('a', { machine: 'm1' }), project('b', { machine: 'm2' })]);
    w.readiness.set('a', left(a));
    w.readiness.set('b', left(b));
    return w;
  }

  it('prefers fewer tickets left at equal priority, even if it ran more recently', () => {
    const w = tied(7, 2);
    w.states.set('a', idleEnded(1));
    w.states.set('b', idleEnded(999));
    const r = run(w);
    expect(r.pick?.id).toBe('b');
    expect(r.eligible.map((p) => p.id)).toEqual(['b', 'a']);
    expect(r.skipped).toEqual([{ projectId: 'a', reason: 'outranked', by: 'b' }]);
  });

  it('prefers higher priority over fewer tickets left', () => {
    const w = world([
      project('hot', { priority: 2, machine: 'm1' }),
      project('near', { priority: 1, machine: 'm2' }),
    ]);
    w.readiness.set('hot', left(50));
    w.readiness.set('near', left(1));
    expect(run(w).pick?.id).toBe('hot');
  });

  it('falls back to earliest last session end when counts are equal', () => {
    const w = tied(3, 3);
    w.states.set('a', idleEnded(200));
    w.states.set('b', idleEnded(100));
    expect(run(w).pick?.id).toBe('b');
  });

  it('prefers a known count over an unknown one, whatever the run history', () => {
    const w = tied(null, 40);
    w.states.set('b', idleEnded(999));
    expect(run(w).eligible.map((p) => p.id)).toEqual(['b', 'a']);
  });

  it('treats two unknown counts as a tie and falls through to last session end', () => {
    const w = tied(null, null);
    w.states.set('a', idleEnded(200));
    w.states.set('b', idleEnded(100));
    expect(run(w).pick?.id).toBe('b');
  });

  it('never skips a project because its count is unknown', () => {
    const w = world([project('a')]);
    w.readiness.set('a', left(null));
    expect(run(w).pick?.id).toBe('a');
  });

  it('breaks a full tie between never-run projects by id, whatever the input order', () => {
    const w = tied(3, 3);
    expect(run(w).pick?.id).toBe('a');
    expect(run(w).pick?.id).toBe('a');
    const rev = { ...w, projects: [...w.projects].reverse() };
    expect(run(rev).pick?.id).toBe('a');
  });
});

describe('pickNext skips', () => {
  it('skips a project on an offline machine', () => {
    const w = world([project('a')]);
    w.machines.set('m1', machine('m1', { online: false }));
    const r = run(w);
    expect(r.pick).toBeNull();
    expect(r.skipped).toEqual([{ projectId: 'a', reason: 'machine_offline', machineId: 'm1' }]);
  });

  it('skips a project whose machine is unknown', () => {
    const w = world([project('a')]);
    w.machines.clear();
    expect(run(w).skipped).toEqual([
      { projectId: 'a', reason: 'machine_unknown', machineId: 'm1' },
    ]);
  });

  it('lists exactly the missing requires, in requires order', () => {
    const w = world([project('a', { requires: ['gpu', 'docker', 'node'] })]);
    w.machines.set('m1', machine('m1', { capabilities: ['docker'] }));
    expect(run(w).skipped).toEqual([
      { projectId: 'a', reason: 'missing_requires', machineId: 'm1', missing: ['gpu', 'node'] },
    ]);
  });

  it('accepts a project whose requires are all met', () => {
    const w = world([project('a', { requires: ['gpu'] })]);
    w.machines.set('m1', machine('m1', { capabilities: ['gpu', 'docker'] }));
    expect(run(w).pick?.id).toBe('a');
  });

  it('skips held, exhausted, active, disabled and unknown-state projects with their reason', () => {
    const w = world([
      project('held', { machine: 'm1' }),
      project('exh', { machine: 'm2' }),
      project('act', { machine: 'm3' }),
      project('off', { machine: 'm4', enabled: false }),
      project('nostate', { machine: 'm5' }),
    ]);
    w.states.set('held', withState({ state: 'HELD', sessionId: 's1' }));
    w.states.set('exh', withState({ state: 'EXHAUSTED' }));
    w.states.set('act', withState({ state: 'ACTIVE', sessionId: 's2' }));
    w.states.delete('nostate');
    const r = run(w, { maxConcurrent: 5 });
    expect(r.pick).toBeNull();
    expect(r.skipped.map((s) => [s.projectId, s.reason])).toEqual([
      ['held', 'held'],
      ['exh', 'exhausted'],
      ['act', 'active'],
      ['off', 'disabled'],
      ['nostate', 'unknown_state'],
    ]);
  });

  it('skips unknown readiness and no ready tracks', () => {
    const w = world([project('unk', { machine: 'm1' }), project('none', { machine: 'm2' })]);
    w.readiness.delete('unk');
    w.readiness.set('none', { readyTracks: [], ticketsLeft: 0 });
    const r = run(w);
    expect(r.pick).toBeNull();
    expect(r.skipped.map((s) => [s.projectId, s.reason])).toEqual([
      ['unk', 'readiness_unknown'],
      ['none', 'no_ready_tracks'],
    ]);
  });

  it('reports the first failing check only', () => {
    const w = world([project('a', { enabled: false })]);
    w.machines.set('m1', machine('m1', { online: false }));
    expect(run(w).skipped).toEqual([{ projectId: 'a', reason: 'disabled' }]);
  });
});

describe('pickNext concurrency', () => {
  function busyWorld(): World {
    const w = world([project('busy', { machine: 'm1' }), project('free', { machine: 'm2' })]);
    w.states.set('busy', withState({ state: 'ACTIVE', sessionId: 's1' }));
    return w;
  }

  it('caps at one active session by default', () => {
    const r = run(busyWorld());
    expect(r.pick).toBeNull();
    expect(r.skipped).toContainEqual({
      projectId: 'free',
      reason: 'concurrency_cap',
      active: 1,
      maxConcurrent: 1,
    });
  });

  it('picks when maxConcurrent allows another', () => {
    expect(run(busyWorld(), { maxConcurrent: 2 }).pick?.id).toBe('free');
  });

  it('counts active projects that are not in the project list', () => {
    const w = world([project('free')]);
    w.states.set('ghost', withState({ state: 'ACTIVE', sessionId: 's9' }));
    expect(run(w).pick).toBeNull();
  });

  it('does not count held projects toward the cap', () => {
    const w = busyWorld();
    w.states.set('busy', withState({ state: 'HELD', sessionId: 's1' }));
    expect(run(w).pick?.id).toBe('free');
  });

  it('skips a project whose machine already has an active project', () => {
    const w = world([project('busy', { machine: 'm1' }), project('same', { machine: 'm1' })]);
    w.states.set('busy', withState({ state: 'ACTIVE', sessionId: 's1' }));
    expect(run(w, { maxConcurrent: 5 }).skipped).toContainEqual({
      projectId: 'same',
      reason: 'machine_busy',
      machineId: 'm1',
      activeProjectId: 'busy',
    });
  });
});

describe('pickNext result', () => {
  it('reports every project once with nothing picked', () => {
    const w = world([project('a', { machine: 'm1' }), project('b', { machine: 'm2' })]);
    w.readiness.clear();
    const r = run(w);
    expect(r.pick).toBeNull();
    expect(r.eligible).toEqual([]);
    expect(r.skipped.map((s) => s.projectId)).toEqual(['a', 'b']);
  });

  it('marks eligible losers as outranked by the pick, in input order', () => {
    const w = world([
      project('a', { priority: 1, machine: 'm1' }),
      project('b', { priority: 9, machine: 'm2' }),
      project('c', { priority: 5, machine: 'm3' }),
    ]);
    const r = run(w);
    expect(r.pick?.id).toBe('b');
    expect(r.skipped).toEqual([
      { projectId: 'a', reason: 'outranked', by: 'b' },
      { projectId: 'c', reason: 'outranked', by: 'b' },
    ]);
  });

  it('does not mutate its inputs', () => {
    const w = world([
      project('a', { priority: 1, requires: ['x'] }),
      project('b', { priority: 2, machine: 'm2' }),
    ]);
    const before = structuredClone({
      p: w.projects,
      s: [...w.states],
      r: [...w.readiness],
      m: [...w.machines],
    });
    run(w);
    expect({
      p: w.projects,
      s: [...w.states],
      r: [...w.readiness],
      m: [...w.machines],
    }).toEqual(before);
  });
});

describe('parsePlannerReadiness', () => {
  it('lists the keys of tracks that pass and have a next ticket, ignoring extra fields', () => {
    const out = JSON.stringify([
      { key: '1a', name: 'One', passes: true, next: 'DRV-1', tickets: 3 },
      { key: '2', name: 'Two', passes: false, next: 'DRV-2' },
      { key: '3', name: 'Three', passes: true, next: null },
      { key: '4', name: 'Four', passes: true, next: 'DRV-4' },
    ]);
    expect(parsePlannerReadiness(out)).toEqual({
      ok: true,
      readiness: { readyTracks: ['1a', '4'], ticketsLeft: null },
    });
  });

  it('sums own_remaining over every row, passing or not', () => {
    const out = JSON.stringify([
      { key: '1a', name: 'One', passes: true, next: 'DRV-1', own_remaining: 3 },
      { key: '2', name: 'Two', passes: false, next: 'DRV-2', own_remaining: 2 },
      { key: '3', name: 'Three', passes: true, next: null, own_remaining: 0 },
      { key: '4', name: 'Four', passes: true, next: 'DRV-4', own_remaining: 4 },
    ]);
    expect(parsePlannerReadiness(out)).toEqual({
      ok: true,
      readiness: { readyTracks: ['1a', '4'], ticketsLeft: 9 },
    });
  });

  it('reports ticketsLeft null when any row lacks own_remaining, keeping ready tracks', () => {
    const out = JSON.stringify([
      { key: '1a', name: 'One', passes: true, next: 'DRV-1', own_remaining: 3 },
      { key: '2', name: 'Two', passes: true, next: 'DRV-2' },
    ]);
    expect(parsePlannerReadiness(out)).toEqual({
      ok: true,
      readiness: { readyTracks: ['1a', '2'], ticketsLeft: null },
    });
  });

  it('fails the parse on a negative or non-integer own_remaining', () => {
    for (const bad of [-1, 1.5]) {
      const out = JSON.stringify([
        { key: '1a', name: 'One', passes: true, next: 'DRV-1', own_remaining: bad },
      ]);
      expect(parsePlannerReadiness(out).ok).toBe(false);
    }
  });

  it('parses an empty array as no ready tracks', () => {
    expect(parsePlannerReadiness('[]')).toEqual({
      ok: true,
      readiness: { readyTracks: [], ticketsLeft: 0 },
    });
  });

  it('returns ok false for invalid JSON', () => {
    const r = parsePlannerReadiness('not json');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/json/i);
  });

  it('returns ok false for a wrong shape', () => {
    const r = parsePlannerReadiness('{"key":"1a"}');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/shape|tracks/i);
  });
});

describe('readinessEvents', () => {
  const states = new Map<string, ProjectState>([
    ['idle-empty', { state: 'IDLE' }],
    ['idle-ready', { state: 'IDLE' }],
    ['exh-ready', { state: 'EXHAUSTED' }],
    ['exh-empty', { state: 'EXHAUSTED' }],
    ['idle-unknown', { state: 'IDLE' }],
    ['exh-unknown', { state: 'EXHAUSTED' }],
    ['active', { state: 'ACTIVE', sessionId: 's' }],
    ['held', { state: 'HELD', sessionId: null }],
  ]);
  const readiness = new Map<string, ProjectReadiness>([
    ['idle-empty', { readyTracks: [], ticketsLeft: 0 }],
    ['idle-ready', READY],
    ['exh-ready', READY],
    ['exh-empty', { readyTracks: [], ticketsLeft: 0 }],
    ['active', { readyTracks: [], ticketsLeft: 0 }],
    ['held', READY],
  ]);

  it('exhausts idle projects with no ready tracks and revives exhausted ones with work, sorted', () => {
    expect(readinessEvents(states, readiness)).toEqual([
      { projectId: 'exh-ready', event: { type: 'ready' } },
      { projectId: 'idle-empty', event: { type: 'exhaust' } },
    ]);
  });
});

describe('syncReadiness', () => {
  function storeWith(ids: string[]): ReturnType<typeof createDriverStore> {
    const db = initDatabase(':memory:');
    const store = createDriverStore({
      db,
      audit: createAuditLogger(db),
      broadcast: () => undefined,
      now: () => 1000,
    });
    store.syncProjects(ids);
    return store;
  }

  it('moves IDLE to EXHAUSTED and EXHAUSTED to IDLE, leaving the rest', () => {
    const store = storeWith(['a', 'b', 'c']);
    expect(store.applyProjectEvent('b', { type: 'exhaust' }).ok).toBe(true);
    const r = syncReadiness(
      store,
      new Map([
        ['a', { readyTracks: [], ticketsLeft: 0 }],
        ['b', READY],
        ['c', READY],
      ]),
    );
    expect(r.errors).toEqual([]);
    expect(r.applied.map((e) => [e.projectId, e.event.type])).toEqual([
      ['a', 'exhaust'],
      ['b', 'ready'],
    ]);
    const byId = new Map(store.listProjectStates().map((s) => [s.projectId, s.project.state]));
    expect(Object.fromEntries(byId)).toEqual({ a: 'EXHAUSTED', b: 'IDLE', c: 'IDLE' });
  });

  it('collects store refusals instead of throwing', () => {
    const store = storeWith(['a']);
    const r = syncReadiness(
      {
        listProjectStates: store.listProjectStates,
        applyProjectEvent: () => ({ ok: false, error: { code: 'not_found', message: 'gone' } }),
      },
      new Map([['a', { readyTracks: [], ticketsLeft: 0 }]]),
    );
    expect(r.applied).toEqual([]);
    expect(r.errors).toEqual([{ projectId: 'a', error: { code: 'not_found', message: 'gone' } }]);
  });
});

describe('exhaustedRecheckDue', () => {
  it('is due when never checked', () => {
    expect(exhaustedRecheckDue(null, 1000)).toBe(true);
  });
  it('is not due at 599 s and due at 600 s', () => {
    expect(exhaustedRecheckDue(1000, 1599)).toBe(false);
    expect(exhaustedRecheckDue(1000, 1600)).toBe(true);
  });
  it('honours a custom interval', () => {
    expect(exhaustedRecheckDue(1000, 1059, 60)).toBe(false);
    expect(exhaustedRecheckDue(1000, 1060, 60)).toBe(true);
  });
});
