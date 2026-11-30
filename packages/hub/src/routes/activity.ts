import { basename } from 'node:path';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';

export type LaneState = 'running' | 'waiting' | 'done' | 'failed';

export interface LaneSegment {
  /** Epoch seconds. */
  from: number;
  /** Epoch seconds. */
  to: number;
  state: LaneState;
}

/**
 * GET /api/activity/lanes response. All times are epoch seconds.
 * Each lane's `segments` are contiguous, ordered, and clipped to [from, to]:
 * 'running' and 'waiting' (open attention item) spans. When the session ended
 * inside the window, a final zero-length marker segment (from === to === ended_at)
 * has state 'done' (completed) or 'failed' (failed/cancelled). Sessions still
 * live have no marker. Lanes are ordered by start time ascending (max 50, most recent).
 */
export interface ActivityLanesResponse {
  from: number;
  to: number;
  lanes: Array<{
    sessionId: string;
    machineId: string;
    label: string;
    kind: string | null;
    segments: LaneSegment[];
  }>;
}

const MAX_LANES = 50;

const query = z.object({
  minutes: z.coerce.number().int().default(60),
  machineId: z.string().min(1).optional(),
});

interface SessionRow {
  id: string;
  machine_id: string;
  status: string;
  started_at: number;
  ended_at: number | null;
  display_name: string | null;
  prompt: string | null;
  cwd: string | null;
  kind: string | null;
}

interface AttentionSpan {
  session_id: string;
  created_at: number;
  resolved_at: number | null;
}

function labelOf(s: SessionRow): string {
  if (s.display_name) return s.display_name;
  if (s.prompt) return s.prompt.slice(0, 60);
  return s.cwd ? basename(s.cwd) : s.id;
}

export async function activityRoutes(app: FastifyInstance, db: Database.Database): Promise<void> {
  const selectSessions = db.prepare(
    `SELECT id, machine_id, status, started_at, ended_at, display_name, prompt, cwd, kind
     FROM sessions
     WHERE started_at IS NOT NULL AND started_at <= @to
       AND COALESCE(ended_at, @now) >= @from
       AND (@machineId IS NULL OR machine_id = @machineId)
     ORDER BY started_at DESC, id
     LIMIT ${MAX_LANES}`,
  );
  const selectWaiting = db.prepare(
    `SELECT session_id, created_at, resolved_at FROM attention_items
     WHERE session_id = ? AND created_at <= ? AND COALESCE(resolved_at, ?) >= ?
     ORDER BY created_at`,
  );

  app.get('/api/activity/lanes', async (req, reply) => {
    const parsed = query.safeParse(req.query);
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid minutes or machineId' });
    const minutes = Math.min(240, Math.max(5, parsed.data.minutes));
    const now = Math.floor(Date.now() / 1000);
    const from = now - minutes * 60;
    const to = now;

    const sessions = selectSessions.all({
      from,
      to,
      now,
      machineId: parsed.data.machineId ?? null,
    }) as SessionRow[];

    const lanes = sessions.reverse().map((s) => {
      const live = s.ended_at === null && ['running', 'queued', 'blocked'].includes(s.status);
      const end = s.ended_at ?? (live ? now : s.started_at);
      const lo = Math.max(s.started_at, from);
      const hi = Math.min(end, to);

      // Clip attention spans to the lane, merge overlaps.
      const waits: Array<[number, number]> = [];
      for (const w of selectWaiting.all(s.id, hi, now, lo) as AttentionSpan[]) {
        const a = Math.max(w.created_at, lo);
        const b = Math.min(w.resolved_at ?? now, hi);
        if (b <= a) continue;
        const last = waits[waits.length - 1];
        if (last && a <= last[1]) last[1] = Math.max(last[1], b);
        else waits.push([a, b]);
      }

      const segments: LaneSegment[] = [];
      let cursor = lo;
      for (const [a, b] of waits) {
        if (a > cursor) segments.push({ from: cursor, to: a, state: 'running' });
        segments.push({ from: a, to: b, state: 'waiting' });
        cursor = b;
      }
      if (hi > cursor) segments.push({ from: cursor, to: hi, state: 'running' });

      if (!live && end >= from && end <= to) {
        const state: LaneState = s.status === 'completed' ? 'done' : 'failed';
        segments.push({ from: end, to: end, state });
      }

      return {
        sessionId: s.id,
        machineId: s.machine_id,
        label: labelOf(s),
        kind: s.kind,
        segments,
      };
    });

    const body: ActivityLanesResponse = { from, to, lanes };
    return body;
  });
}
