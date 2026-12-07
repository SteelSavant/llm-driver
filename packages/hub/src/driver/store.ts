import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  driverSessionSchema,
  driverStateSchema,
  driverStateSnapshotSchema,
  heldItemSchema,
  projectStateSchema,
  projectStateSnapshotSchema,
  type DriverSession,
  type DriverState,
  type DriverStateSnapshot,
  type HeldItem,
  type HoldReason,
  type HoldResolution,
  type HubToDashboardMessage,
  type ProjectStateSnapshot,
} from '@chq/shared';
import type { AuditLogger } from '../audit-log.js';
import {
  transitionDriver,
  transitionProject,
  type DriverEvent,
  type ProjectEvent,
  type TransitionResult,
} from './state.js';

export type StoreErrorCode =
  | 'illegal_transition'
  | 'unknown_project'
  | 'unknown_session'
  | 'session_project_mismatch'
  | 'session_ended'
  | 'open_hold'
  | 'not_found'
  | 'already_resolved'
  | 'duplicate_session';

export interface StoreError {
  code: StoreErrorCode;
  message: string;
}

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: StoreError };

/** Project events a caller may apply directly: a hold is only entered through createHeldItem. */
export type ExternalProjectEvent = Exclude<ProjectEvent, { type: 'hold' }>;

export interface DriverStoreDeps {
  db: Database.Database;
  audit: AuditLogger;
  broadcast: (msg: HubToDashboardMessage) => void;
  /** Epoch seconds. */
  now?: () => number;
  newId?: () => string;
}

export interface DriverStore {
  getDriverState(): DriverStateSnapshot;
  applyDriverEvent(event: DriverEvent, actor?: string): StoreResult<DriverStateSnapshot>;

  /** Insert an IDLE row for each id that has none. Existing rows untouched. No audit, no broadcast. */
  syncProjects(projectIds: readonly string[]): void;
  getProjectState(projectId: string): ProjectStateSnapshot | null;
  listProjectStates(): ProjectStateSnapshot[];
  applyProjectEvent(
    projectId: string,
    event: ExternalProjectEvent,
    actor?: string,
  ): StoreResult<ProjectStateSnapshot>;

  recordSession(input: {
    sessionId: string;
    projectId: string;
    machineId: string;
  }): StoreResult<DriverSession>;
  setClaudeSessionId(sessionId: string, claudeSessionId: string): StoreResult<DriverSession>;
  endSession(sessionId: string, outcome: string): StoreResult<DriverSession>;
  getSession(sessionId: string): DriverSession | null;
  /** Most recent ended_at per project, for projects with at least one ended session. */
  listLastSessionEnds(): Map<string, number>;
  findSessionByClaudeId(claudeSessionId: string): DriverSession | null;

  createHeldItem(
    input: {
      projectId: string;
      sessionId: string | null;
      reason: HoldReason;
      detail: Record<string, unknown>;
    },
    actor?: string,
  ): StoreResult<{ item: HeldItem; project: ProjectStateSnapshot }>;
  /** Resolve, then (optionally) apply `then` to the project, in one transaction. */
  resolveHeldItem(
    id: string,
    resolution: HoldResolution,
    then?: ExternalProjectEvent,
    actor?: string,
  ): StoreResult<{ item: HeldItem; project: ProjectStateSnapshot }>;
  getHeldItem(id: string): HeldItem | null;
  listHeldItems(filter?: { open?: boolean; projectId?: string }): HeldItem[];
}

interface DriverStateRow {
  state: string;
  reason: string | null;
  resume_at: number | null;
  updated_at: number;
}

interface ProjectRow {
  project_id: string;
  state: string;
  current_session_id: string | null;
  updated_at: number;
}

interface SessionRow {
  session_id: string;
  claude_session_id: string | null;
  project_id: string;
  machine_id: string;
  started_at: number;
  ended_at: number | null;
  outcome: string | null;
}

interface HeldRow {
  id: string;
  project_id: string;
  session_id: string | null;
  reason: string;
  detail: string;
  created_at: number;
  resolved_at: number | null;
  resolution: string | null;
}

/** Thrown inside a transaction to roll it back with a typed refusal. */
class Refusal extends Error {
  constructor(readonly error: StoreError) {
    super(error.message);
  }
}

function refuse(code: StoreErrorCode, message: string): never {
  throw new Refusal({ code, message });
}

