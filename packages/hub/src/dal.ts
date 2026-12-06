import type Database from 'better-sqlite3';
import { authStatusSchema } from '@chq/shared';
import type {
  SessionRecord,
  MachineRecord,
  QueueTask,
  AgentViewSessionInfo,
  AuthStatus,
} from '@chq/shared';

export interface SessionFilters {
  machineId?: string;
  status?: string;
  tag?: string;
  limit?: number;
  offset?: number;
}

export interface SessionEventRecord {
  id: number;
  session_id: string;
  event_type: string;
  payload: string;
  received_at: number;
}

export function createDAL(db: Database.Database) {
  // ── Machines ────────────────────────────────────────────────

  const upsertMachineStmt = db.prepare(`
    INSERT INTO machines (id, display_name, last_seen, status, max_sessions, meta)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      display_name = COALESCE(excluded.display_name, machines.display_name),
      last_seen = excluded.last_seen,
      status = excluded.status,
      max_sessions = excluded.max_sessions,
      meta = COALESCE(excluded.meta, machines.meta)
  `);

  const getMachineStmt = db.prepare('SELECT * FROM machines WHERE id = ?');
  const listMachinesStmt = db.prepare('SELECT * FROM machines ORDER BY display_name');
  const updateMachineStatusStmt = db.prepare(
    'UPDATE machines SET status = ?, last_seen = ? WHERE id = ?',
  );
  const updateMachineHeartbeatStmt = db.prepare(
    'UPDATE machines SET last_seen = ?, meta = ? WHERE id = ?',
  );
  const updateMachineAuthStmt = db.prepare(
    'UPDATE machines SET auth_status = ?, auth_unsafe = ?, auth_checked_at = ? WHERE id = ?',
  );
  const setMachineAuthUnsafeStmt = db.prepare('UPDATE machines SET auth_unsafe = ? WHERE id = ?');

  // ── Sessions ────────────────────────────────────────────────

  const insertSessionStmt = db.prepare(`
    INSERT INTO sessions (id, machine_id, prompt, cwd, flags, status, tags, timeout_seconds, max_cost_usd, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const getSessionStmt = db.prepare('SELECT * FROM sessions WHERE id = ?');
  const updateSessionFactsStmt = db.prepare(`
    UPDATE sessions SET
      branch = COALESCE(?, branch),
      head_sha = COALESCE(?, head_sha),
      diff_files = COALESCE(?, diff_files),
      diff_insertions = COALESCE(?, diff_insertions),
      diff_deletions = COALESCE(?, diff_deletions)
    WHERE id = ?
  `);
  const updateSessionOutcomeStmt = db.prepare(
    'UPDATE sessions SET outcome_summary = ? WHERE id = ?',
  );
  const outcomeIdsByClaudeStmt = db.prepare(
    'SELECT id FROM sessions WHERE id = ? OR claude_session_id = ?',
  );
  const jobPrUrlStmt = db.prepare(
    'SELECT j.pr_url AS pr_url FROM sessions s JOIN jobs j ON j.id = s.job_id WHERE s.id = ?',
  );
  const withPrUrl = (row: Record<string, unknown>): SessionRecord => {
    const rec = parseSessionRow(row);
    const job = jobPrUrlStmt.get(rec.id) as { pr_url: string | null } | undefined;
    return job?.pr_url ? { ...rec, pr_url: job.pr_url } : rec;
  };
  const markSessionReviewedStmt = db.prepare('UPDATE sessions SET reviewed_at = ? WHERE id = ?');
  const listFinishedUnreviewedStmt = db.prepare(`
    SELECT * FROM sessions
    WHERE status IN ('completed', 'failed', 'cancelled')
      AND ended_at >= ? AND reviewed_at IS NULL
    ORDER BY ended_at DESC, created_at DESC
    LIMIT ?
  `);

  const updateSessionStmt = db.prepare(`
    UPDATE sessions SET
      status = COALESCE(?, status),
      pid = COALESCE(?, pid),
      exit_code = COALESCE(?, exit_code),
      claude_session_id = COALESCE(?, claude_session_id),
      started_at = COALESCE(?, started_at),
      ended_at = COALESCE(?, ended_at),
      last_activity_at = COALESCE(?, last_activity_at),
      recording_path = COALESCE(?, recording_path),
      recording_size_bytes = COALESCE(?, recording_size_bytes),
      recording_chunk_count = COALESCE(?, recording_chunk_count)
    WHERE id = ?
  `);

  const updateSessionStatusStmt = db.prepare(
    'UPDATE sessions SET status = ?, last_activity_at = ? WHERE id = ?',
  );

  // ── Agent-view sessions ─────────────────────────────────────

  const ensureMachineStmt = db.prepare(
    "INSERT OR IGNORE INTO machines (id, display_name, last_seen, status, max_sessions) VALUES (?, NULL, ?, 'online', 1)",
  );
  const upsertAgentViewStmt = db.prepare(`
    INSERT INTO sessions (id, machine_id, prompt, cwd, status, claude_session_id, source, kind,
      display_name, agent_status, attachable, started_at, last_activity_at, created_at)
    VALUES (@id, @machineId, @prompt, @cwd, 'running', @id, 'agent_view', @kind,
      @displayName, @agentStatus, @attachable, @startedAt, @now, @now)
    ON CONFLICT(id) DO UPDATE SET
      prompt = excluded.prompt,
      cwd = excluded.cwd,
      status = 'running',
      ended_at = NULL,
      kind = excluded.kind,
      display_name = excluded.display_name,
      agent_status = excluded.agent_status,
      attachable = excluded.attachable,
      last_activity_at = CASE
        WHEN sessions.status IS NOT 'running'
          OR sessions.agent_status IS NOT excluded.agent_status
          OR sessions.display_name IS NOT excluded.display_name
          OR sessions.attachable IS NOT excluded.attachable
          OR sessions.cwd IS NOT excluded.cwd
          OR sessions.kind IS NOT excluded.kind
        THEN excluded.last_activity_at
        ELSE sessions.last_activity_at
      END
    WHERE sessions.source = 'agent_view'
  `);
  const insertDrivenSessionStmt = db.prepare(`
    INSERT OR IGNORE INTO sessions (id, machine_id, prompt, cwd, status, claude_session_id, source, tags,
      started_at, last_activity_at, created_at)
    VALUES (@id, @machineId, @prompt, @cwd, 'running', @id, 'agent_view', @tags, @now, @now, @now)
  `);
  const getSessionTagsStmt = db.prepare('SELECT tags FROM sessions WHERE id = ?');
  const setSessionTagsStmt = db.prepare('UPDATE sessions SET tags = ? WHERE id = ?');
  const markSessionDrivenTx = db.transaction(
    (s: { id: string; machineId: string; cwd: string; prompt: string }, now: number): void => {
      ensureMachineStmt.run(s.machineId, now);
      insertDrivenSessionStmt.run({ ...s, tags: JSON.stringify(['driven']), now });
      const row = getSessionTagsStmt.get(s.id) as { tags: string | null } | undefined;
      const tags = row?.tags ? (JSON.parse(row.tags) as string[]) : [];
      if (!tags.includes('driven'))
        setSessionTagsStmt.run(JSON.stringify([...tags, 'driven']), s.id);
    },
  );
  const listRunningAgentViewStmt = db.prepare(
    "SELECT id FROM sessions WHERE source = 'agent_view' AND machine_id = ? AND status = 'running'",
  );
  const endAgentViewStmt = db.prepare(
    "UPDATE sessions SET status = 'completed', ended_at = ?, last_activity_at = ? WHERE id = ? AND source = 'agent_view'",
  );

  function upsertAgentView(machineId: string, s: AgentViewSessionInfo, now: number): boolean {
    const before = getSessionStmt.get(s.sessionId) as Record<string, unknown> | undefined;
    if (before && before.source !== 'agent_view') return false;
    const params = {
      id: s.sessionId,
      machineId,
      prompt: s.name ?? '',
      cwd: s.cwd,
      kind: s.kind,
      displayName: s.name ?? null,
      agentStatus: s.status,
      attachable: s.attachable === undefined ? null : s.attachable ? 1 : 0,
      startedAt: Math.floor(s.startedAt / 1000),
      now,
    };
    upsertAgentViewStmt.run(params);
    if (!before) return true;
    return (
      before.status !== 'running' ||
      before.agent_status !== params.agentStatus ||
      (before.attachable ?? null) !== params.attachable ||
      (before.display_name ?? null) !== params.displayName ||
      before.cwd !== params.cwd ||
      before.kind !== params.kind
    );
  }

  function markMissingEnded(machineId: string, presentIds: string[], now: number): string[] {
    const present = new Set(presentIds);
    const ended: string[] = [];
    for (const row of listRunningAgentViewStmt.all(machineId) as Array<{ id: string }>) {
      if (present.has(row.id)) continue;
      endAgentViewStmt.run(now, now, row.id);
      ended.push(row.id);
    }
    return ended;
  }

  // ── Queue ───────────────────────────────────────────────────

  const insertQueueTaskStmt = db.prepare(`
    INSERT INTO queue (id, machine_id, prompt, cwd, flags, priority, position, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const removeQueueTaskStmt = db.prepare('DELETE FROM queue WHERE id = ?');
  const listQueueTasksStmt = db.prepare(
    'SELECT * FROM queue WHERE machine_id = ? ORDER BY position',
  );
  const getMaxPositionStmt = db.prepare(
    'SELECT COALESCE(MAX(position), -1) as maxPos FROM queue WHERE machine_id = ?',
  );

  // ── Notifications ───────────────────────────────────────────

  const insertNotificationStmt = db.prepare(`
    INSERT INTO notifications (id, session_id, type, channel, payload, sent_at, delivered)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const listNotificationsStmt = db.prepare(
    'SELECT * FROM notifications ORDER BY sent_at DESC LIMIT ?',
  );

  const getNotificationConfigStmt = db.prepare(
    "SELECT * FROM notification_config WHERE id = 'default'",
  );

  const upsertNotificationConfigStmt = db.prepare(`
    INSERT INTO notification_config (id, webhooks, events, enabled)
    VALUES ('default', ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      webhooks = excluded.webhooks,
      events = excluded.events,
      enabled = excluded.enabled
  `);

  // ── Session Events ──────────────────────────────────────────

  const insertHookMachineStmt = db.prepare(
    "INSERT OR IGNORE INTO machines (id, last_seen, status) VALUES (?, unixepoch(), 'offline')",
  );
  const insertHookSessionStmt = db.prepare(`
    INSERT OR IGNORE INTO sessions
    (id, machine_id, prompt, cwd, status, claude_session_id, source, started_at, last_activity_at)
    VALUES (?, ?, '', ?, 'running', ?, 'agent_view', unixepoch(), unixepoch())
  `);
  const ensureHookSessionTx = db.transaction(
    (sessionId: string, machineId: string, cwd: string): void => {
      insertHookMachineStmt.run(machineId);
      insertHookSessionStmt.run(sessionId, machineId, cwd, sessionId);
    },
  );

  const insertSessionEventStmt = db.prepare(`
    INSERT INTO session_events (session_id, event_type, payload)
    VALUES (?, ?, ?)
  `);

  const listSessionEventsStmt = db.prepare(
    'SELECT * FROM session_events WHERE session_id = ? ORDER BY received_at',
  );

  // ── DAL object ──────────────────────────────────────────────

  return {
    // Machines
    upsertMachine(machine: {
      id: string;
      displayName?: string;
      lastSeen: number;
      status: string;
      maxSessions: number;
      meta?: string;
    }): void {
      upsertMachineStmt.run(
        machine.id,
        machine.displayName ?? null,
        machine.lastSeen,
        machine.status,
        machine.maxSessions,
        machine.meta ?? null,
      );
    },

    getMachine(id: string): MachineRecord | undefined {
      const row = getMachineStmt.get(id) as Record<string, unknown> | undefined;
      if (!row) return undefined;
      return parseMachineRow(row);
    },

    listMachines(): MachineRecord[] {
      const rows = listMachinesStmt.all() as Record<string, unknown>[];
      return rows.map(parseMachineRow);
    },

    updateMachineStatus(id: string, status: string, lastSeen: number): void {
      updateMachineStatusStmt.run(status, lastSeen, id);
    },

    updateMachineHeartbeat(id: string, lastSeen: number, meta: string): void {
      updateMachineHeartbeatStmt.run(lastSeen, meta, id);
    },

    /** Stores the agent's latest subscription auth preflight (SUB-003). */
    updateMachineAuth(
      id: string,
      auth: { status: AuthStatus; unsafe: boolean; checkedAt: number },
    ): void {
      updateMachineAuthStmt.run(auth.status, auth.unsafe ? 1 : 0, auth.checkedAt, id);
    },

    setMachineAuthUnsafe(id: string, unsafe: boolean): void {
      setMachineAuthUnsafeStmt.run(unsafe ? 1 : 0, id);
    },

    // Sessions
    insertSession(session: {
      id: string;
      machineId: string;
      prompt: string;
      cwd: string;
      flags?: string[];
      status?: string;
      tags?: string[];
      /** CAP-070: per-session wall-clock timeout in seconds. */
      timeoutSeconds?: number;
      /** CAP-070: per-session budget cap in USD. */
      maxCostUsd?: number;
    }): void {
      insertSessionStmt.run(
        session.id,
        session.machineId,
        session.prompt,
        session.cwd,
        session.flags ? JSON.stringify(session.flags) : null,
        session.status ?? 'queued',
        session.tags && session.tags.length > 0 ? JSON.stringify(session.tags) : null,
        session.timeoutSeconds ?? null,
        session.maxCostUsd ?? null,
        Math.floor(Date.now() / 1000),
      );
    },

    /** Upsert one agent-view session (id = claude sessionId). Returns true if new or changed. */
    upsertAgentViewSession(machineId: string, s: AgentViewSessionInfo): boolean {
      const now = Math.floor(Date.now() / 1000);
      ensureMachineStmt.run(machineId, now);
      return upsertAgentView(machineId, s, now);
    },

    /**
     * Tag a launched driven session (id = claude sessionId). Inserts the agent-view row when no hook or
     * sync has created it yet; otherwise adds the `driven` tag and keeps the others.
     */
    markSessionDriven(s: { id: string; machineId: string; cwd: string; prompt: string }): void {
      markSessionDrivenTx(s, Math.floor(Date.now() / 1000));
    },

    /** Mark running agent_view sessions on a machine not in presentIds as completed. Returns ended ids. */
    markMissingAgentViewSessionsEnded(machineId: string, presentIds: string[]): string[] {
      return db.transaction(() =>
        markMissingEnded(machineId, presentIds, Math.floor(Date.now() / 1000)),
      )();
    },

    /** Apply a full agent-view snapshot atomically. */
    applyAgentViewSnapshot(
      machineId: string,
      sessions: AgentViewSessionInfo[],
    ): { upserted: number; ended: number; changedIds: string[] } {
      return db.transaction(() => {
        const now = Math.floor(Date.now() / 1000);
        ensureMachineStmt.run(machineId, now);
        const changedIds: string[] = [];
        for (const s of sessions) {
          if (upsertAgentView(machineId, s, now)) changedIds.push(s.sessionId);
        }
        const ended = markMissingEnded(
          machineId,
          sessions.map((s) => s.sessionId),
          now,
        );
        changedIds.push(...ended);
        return { upserted: sessions.length, ended: ended.length, changedIds };
      })();
    },

    /** Write session facts; only provided fields overwrite stored values. */
    updateSessionFacts(
      id: string,
      facts: {
        branch?: string;
        headSha?: string;
        diff?: { filesChanged: number; insertions: number; deletions: number };
      },
    ): void {
      updateSessionFactsStmt.run(
        facts.branch ?? null,
        facts.headSha ?? null,
        facts.diff?.filesChanged ?? null,
        facts.diff?.insertions ?? null,
        facts.diff?.deletions ?? null,
        id,
      );
    },

    updateSessionOutcome(id: string, summary: string): void {
      updateSessionOutcomeStmt.run(summary, id);
    },

    /** Write the outcome to the session with this id and to any session whose claude_session_id matches; returns the ids written. */
    updateSessionOutcomeByClaudeId(claudeSessionId: string, summary: string): string[] {
      const ids = (
        outcomeIdsByClaudeStmt.all(claudeSessionId, claudeSessionId) as { id: string }[]
      ).map((r) => r.id);
      for (const id of ids) updateSessionOutcomeStmt.run(summary, id);
      return ids;
    },

    /** Stamp reviewed_at; false when no such session. */
    markSessionReviewed(id: string, ts: number): boolean {
      return markSessionReviewedStmt.run(ts, id).changes > 0;
    },

    /** Finished (completed/failed/cancelled), unreviewed sessions ended at or after sinceTs, newest first. */
    listFinishedUnreviewed(sinceTs: number, limit = 100): SessionRecord[] {
      return (listFinishedUnreviewedStmt.all(sinceTs, limit) as Record<string, unknown>[]).map(
        withPrUrl,
      );
    },

    getSession(id: string): SessionRecord | undefined {
      const row = getSessionStmt.get(id) as Record<string, unknown> | undefined;
      if (!row) return undefined;
      return withPrUrl(row);
    },

    listSessions(filters?: SessionFilters): SessionRecord[] {
      let sql = 'SELECT * FROM sessions WHERE 1=1';
      const params: unknown[] = [];

      if (filters?.machineId) {
        sql += ' AND machine_id = ?';
        params.push(filters.machineId);
      }
      if (filters?.status) {
        sql += ' AND status = ?';
        params.push(filters.status);
      }
      // CAP-010: filter by tag. SQLite json_each would be cleaner but
      // better-sqlite3 does not load the json extension by default; the
      // tag count is small so a substring-style LIKE against the
      // JSON-encoded array is fast enough and unambiguous because we
      // always match `"<tag>"`.
      if (filters?.tag) {
        sql += ' AND tags LIKE ?';
        params.push(`%"${filters.tag.replace(/["\\]/g, '\\$&')}"%`);
      }
      sql += ' ORDER BY created_at DESC';
      if (filters?.limit) {
        sql += ' LIMIT ?';
        params.push(filters.limit);
      }
      if (filters?.offset) {
        sql += ' OFFSET ?';
        params.push(filters.offset);
      }

      const rows = db.prepare(sql).all(...params) as Record<string, unknown>[];
      return rows.map(withPrUrl);
    },

    updateSession(
      id: string,
      updates: {
        status?: string;
        pid?: number;
        exitCode?: number;
        claudeSessionId?: string;
        startedAt?: number;
        endedAt?: number;
        lastActivityAt?: number;
        recordingPath?: string;
        recordingSizeBytes?: number;
        recordingChunkCount?: number;
      },
    ): void {
      updateSessionStmt.run(
        updates.status ?? null,
        updates.pid ?? null,
        updates.exitCode ?? null,
        updates.claudeSessionId ?? null,
        updates.startedAt ?? null,
        updates.endedAt ?? null,
        updates.lastActivityAt ?? null,
        updates.recordingPath ?? null,
        updates.recordingSizeBytes ?? null,
        updates.recordingChunkCount ?? null,
        id,
      );
    },

    updateSessionStatus(id: string, status: string): void {
      updateSessionStatusStmt.run(status, Math.floor(Date.now() / 1000), id);
    },

    // Queue
    insertQueueTask(task: {
      id: string;
      machineId: string;
      prompt: string;
      cwd: string;
      flags?: string[];
      priority?: number;
    }): void {
      db.transaction(() => {
        const maxPos = getMaxPositionStmt.get(task.machineId) as { maxPos: number };
        insertQueueTaskStmt.run(
          task.id,
          task.machineId,
          task.prompt,
          task.cwd,
          task.flags ? JSON.stringify(task.flags) : null,
          task.priority ?? 100,
          maxPos.maxPos + 1,
          Math.floor(Date.now() / 1000),
        );
      })();
    },

    removeQueueTask(id: string): void {
      removeQueueTaskStmt.run(id);
    },

    listQueueTasks(machineId: string): QueueTask[] {
      const rows = listQueueTasksStmt.all(machineId) as Record<string, unknown>[];
      return rows.map(parseQueueRow);
    },

    reorderQueue(machineId: string, order: string[]): void {
      const reorder = db.transaction(() => {
        const stmt = db.prepare('UPDATE queue SET position = ? WHERE id = ? AND machine_id = ?');
        for (let i = 0; i < order.length; i++) {
          stmt.run(i, order[i], machineId);
        }
      });
      reorder();
    },

    // Notifications
    insertNotification(notification: {
      id: string;
      sessionId?: string;
      type: string;
      channel: string;
      payload: string;
    }): void {
      insertNotificationStmt.run(
        notification.id,
        notification.sessionId ?? null,
        notification.type,
        notification.channel,
        notification.payload,
        Math.floor(Date.now() / 1000),
        0,
      );
    },

    listNotifications(limit: number = 50): Record<string, unknown>[] {
      return listNotificationsStmt.all(limit) as Record<string, unknown>[];
    },

    getNotificationConfig(): Record<string, unknown> | undefined {
      return getNotificationConfigStmt.get() as Record<string, unknown> | undefined;
    },

    updateNotificationConfig(webhooks: string, events: string, enabled: boolean): void {
      upsertNotificationConfigStmt.run(webhooks, events, enabled ? 1 : 0);
    },

    // Session Events
    /**
     * Register a session first seen through a hook (started outside the hub, e.g. `ssh host claude --bg`,
     * before the agent's next agent-view sync). No-op when the session already exists.
     */
    ensureHookSession(sessionId: string, machineId: string, cwd: string): void {
      ensureHookSessionTx(sessionId, machineId, cwd);
    },

    insertSessionEvent(sessionId: string, eventType: string, payload: string): void {
      insertSessionEventStmt.run(sessionId, eventType, payload);
    },

    listSessionEvents(sessionId: string): SessionEventRecord[] {
      return listSessionEventsStmt.all(sessionId) as SessionEventRecord[];
    },
  };
}

