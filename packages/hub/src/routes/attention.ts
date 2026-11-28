import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { attentionItemSchema, type AttentionItem } from '@chq/shared';
import type { AttentionEngine } from '../attention/engine.js';

const listQuerySchema = z.object({
  state: z.enum(['open', 'resolved']).default('open'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

interface AttentionJoinRow {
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
  s_prompt: string | null;
  s_cwd: string | null;
  s_kind: string | null;
  s_display_name: string | null;
  s_status: string | null;
}

/** Session context attached to each inbox card. */
export interface AttentionSessionContext {
  name: string | null;
  prompt: string | null;
  cwd: string | null;
  machineId: string;
  kind: string | null;
  isBackground: boolean;
  status: string | null;
}

export type AttentionListEntry = AttentionItem & { session: AttentionSessionContext };

/**
 * Attention inbox REST routes (cookie auth applied globally to /api/*).
 * GET /api/attention?state=open|resolved&limit=1..200 -> { items: AttentionListEntry[] }
 * POST /api/attention/:id/resolve -> { item: AttentionItem } (404 unknown, 409 already resolved)
 */
export async function attentionRoutes(
  app: FastifyInstance,
  db: Database.Database,
  engine: AttentionEngine,
): Promise<void> {
  const openStmt = db.prepare(
    `SELECT a.*, s.prompt AS s_prompt, s.cwd AS s_cwd, s.kind AS s_kind,
            s.display_name AS s_display_name, s.status AS s_status
     FROM attention_items a LEFT JOIN sessions s ON s.id = a.session_id
     WHERE a.resolved_at IS NULL ORDER BY a.created_at DESC, a.id LIMIT ?`,
  );
  const resolvedStmt = db.prepare(
    `SELECT a.*, s.prompt AS s_prompt, s.cwd AS s_cwd, s.kind AS s_kind,
            s.display_name AS s_display_name, s.status AS s_status
     FROM attention_items a LEFT JOIN sessions s ON s.id = a.session_id
     WHERE a.resolved_at IS NOT NULL ORDER BY a.resolved_at DESC, a.id LIMIT ?`,
  );
  const existsStmt = db.prepare('SELECT resolved_at FROM attention_items WHERE id = ?');

  app.get('/api/attention', async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid query', details: parsed.error.flatten() });
    }
    const { state, limit } = parsed.data;
    const rows = (state === 'open' ? openStmt : resolvedStmt).all(limit) as AttentionJoinRow[];
    const items: AttentionListEntry[] = rows.map((row) => {
      const item = attentionItemSchema.parse({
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
      return {
        ...item,
        session: {
          name: row.s_display_name,
          prompt: row.s_prompt,
          cwd: row.s_cwd,
          machineId: row.machine_id,
          kind: row.s_kind,
          isBackground: row.s_kind === 'agent_view',
          status: row.s_status,
        },
      };
    });
    return { items };
  });

  app.post('/api/attention/:id/resolve', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const existing = existsStmt.get(id) as { resolved_at: number | null } | undefined;
    if (!existing) return reply.code(404).send({ error: 'Attention item not found' });
    const item = engine.resolve(id, 'dismissed');
    if (!item) return reply.code(409).send({ error: 'Attention item already resolved' });
    return { item };
  });
}