function unwrap<S>(result: TransitionResult<S>): S {
  if (!result.ok) refuse('illegal_transition', result.error.message);
  return result.state;
}

function driverStateToRow(state: DriverState): {
  state: string;
  reason: string | null;
  resumeAt: number | null;
} {
  return {
    state: state.state,
    reason: state.state === 'STOPPED' ? state.reason : null,
    resumeAt: state.state === 'WAITING_RESET' ? state.resumeAt : null,
  };
}

function rowToDriverState(row: DriverStateRow): DriverStateSnapshot {
  const driver = driverStateSchema.parse(
    row.state === 'WAITING_RESET'
      ? { state: row.state, resumeAt: row.resume_at }
      : row.state === 'STOPPED'
        ? { state: row.state, reason: row.reason }
        : { state: row.state },
  );
  return driverStateSnapshotSchema.parse({ driver, updatedAt: row.updated_at });
}

function rowToProject(row: ProjectRow): ProjectStateSnapshot {
  const project = projectStateSchema.parse(
    row.state === 'ACTIVE' || row.state === 'HELD'
      ? { state: row.state, sessionId: row.current_session_id }
      : { state: row.state },
  );
  return projectStateSnapshotSchema.parse({
    projectId: row.project_id,
    project,
    updatedAt: row.updated_at,
  });
}

function rowToSession(row: SessionRow): DriverSession {
  return driverSessionSchema.parse({
    sessionId: row.session_id,
    claudeSessionId: row.claude_session_id,
    projectId: row.project_id,
    machineId: row.machine_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    outcome: row.outcome,
  });
}

function rowToHeld(row: HeldRow): HeldItem {
  return heldItemSchema.parse({
    id: row.id,
    projectId: row.project_id,
    sessionId: row.session_id,
    reason: row.reason,
    detail: JSON.parse(row.detail) as unknown,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
    resolution: row.resolution,
  });
}

