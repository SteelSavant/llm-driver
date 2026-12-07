import { plannerTracksSchema, type ProjectConfig, type ProjectState } from '@chq/shared';
import type { DriverStore, StoreError } from './store.js';

export const DEFAULT_MAX_CONCURRENT = 1;
export const EXHAUSTED_RECHECK_SECONDS = 600;

/** What the planner said about one project. Absent from the map = unknown (agent unreachable, planner failed). */
export interface ProjectReadiness {
  /** Keys of tracks that pass the filters and have a next ticket, in planner order. */
  readyTracks: string[];
  /** Open tickets left in the project: sum of own_remaining over every planner row. null = unknown (a row lacked own_remaining). */
  ticketsLeft: number | null;
}

export interface ProjectPickState {
  state: ProjectState;
  /** Epoch seconds of the project's most recent ended driven session; null if none ever ended. */
  lastSessionEndedAt: number | null;
}

export interface PickMachine {
  id: string;
  online: boolean;
  capabilities: readonly string[];
}

export interface PickLimits {
  maxConcurrent?: number;
}

export type PickSkip =
  | { projectId: string; reason: 'disabled' }
  | { projectId: string; reason: 'unknown_state' }
  | { projectId: string; reason: 'active' }
  | { projectId: string; reason: 'held' }
  | { projectId: string; reason: 'exhausted' }
  | { projectId: string; reason: 'readiness_unknown' }
  | { projectId: string; reason: 'no_ready_tracks' }
  | { projectId: string; reason: 'machine_unknown'; machineId: string }
  | { projectId: string; reason: 'machine_offline'; machineId: string }
  | { projectId: string; reason: 'missing_requires'; machineId: string; missing: string[] }
  | { projectId: string; reason: 'machine_busy'; machineId: string; activeProjectId: string }
  | { projectId: string; reason: 'concurrency_cap'; active: number; maxConcurrent: number }
  | { projectId: string; reason: 'outranked'; by: string };

export type PickSkipReason = PickSkip['reason'];

export interface PickResult {
  /** The chosen project, or null when nothing qualifies. */
  pick: ProjectConfig | null;
  /** Every project that qualifies, best first (pick === eligible[0] ?? null). */
  eligible: ProjectConfig[];
  /** One entry for every input project that wasn't picked, in input order. */
  skipped: PickSkip[];
}

