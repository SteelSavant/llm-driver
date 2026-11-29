import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { attentionItemSchema, type AttentionItem, type AttentionUpsertedMessage } from '@chq/shared';
import type { AttentionEngine } from '../attention/engine.js';
import type { AuditLogger } from '../audit-log.js';
import type { AgentHandler } from '../ws/agent-handler.js';
import { isTerminalSession, replyLocks } from './sessions.js';

const REPLY_TIMEOUT_MS = 60_000;

const replyBodySchema = z.object({ text: z.string().min(1).max(65536) });

/** Dependencies for POST /api/attention/:id/reply; the route is not registered without them. */
export interface AttentionReplyDeps {
  agentHandler: AgentHandler;
  audit: AuditLogger;
  /** Sends a message to every open dashboard (the engine exposes no re-broadcast of an existing item). */
  broadcast: (msg: AttentionUpsertedMessage) => void;
}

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
  s_source: string | null;
  s_attachable: number | null;
  s_display_name: string | null;
  s_status: string | null;
  s_last_activity_at: number | null;
  p_id: string | null;
  p_tool_name: string | null;
  p_tool_input: string | null;
  p_risk_level: string | null;
  p_held_reason: string | null;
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
  source: string | null;
  lastActivityAt: number | null;
}

/** Newest pending approval of an awaiting_approval item's session. */
export interface AttentionApproval {
  id: string;
  toolName: string | null;
  toolInput: string | null;
  riskLevel: string;
  heldReason: string | null;
}

export type AttentionListEntry = AttentionItem & {
  session: AttentionSessionContext;
  approval: AttentionApproval | null;
};

/**
 * Attention inbox REST routes (cookie auth applied globally to /api/*).
 * GET /api/attention?state=open|resolved&limit=1..200 -> { items: AttentionListEntry[] }
 * POST /api/attention/:id/resolve -> { item: AttentionItem } (404 unknown, 409 already resolved)
 * POST /api/attention/:id/reply {text} -> 202 {sent:true} once forwarded to the agent
 *   (404 unknown, 409 resolved/machine offline/reply pending, 422 not a background session).
 *   The item resolves ('replied') when agent:bg:replied ok arrives; otherwise it stays open with `error`.
 */

/**
 * A reply is typed into the session through `claude attach`, so it needs a
 * session the agent reports as attachable (background, not one running in the
 * user's own terminal). `sessions.kind` holds the agent-view kind
 * ("background" | "interactive"), never "agent_view" (that is `source`).
 */
function isReplyableSession(source: string | null, attachable: number | null): boolean {
  return source === 'agent_view' && attachable === 1;
}