export function createDriverStore(deps: DriverStoreDeps): DriverStore {
  const { db, audit, broadcast } = deps;
  const now = deps.now ?? ((): number => Math.floor(Date.now() / 1000));
  const newId = deps.newId ?? ((): string => randomUUID());

  const selectDriver = db.prepare('SELECT * FROM driver_state WHERE id = 1');
  const updateDriver = db.prepare(
    'UPDATE driver_state SET state = ?, reason = ?, resume_at = ?, updated_at = ? WHERE id = 1',
  );

  const insertProject = db.prepare(
    "INSERT OR IGNORE INTO driver_projects (project_id, state, current_session_id, updated_at) VALUES (?, 'IDLE', NULL, ?)",
  );
  const selectProject = db.prepare('SELECT * FROM driver_projects WHERE project_id = ?');
  const selectProjects = db.prepare('SELECT * FROM driver_projects ORDER BY project_id');
  const updateProject = db.prepare(
    'UPDATE driver_projects SET state = ?, current_session_id = ?, updated_at = ? WHERE project_id = ?',
  );

  const insertSession = db.prepare(
    'INSERT INTO driver_sessions (session_id, project_id, machine_id, started_at) VALUES (?, ?, ?, ?)',
  );
  const selectSession = db.prepare('SELECT * FROM driver_sessions WHERE session_id = ?');
  const selectSessionByClaude = db.prepare(
    'SELECT * FROM driver_sessions WHERE claude_session_id = ?',
  );
  const updateClaudeId = db.prepare(
    'UPDATE driver_sessions SET claude_session_id = ? WHERE session_id = ?',
  );
  const updateEnd = db.prepare(
    'UPDATE driver_sessions SET ended_at = ?, outcome = ? WHERE session_id = ?',
  );

  const selectLastEnds = db.prepare(
    'SELECT project_id, MAX(ended_at) AS ended_at FROM driver_sessions WHERE ended_at IS NOT NULL GROUP BY project_id',
  );

  const insertHeld = db.prepare(
    'INSERT INTO held_items (id, project_id, session_id, reason, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  );
  const selectHeld = db.prepare('SELECT * FROM held_items WHERE id = ?');
  const resolveHeld = db.prepare(
    'UPDATE held_items SET resolved_at = ?, resolution = ? WHERE id = ?',
  );
  const countOpenHolds = db.prepare(
    'SELECT COUNT(*) AS n FROM held_items WHERE project_id = ? AND resolved_at IS NULL',
  );

  function readProject(projectId: string): ProjectStateSnapshot | null {
    const row = selectProject.get(projectId) as ProjectRow | undefined;
    return row ? rowToProject(row) : null;
  }

  function readSession(sessionId: string): DriverSession | null {
    const row = selectSession.get(sessionId) as SessionRow | undefined;
    return row ? rowToSession(row) : null;
  }

  function readHeld(id: string): HeldItem | null {
    const row = selectHeld.get(id) as HeldRow | undefined;
    return row ? rowToHeld(row) : null;
  }

  /** Run `fn` in a transaction; refusals roll back and come back as errors. Broadcast after commit. */
  function run<T>(fn: (pending: HubToDashboardMessage[]) => T): StoreResult<T> {
    const pending: HubToDashboardMessage[] = [];
    let value: T;
    try {
      value = db.transaction(() => fn(pending))();
    } catch (err) {
      if (err instanceof Refusal) return { ok: false, error: err.error };
      throw err;
    }
    for (const msg of pending) broadcast(msg);
    return { ok: true, value };
  }

  function requireProject(projectId: string): ProjectStateSnapshot {
    const current = readProject(projectId);
    if (!current) refuse('unknown_project', `Unknown project '${projectId}'`);
    return current;
  }

  function requireSessionOf(sessionId: string, projectId: string): DriverSession {
    const session = readSession(sessionId);
    if (!session) refuse('unknown_session', `Unknown session '${sessionId}'`);
    if (session.projectId !== projectId) {
      refuse(
        'session_project_mismatch',
        `Session '${sessionId}' belongs to project '${session.projectId}', not '${projectId}'`,
      );
    }
    return session;
  }

  /** Apply a project event inside a transaction: write, audit, queue the broadcast. */
  function transitionProjectTx(
    projectId: string,
    event: ProjectEvent,
    actor: string,
    pending: HubToDashboardMessage[],
  ): ProjectStateSnapshot {
    const current = requireProject(projectId);
    if (event.type === 'activate') {
      const session = requireSessionOf(event.sessionId, projectId);
      if (session.endedAt !== null) {
        refuse('session_ended', `Session '${event.sessionId}' has ended`);
      }
    }
    const next = unwrap(transitionProject(current.project, event));
    if (event.type === 'activate' || event.type === 'release') {
      const open = (countOpenHolds.get(projectId) as { n: number }).n;
      if (open > 0) {
        refuse('open_hold', `Project '${projectId}' has ${open} unresolved Held item(s)`);
      }
    }
    const t = now();
    updateProject.run(
      next.state,
      next.state === 'ACTIVE' || next.state === 'HELD' ? next.sessionId : null,
      t,
      projectId,
    );
    audit.append({
      action: 'driver.project',
      entityType: 'driver_project',
      entityId: projectId,
      actor,
      details: { from: current.project, to: next, event },
    });
    const snapshot = projectStateSnapshotSchema.parse({ projectId, project: next, updatedAt: t });
    pending.push({ type: 'driver:project', project: snapshot });
    return snapshot;
  }

  return {
    getDriverState(): DriverStateSnapshot {
      return rowToDriverState(selectDriver.get() as DriverStateRow);
    },

    applyDriverEvent(event, actor = 'driver'): StoreResult<DriverStateSnapshot> {
      return run((pending) => {
        const current = rowToDriverState(selectDriver.get() as DriverStateRow);
        const next = unwrap(transitionDriver(current.driver, event));
        const t = now();
        const cols = driverStateToRow(next);
        updateDriver.run(cols.state, cols.reason, cols.resumeAt, t);
        audit.append({
          action: 'driver.state',
          entityType: 'driver',
          entityId: 'driver',
          actor,
          details: { from: current.driver, to: next, event },
        });
        const snapshot = driverStateSnapshotSchema.parse({ driver: next, updatedAt: t });
        pending.push({ type: 'driver:state', state: snapshot });
        return snapshot;
      });
    },

    syncProjects(projectIds): void {
      db.transaction(() => {
        const t = now();
        for (const id of projectIds) insertProject.run(id, t);
      })();
    },

    getProjectState: readProject,

    listProjectStates(): ProjectStateSnapshot[] {
      return (selectProjects.all() as ProjectRow[]).map(rowToProject);
    },

    applyProjectEvent(projectId, event, actor = 'driver'): StoreResult<ProjectStateSnapshot> {
      return run((pending) => transitionProjectTx(projectId, event, actor, pending));
    },

    recordSession(input): StoreResult<DriverSession> {
      return run(() => {
        requireProject(input.projectId);
        if (readSession(input.sessionId)) {
          refuse('duplicate_session', `Session '${input.sessionId}' is already recorded`);
        }
        insertSession.run(input.sessionId, input.projectId, input.machineId, now());
        return readSession(input.sessionId) as DriverSession;
      });
    },

    setClaudeSessionId(sessionId, claudeSessionId): StoreResult<DriverSession> {
      return run(() => {
        if (!readSession(sessionId)) refuse('not_found', `Unknown session '${sessionId}'`);
        const holder = selectSessionByClaude.get(claudeSessionId) as SessionRow | undefined;
        if (holder && holder.session_id !== sessionId) {
          refuse(
            'duplicate_session',
            `Claude session '${claudeSessionId}' already belongs to session '${holder.session_id}'`,
          );
        }
        updateClaudeId.run(claudeSessionId, sessionId);
        return readSession(sessionId) as DriverSession;
      });
    },

    endSession(sessionId, outcome): StoreResult<DriverSession> {
      return run(() => {
        const session = readSession(sessionId);
        if (!session) refuse('not_found', `Unknown session '${sessionId}'`);
        if (session.endedAt !== null) refuse('session_ended', `Session '${sessionId}' has ended`);
        updateEnd.run(now(), outcome, sessionId);
        return readSession(sessionId) as DriverSession;
      });
    },

    getSession: readSession,

    listLastSessionEnds(): Map<string, number> {
      const rows = selectLastEnds.all() as { project_id: string; ended_at: number }[];
      return new Map(rows.map((r) => [r.project_id, r.ended_at]));
    },

    findSessionByClaudeId(claudeSessionId): DriverSession | null {
      const row = selectSessionByClaude.get(claudeSessionId) as SessionRow | undefined;
      return row ? rowToSession(row) : null;
    },

    createHeldItem(input, actor = 'driver') {
      return run((pending) => {
        requireProject(input.projectId);
        if (input.sessionId !== null) requireSessionOf(input.sessionId, input.projectId);
        const id = newId();
        insertHeld.run(
          id,
          input.projectId,
          input.sessionId,
          input.reason,
          JSON.stringify(input.detail),
          now(),
        );
        const item = readHeld(id) as HeldItem;
        audit.append({
          action: 'driver.held.created',
          entityType: 'held_item',
          entityId: id,
          actor,
          details: {
            projectId: input.projectId,
            sessionId: input.sessionId,
            reason: input.reason,
          },
        });
        pending.push({ type: 'driver:held', item });
        const project = transitionProjectTx(input.projectId, { type: 'hold' }, actor, pending);
        return { item, project };
      });
    },

    resolveHeldItem(id, resolution, then, actor = 'driver') {
      return run((pending) => {
        const existing = readHeld(id);
        if (!existing) refuse('not_found', `Unknown Held item '${id}'`);
        if (existing.resolvedAt !== null) {
          refuse('already_resolved', `Held item '${id}' is already resolved`);
        }
        resolveHeld.run(now(), resolution, id);
        const item = readHeld(id) as HeldItem;
        audit.append({
          action: 'driver.held.resolved',
          entityType: 'held_item',
          entityId: id,
          actor,
          details: { projectId: item.projectId, resolution },
        });
        pending.push({ type: 'driver:held', item });
        const project = then
          ? transitionProjectTx(item.projectId, then, actor, pending)
          : requireProject(item.projectId);
        return { item, project };
      });
    },

    getHeldItem: readHeld,

    listHeldItems(filter): HeldItem[] {
      const where: string[] = [];
      const params: string[] = [];
      if (filter?.open === true) where.push('resolved_at IS NULL');
      if (filter?.open === false) where.push('resolved_at IS NOT NULL');
      if (filter?.projectId !== undefined) {
        where.push('project_id = ?');
        params.push(filter.projectId);
      }
      const sql = `SELECT * FROM held_items${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at, rowid`;
      return (db.prepare(sql).all(...params) as HeldRow[]).map(rowToHeld);
    },
  };
}