function compareEligible(
  a: ProjectConfig,
  b: ProjectConfig,
  states: ReadonlyMap<string, ProjectPickState>,
  readiness: ReadonlyMap<string, ProjectReadiness>,
): number {
  if (a.priority !== b.priority) return b.priority - a.priority;
  const la = readiness.get(a.id)?.ticketsLeft ?? null;
  const lb = readiness.get(b.id)?.ticketsLeft ?? null;
  if (la !== lb) {
    if (la === null) return 1;
    if (lb === null) return -1;
    return la - lb;
  }
  const ta = states.get(a.id)?.lastSessionEndedAt ?? null;
  const tb = states.get(b.id)?.lastSessionEndedAt ?? null;
  if (ta !== tb) {
    if (ta === null) return -1;
    if (tb === null) return 1;
    return ta - tb;
  }
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

/** Choose the next Project to run. Pure: takes no clock and mutates nothing. */
export function pickNext(
  projects: readonly ProjectConfig[],
  states: ReadonlyMap<string, ProjectPickState>,
  readiness: ReadonlyMap<string, ProjectReadiness>,
  machines: ReadonlyMap<string, PickMachine>,
  limits?: PickLimits,
): PickResult {
  const maxConcurrent = limits?.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
  let active = 0;
  for (const s of states.values()) if (s.state.state === 'ACTIVE') active++;

  const skips = new Map<string, PickSkip>();
  const eligible: ProjectConfig[] = [];

  for (const p of projects) {
    const skip = firstSkip(p);
    if (skip) skips.set(p.id, skip);
    else eligible.push(p);
  }

  function firstSkip(p: ProjectConfig): PickSkip | null {
    const projectId = p.id;
    if (!p.enabled) return { projectId, reason: 'disabled' };
    const st = states.get(projectId);
    if (!st) return { projectId, reason: 'unknown_state' };
    switch (st.state.state) {
      case 'ACTIVE':
        return { projectId, reason: 'active' };
      case 'HELD':
        return { projectId, reason: 'held' };
      case 'EXHAUSTED':
        return { projectId, reason: 'exhausted' };
      case 'IDLE':
        break;
    }
    const ready = readiness.get(projectId);
    if (!ready) return { projectId, reason: 'readiness_unknown' };
    if (ready.readyTracks.length === 0) return { projectId, reason: 'no_ready_tracks' };
    const machineId = p.machine;
    const m = machines.get(machineId);
    if (!m) return { projectId, reason: 'machine_unknown', machineId };
    if (!m.online) return { projectId, reason: 'machine_offline', machineId };
    const missing = p.requires.filter((r) => !m.capabilities.includes(r));
    if (missing.length > 0) return { projectId, reason: 'missing_requires', machineId, missing };
    const busy = projects.find(
      (o) =>
        o.id !== projectId && o.machine === machineId && states.get(o.id)?.state.state === 'ACTIVE',
    );
    if (busy) return { projectId, reason: 'machine_busy', machineId, activeProjectId: busy.id };
    if (active >= maxConcurrent) {
      return { projectId, reason: 'concurrency_cap', active, maxConcurrent };
    }
    return null;
  }

  const ordered = [...eligible].sort((a, b) => compareEligible(a, b, states, readiness));
  const pick = ordered[0] ?? null;
  if (pick) {
    for (const p of ordered.slice(1))
      skips.set(p.id, { projectId: p.id, reason: 'outranked', by: pick.id });
  }
  const skipped: PickSkip[] = [];
  for (const p of projects) {
    const s = skips.get(p.id);
    if (s) skipped.push(s);
  }
  return { pick, eligible: ordered, skipped };
}

export type ParseReadinessResult =
  | { ok: true; readiness: ProjectReadiness }
  | { ok: false; error: string };

/** Parse planner stdout (`tracks --json`). Never throws. */
export function parsePlannerReadiness(stdout: string): ParseReadinessResult {
  let json: unknown;
  try {
    json = JSON.parse(stdout);
  } catch (err) {
    return {
      ok: false,
      error: `Planner output is not valid JSON: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  const parsed = plannerTracksSchema.safeParse(json);
  if (!parsed.success) {
    return {
      ok: false,
      error: `Planner output has an unexpected shape for tracks: ${parsed.error.message}`,
    };
  }
  let ticketsLeft: number | null = 0;
  for (const t of parsed.data) {
    if (t.own_remaining === undefined) {
      ticketsLeft = null;
      break;
    }
    ticketsLeft += t.own_remaining;
  }
  return {
    ok: true,
    readiness: {
      readyTracks: parsed.data.filter((t) => t.passes && t.next !== null).map((t) => t.key),
      ticketsLeft,
    },
  };
}

export interface ReadinessEvent {
  projectId: string;
  event: { type: 'exhaust' } | { type: 'ready' };
}

/** IDLE with no ready tracks -> exhaust; EXHAUSTED with ready tracks -> ready. Unknown readiness changes nothing. */
export function readinessEvents(
  states: ReadonlyMap<string, ProjectState>,
  readiness: ReadonlyMap<string, ProjectReadiness>,
): ReadinessEvent[] {
  const events: ReadinessEvent[] = [];
  for (const [projectId, state] of states) {
    const r = readiness.get(projectId);
    if (!r) continue;
    const hasWork = r.readyTracks.length > 0;
    if (state.state === 'IDLE' && !hasWork) events.push({ projectId, event: { type: 'exhaust' } });
    else if (state.state === 'EXHAUSTED' && hasWork)
      events.push({ projectId, event: { type: 'ready' } });
  }
  return events.sort((a, b) =>
    a.projectId < b.projectId ? -1 : a.projectId > b.projectId ? 1 : 0,
  );
}

export interface SyncReadinessResult {
  applied: ReadinessEvent[];
  errors: Array<{ projectId: string; error: StoreError }>;
}

/** Apply readinessEvents through the store, which audits and broadcasts. Never throws. */
export function syncReadiness(
  store: Pick<DriverStore, 'listProjectStates' | 'applyProjectEvent'>,
  readiness: ReadonlyMap<string, ProjectReadiness>,
  actor = 'driver',
): SyncReadinessResult {
  const states = new Map(store.listProjectStates().map((s) => [s.projectId, s.project]));
  const result: SyncReadinessResult = { applied: [], errors: [] };
  for (const ev of readinessEvents(states, readiness)) {
    const r = store.applyProjectEvent(ev.projectId, ev.event, actor);
    if (r.ok) result.applied.push(ev);
    else result.errors.push({ projectId: ev.projectId, error: r.error });
  }
  return result;
}

/** True when an EXHAUSTED re-check is allowed: never checked, or at least intervalSeconds since the last check. */
export function exhaustedRecheckDue(
  lastCheckedAt: number | null,
  now: number,
  intervalSeconds = EXHAUSTED_RECHECK_SECONDS,
): boolean {
  return lastCheckedAt === null || now - lastCheckedAt >= intervalSeconds;
}
