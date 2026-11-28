import type { FastifyBaseLogger } from 'fastify';
import type Database from 'better-sqlite3';
import type { AttentionEngine } from './engine.js';

export const STALL_AFTER_SECONDS = 600;
export const SWEEP_INTERVAL_MS = 60_000;

export interface AttentionSweeperDeps {
  db: Database.Database;
  engine: AttentionEngine;
  /** Sweep period; defaults to 60s. */
  intervalMs?: number;
  /** Inactivity threshold in seconds; defaults to 600 (10 min). */
  stallAfterSeconds?: number;
  /** pino-compatible logger for sweep errors. */
  logger?: Pick<FastifyBaseLogger, 'error'>;
}

interface WorkingRow {
  id: string;
  machine_status: string | null;
  last_activity_at: number | null;
}

/**
 * Mark working sessions stalled: no activity within the threshold, or machine offline.
 * @param deps - db and engine (interval options unused here)
 * @param now - epoch seconds
 * @returns ids of sessions newly marked stalled
 */
export function sweepAttention(
  deps: Pick<AttentionSweeperDeps, 'db' | 'engine' | 'stallAfterSeconds'>,
  now: number = Math.floor(Date.now() / 1000),
): string[] {
  const threshold = deps.stallAfterSeconds ?? STALL_AFTER_SECONDS;
  const rows = deps.db
    .prepare(
      `SELECT s.id AS id, m.status AS machine_status, s.last_activity_at AS last_activity_at
       FROM sessions s LEFT JOIN machines m ON m.id = s.machine_id
       WHERE s.attention_state = 'working' AND s.status = 'running'`,
    )
    .all() as WorkingRow[];
  const stalled: string[] = [];
  for (const row of rows) {
    const offline = row.machine_status === 'offline';
    const inactive = row.last_activity_at !== null && now - row.last_activity_at >= threshold;
    if (!offline && !inactive) continue;
    deps.engine.apply({
      sessionId: row.id,
      event: { kind: 'stalled', cause: offline ? 'machine_offline' : 'inactive' },
      now,
    });
    stalled.push(row.id);
  }
  return stalled;
}

/**
 * Start the periodic stall sweep. Engine broadcasts `attention:upserted` for each new stall item.
 * @param deps - db, engine, optional interval and threshold
 * @returns stop function that clears the interval
 */
export function startAttentionSweeper(deps: AttentionSweeperDeps): () => void {
  const timer = setInterval(() => {
    try {
      sweepAttention(deps);
    } catch (err) {
      deps.logger?.error({ err }, 'attention sweep failed');
    }
  }, deps.intervalMs ?? SWEEP_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}
