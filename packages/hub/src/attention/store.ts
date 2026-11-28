import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  attentionItemSchema,
  type AttentionItem,
  type AttentionReason,
  type AttentionResolution,
  type AttentionState,
} from '@chq/shared';

interface AttentionRow {
  id: string;
  session_id: string;
  machine_id: string;
  state: string;
  reason: string;
  summary: string;
  last_assistant_message: string | null;
  notification_type: string | null;
  waiting_for: string | null;
  error: string | null;
  auto_continue_count: number;
  created_at: number;
  resolved_at: number | null;
  resolution: string | null;
}

export interface AttentionUpsertInput {
  sessionId: string;
  machineId: string;
  state: AttentionState;
  reason: AttentionReason;
  summary: string;
  lastAssistantMessage?: string;
  notificationType?: string;
  waitingFor?: string | null;
  error?: string;
  /** Epoch seconds; defaults to now. */
  now?: number;
}

export interface AttentionUpsertResult {
  item: AttentionItem;
  /** true when a new open item was inserted, false when an existing one was updated. */
  created: boolean;
}

function rowToItem(row: AttentionRow): AttentionItem {
  return attentionItemSchema.parse({
    id: row.id,
    sessionId: row.session_id,
    machineId: row.machine_id,
    state: row.state,
    reason: row.reason,
    summary: row.summary,
    lastAssistantMessage: row.last_assistant_message ?? undefined,
    notificationType: row.notification_type ?? undefined,
    waitingFor: row.waiting_for,
    error: row.error ?? undefined,
    autoContinueCount: row.auto_continue_count,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at ?? undefined,
    resolution: row.resolution ?? undefined,
  });
}

export class AttentionStore {
  private readonly selectOpenByKey;
  private readonly insertStmt;
  private readonly updateStmt;
  private readonly selectById;
  private readonly selectOpen;
  private readonly selectOpenBySession;
  private readonly resolveStmt;
  private readonly bumpAutoContinue;
  private readonly setSessionState;
  private readonly touchSession;

  constructor(private readonly db: Database.Database) {
    this.selectOpenByKey = db.prepare(
      'SELECT * FROM attention_items WHERE session_id = ? AND reason = ? AND resolved_at IS NULL',
    );
    this.insertStmt = db.prepare(
      `INSERT INTO attention_items
        (id, session_id, machine_id, state, reason, summary, last_assistant_message,
         notification_type, waiting_for, error, auto_continue_count, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
    );
    this.updateStmt = db.prepare(
      `UPDATE attention_items SET
         machine_id = ?, state = ?, summary = ?, last_assistant_message = ?,
         notification_type = ?, waiting_for = ?, error = ?
       WHERE id = ? AND resolved_at IS NULL`,
    );
    this.selectById = db.prepare('SELECT * FROM attention_items WHERE id = ?');
    this.selectOpen = db.prepare(
      'SELECT * FROM attention_items WHERE resolved_at IS NULL ORDER BY created_at DESC, id',
    );
    this.selectOpenBySession = db.prepare(
      'SELECT * FROM attention_items WHERE session_id = ? AND resolved_at IS NULL ORDER BY created_at DESC, id',
    );
    this.resolveStmt = db.prepare(
      'UPDATE attention_items SET resolved_at = ?, resolution = ? WHERE id = ? AND resolved_at IS NULL',
    );
    this.bumpAutoContinue = db.prepare(
      'UPDATE attention_items SET auto_continue_count = auto_continue_count + 1 WHERE id = ?',
    );
    this.setSessionState = db.prepare('UPDATE sessions SET attention_state = ? WHERE id = ?');
    this.touchSession = db.prepare('UPDATE sessions SET last_activity_at = ? WHERE id = ?');
  }

  /** Insert a new open item or update the existing open item for (sessionId, reason). */
  upsert(input: AttentionUpsertInput): AttentionUpsertResult {
    const now = input.now ?? Math.floor(Date.now() / 1000);
    const tx = this.db.transaction((): AttentionUpsertResult => {
      const existing = this.selectOpenByKey.get(input.sessionId, input.reason) as
        | AttentionRow
        | undefined;
      let id: string;
      let created: boolean;
      if (existing) {
        id = existing.id;
        created = false;
        this.updateStmt.run(
          input.machineId,
          input.state,
          input.summary,
          input.lastAssistantMessage ?? null,
          input.notificationType ?? null,
          input.waitingFor ?? null,
          input.error ?? null,
          id,
        );
      } else {
        id = randomUUID();
        created = true;
        this.insertStmt.run(
          id,
          input.sessionId,
          input.machineId,
          input.state,
          input.reason,
          input.summary,
          input.lastAssistantMessage ?? null,
          input.notificationType ?? null,
          input.waitingFor ?? null,
          input.error ?? null,
          now,
        );
      }
      const row = this.selectById.get(id) as AttentionRow;
      return { item: rowToItem(row), created };
    });
    return tx();
  }

  get(id: string): AttentionItem | undefined {
    const row = this.selectById.get(id) as AttentionRow | undefined;
    return row ? rowToItem(row) : undefined;
  }

  /** All open items, newest first. */
  listOpen(): AttentionItem[] {
    return (this.selectOpen.all() as AttentionRow[]).map(rowToItem);
  }

  listOpenBySession(sessionId: string): AttentionItem[] {
    return (this.selectOpenBySession.all(sessionId) as AttentionRow[]).map(rowToItem);
  }

  /** Resolve one open item. Returns the resolved item, or undefined if missing or already resolved. */
  resolve(id: string, resolution: AttentionResolution, now?: number): AttentionItem | undefined {
    const at = now ?? Math.floor(Date.now() / 1000);
    const info = this.resolveStmt.run(at, resolution, id);
    if (info.changes === 0) return undefined;
    return this.get(id);
  }

  /** Resolve every open item of a session. Returns the items that were resolved. */
  resolveAllForSession(
    sessionId: string,
    resolution: AttentionResolution,
    now?: number,
  ): AttentionItem[] {
    const tx = this.db.transaction((): AttentionItem[] => {
      const resolved: AttentionItem[] = [];
      for (const item of this.listOpenBySession(sessionId)) {
        const r = this.resolve(item.id, resolution, now);
        if (r) resolved.push(r);
      }
      return resolved;
    });
    return tx();
  }

  /** Increment auto_continue_count and return the updated item. */
  incrementAutoContinue(id: string): AttentionItem | undefined {
    this.bumpAutoContinue.run(id);
    return this.get(id);
  }

  /** Set sessions.attention_state (null clears it). */
  setSessionAttentionState(sessionId: string, state: AttentionState | null): void {
    this.setSessionState.run(state, sessionId);
  }

  /** Set sessions.last_activity_at (epoch seconds). */
  touchSessionActivity(sessionId: string, at?: number): void {
    this.touchSession.run(at ?? Math.floor(Date.now() / 1000), sessionId);
  }
}

export function createAttentionStore(db: Database.Database): AttentionStore {
  return new AttentionStore(db);
}