export type DAL = ReturnType<typeof createDAL>;

// ── Row parsers ─────────────────────────────────────────────────

function parseMachineRow(row: Record<string, unknown>): MachineRecord {
  return {
    id: row.id as string,
    display_name: (row.display_name as string) ?? undefined,
    last_seen: row.last_seen as number,
    status: row.status as 'online' | 'offline',
    max_sessions: row.max_sessions as number,
    meta: row.meta
      ? (JSON.parse(row.meta as string) as { version: string; os: string; arch: string })
      : undefined,
    // An unrecognised stored status reads as 'unknown' (fail safe).
    auth_status:
      row.auth_status == null
        ? undefined
        : (authStatusSchema.safeParse(row.auth_status).data ?? 'unknown'),
    auth_unsafe: row.auth_unsafe == null ? undefined : row.auth_unsafe === 1,
    auth_checked_at: (row.auth_checked_at as number | null) ?? undefined,
  };
}

function parseSessionRow(row: Record<string, unknown>): SessionRecord {
  return {
    id: row.id as string,
    machine_id: row.machine_id as string,
    prompt: row.prompt as string,
    cwd: row.cwd as string,
    flags: row.flags ? (JSON.parse(row.flags as string) as string[]) : undefined,
    status: row.status as 'queued' | 'running' | 'completed' | 'failed',
    pid: (row.pid as number) ?? undefined,
    exit_code: (row.exit_code as number) ?? undefined,
    claude_session_id: (row.claude_session_id as string) ?? undefined,
    parent_session_id: (row.parent_session_id as string) ?? undefined,
    started_at: (row.started_at as number) ?? undefined,
    ended_at: (row.ended_at as number) ?? undefined,
    last_activity_at: (row.last_activity_at as number) ?? undefined,
    recording_path: (row.recording_path as string) ?? undefined,
    recording_size_bytes: (row.recording_size_bytes as number) ?? undefined,
    recording_chunk_count: (row.recording_chunk_count as number) ?? undefined,
    tags: row.tags ? (JSON.parse(row.tags as string) as string[]) : undefined,
    source: (row.source as 'hub' | 'agent_view' | null) ?? undefined,
    kind: (row.kind as string) ?? undefined,
    display_name: (row.display_name as string) ?? undefined,
    agent_status: (row.agent_status as string) ?? undefined,
    attachable: row.attachable == null ? undefined : row.attachable === 1,
    ...(typeof row.attention_state === 'string' ? { attention_state: row.attention_state } : {}),
    ...(typeof row.branch === 'string' ? { branch: row.branch } : {}),
    ...(typeof row.head_sha === 'string' ? { head_sha: row.head_sha } : {}),
    ...(typeof row.diff_files === 'number' ? { diff_files: row.diff_files } : {}),
    ...(typeof row.diff_insertions === 'number' ? { diff_insertions: row.diff_insertions } : {}),
    ...(typeof row.diff_deletions === 'number' ? { diff_deletions: row.diff_deletions } : {}),
    ...(typeof row.outcome_summary === 'string' ? { outcome_summary: row.outcome_summary } : {}),
    ...(typeof row.reviewed_at === 'number' ? { reviewed_at: row.reviewed_at } : {}),
    created_at: row.created_at as number,
  };
}

function parseQueueRow(row: Record<string, unknown>): QueueTask {
  return {
    id: row.id as string,
    machine_id: row.machine_id as string,
    prompt: row.prompt as string,
    cwd: row.cwd as string,
    flags: row.flags ? (JSON.parse(row.flags as string) as string[]) : undefined,
    priority: row.priority as number,
    position: row.position as number,
    created_at: row.created_at as number,
  };
}
