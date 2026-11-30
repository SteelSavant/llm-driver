import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DAL } from '../dal.js';

const idParams = z.object({ id: z.string().min(1) });
const digestQuery = z.object({
  since: z.coerce.number().int().nonnegative().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const WEEK_SECONDS = 7 * 24 * 3600;

const EVENT_LABELS: Record<string, string> = {
  pre_tool_use: 'Tool',
  post_tool_use: 'Tool',
  stop: 'Stop',
  user_prompt_submit: 'Prompt',
  notification: 'Notice',
};

function toolNameOf(payload: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(payload);
    if (parsed && typeof parsed === 'object') {
      const name = (parsed as Record<string, unknown>).tool_name;
      if (typeof name === 'string' && name) return name;
    }
  } catch {
    // non-JSON payload: no tool name
  }
  return undefined;
}

export async function reviewRoutes(app: FastifyInstance, dal: DAL): Promise<void> {
  app.post('/api/sessions/:id/reviewed', async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid session id' });
    const reviewedAt = Math.floor(Date.now() / 1000);
    if (!dal.markSessionReviewed(params.data.id, reviewedAt)) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    return { id: params.data.id, reviewed_at: reviewedAt };
  });

  app.get('/api/review', async (req, reply) => {
    const query = digestQuery.safeParse(req.query);
    if (!query.success) return reply.code(400).send({ error: 'Invalid since or limit' });
    const since = query.data.since ?? Math.floor(Date.now() / 1000) - WEEK_SECONDS;
    return { since, sessions: dal.listFinishedUnreviewed(since, query.data.limit) };
  });

  app.get('/api/sessions/:id/events', async (req, reply) => {
    const params = idParams.safeParse(req.params);
    if (!params.success) return reply.code(400).send({ error: 'Invalid session id' });
    const session = dal.getSession(params.data.id);
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    const events = dal.listSessionEvents(session.id);
    const base = session.started_at ?? events[0]?.received_at ?? 0;
    return events.map((e) => {
      const tool = toolNameOf(e.payload);
      return {
        id: e.id,
        event_type: e.event_type,
        created_at: e.received_at,
        offset_ms: Math.max(0, (e.received_at - base) * 1000),
        label: EVENT_LABELS[e.event_type] ?? e.event_type,
        ...(tool ? { tool_name: tool } : {}),
      };
    });
  });
}