export async function attentionRoutes(
  app: FastifyInstance,
  db: Database.Database,
  engine: AttentionEngine,
  replyDeps?: AttentionReplyDeps,
): Promise<void> {
  const openStmt = db.prepare(
    `SELECT a.*, s.prompt AS s_prompt, s.cwd AS s_cwd, s.kind AS s_kind, s.source AS s_source, s.attachable AS s_attachable,
            s.display_name AS s_display_name, s.status AS s_status, s.last_activity_at AS s_last_activity_at,
            p.id AS p_id, p.tool_name AS p_tool_name, p.tool_input AS p_tool_input,
            p.risk_level AS p_risk_level, p.held_reason AS p_held_reason
     FROM attention_items a LEFT JOIN sessions s ON s.id = a.session_id
     LEFT JOIN approval_requests p ON a.state = 'awaiting_approval' AND p.id = (
       SELECT r.id FROM approval_requests r WHERE r.session_id = a.session_id AND r.status = 'pending'
       ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)
     WHERE a.resolved_at IS NULL ORDER BY a.created_at DESC, a.id LIMIT ?`,
  );
  const resolvedStmt = db.prepare(
    `SELECT a.*, s.prompt AS s_prompt, s.cwd AS s_cwd, s.kind AS s_kind, s.source AS s_source, s.attachable AS s_attachable,
            s.display_name AS s_display_name, s.status AS s_status, s.last_activity_at AS s_last_activity_at,
            p.id AS p_id, p.tool_name AS p_tool_name, p.tool_input AS p_tool_input,
            p.risk_level AS p_risk_level, p.held_reason AS p_held_reason
     FROM attention_items a LEFT JOIN sessions s ON s.id = a.session_id
     LEFT JOIN approval_requests p ON a.state = 'awaiting_approval' AND p.id = (
       SELECT r.id FROM approval_requests r WHERE r.session_id = a.session_id AND r.status = 'pending'
       ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)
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
          isBackground: isReplyableSession(row.s_source, row.s_attachable),
          status: row.s_status,
          source: row.s_source,
          lastActivityAt: row.s_last_activity_at,
        },
        approval:
          row.p_id !== null && row.p_risk_level !== null
            ? {
                id: row.p_id,
                toolName: row.p_tool_name,
                toolInput: row.p_tool_input,
                riskLevel: row.p_risk_level,
                heldReason: row.p_held_reason,
              }
            : null,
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

  if (!replyDeps) return;
  const { agentHandler, audit, broadcast } = replyDeps;
  const replyItemStmt = db.prepare(
    `SELECT a.session_id, a.machine_id, a.resolved_at, s.source AS s_source, s.attachable AS s_attachable, s.kind AS s_kind
     FROM attention_items a LEFT JOIN sessions s ON s.id = a.session_id WHERE a.id = ?`,
  );
  const setErrorStmt = db.prepare(
    'UPDATE attention_items SET error = ? WHERE id = ? AND resolved_at IS NULL',
  );
  const itemRowStmt = db.prepare('SELECT * FROM attention_items WHERE id = ?');
  /** Records a failed reply on the open item and tells open dashboards. */
  const failReply = (itemId: string, error: string): void => {
    if (setErrorStmt.run(error, itemId).changes === 0) return;
    const row = itemRowStmt.get(itemId) as AttentionJoinRow | undefined;
    if (!row) return;
    broadcast({
      type: 'attention:upserted',
      item: attentionItemSchema.parse({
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
      }),
    });
  };
  /** Pending reply per sessionId (the protocol carries no requestId). */
  const locks = replyLocks(agentHandler);
  const pending = new Map<string, { itemId: string; machineId: string; timer: ReturnType<typeof setTimeout> }>();

  const onBg = (msg: { type: string; sessionId?: string; ok?: boolean; forkedSessionId?: string; error?: string }): void => {
    if (msg.type !== 'agent:bg:replied' || !msg.sessionId) return;
    const entry = pending.get(msg.sessionId);
    if (!entry) return;
    clearTimeout(entry.timer);
    pending.delete(msg.sessionId);
    locks.delete(msg.sessionId);
    if (msg.ok) {
      engine.resolve(entry.itemId, 'replied');
      if (msg.forkedSessionId) {
        app.log.info({ sessionId: msg.sessionId, forkedSessionId: msg.forkedSessionId }, 'Reply forked session');
      }
    } else {
      failReply(entry.itemId, msg.error ?? 'Agent failed to deliver reply');
    }
    audit.append({
      action: 'attention.reply_result',
      entityType: 'attention',
      entityId: entry.itemId,
      actor: 'dashboard',
      details: {
        sessionId: msg.sessionId,
        ok: msg.ok === true,
        ...(msg.forkedSessionId ? { forkedSessionId: msg.forkedSessionId } : {}),
        ...(msg.error ? { error: msg.error } : {}),
      },
    });
  };
  agentHandler.bgEvents.on('bg', onBg);
  app.addHook('onClose', async () => {
    agentHandler.bgEvents.off('bg', onBg);
    for (const e of pending.values()) clearTimeout(e.timer);
    for (const sid of pending.keys()) locks.delete(sid);
    pending.clear();
  });

  app.post('/api/attention/:id/reply', async (request, reply) => {
    const { id } = z.object({ id: z.string().min(1).max(100) }).parse(request.params);
    const body = replyBodySchema.safeParse(request.body);
    if (!body.success) {
      return reply.code(400).send({ error: 'Invalid body', details: body.error.flatten() });
    }
    const row = replyItemStmt.get(id) as
      | { session_id: string; machine_id: string; resolved_at: number | null; s_source: string | null; s_attachable: number | null; s_kind: string | null }
      | undefined;
    if (!row) return reply.code(404).send({ error: 'Attention item not found' });
    if (row.resolved_at !== null) return reply.code(409).send({ error: 'Attention item already resolved' });
    if (isTerminalSession({ kind: row.s_kind })) {
      return reply.code(409).send({ error: 'Terminals take input in the terminal view, not as an inbox reply' });
    }
    if (!isReplyableSession(row.s_source, row.s_attachable)) {
      return reply.code(422).send({ error: 'Reply is only supported for background sessions' });
    }
    if (pending.has(row.session_id) || locks.has(row.session_id)) {
      return reply.code(409).send({ error: 'A reply is already pending for this session' });
    }
    const sent = agentHandler.sendToAgent(row.machine_id, {
      type: 'hub:bg:reply',
      sessionId: row.session_id,
      text: body.data.text,
    });
    if (!sent) return reply.code(409).send({ error: 'Machine not connected' });

    const timer = setTimeout(() => {
      if (pending.get(row.session_id)?.itemId !== id) return;
      pending.delete(row.session_id);
      locks.delete(row.session_id);
      failReply(id, 'Agent did not confirm the reply in time');
      app.log.warn({ sessionId: row.session_id, itemId: id }, 'Reply timed out');
    }, REPLY_TIMEOUT_MS);
    timer.unref();
    pending.set(row.session_id, { itemId: id, machineId: row.machine_id, timer });
    locks.add(row.session_id);

    audit.append({
      action: 'attention.reply',
      entityType: 'attention',
      entityId: id,
      actor: 'dashboard',
      details: { sessionId: row.session_id, machineId: row.machine_id, length: body.data.text.length },
    });
    return reply.code(202).send({ sent: true });
  });
}
