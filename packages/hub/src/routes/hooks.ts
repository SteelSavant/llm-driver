import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DAL } from '../dal.js';
import { verifyToken } from '../auth.js';
import {
  notificationHookSchema,
  sessionEndHookSchema,
  stopFailureHookSchema,
  stopHookSchema,
  userPromptSubmitHookSchema,
} from '@chq/shared';
import type { AttentionEngine, AttentionEvent } from '../attention/engine.js';

const hookBodySchema = z.object({
  session_id: z.string().uuid(),
}).passthrough();

function hookTokenValid(headers: Record<string, string | string[] | undefined>): boolean {
  const expected = process.env.CHQ_HOOK_TOKEN;
  if (!expected) return process.env.CHQ_INSECURE_DEV === '1';
  const provided = headers['x-hook-token'];
  if (typeof provided !== 'string') return false;
  return verifyToken(provided, expected);
}

function checkHookToken(req: { headers: Record<string, string | string[] | undefined> }, reply: { code: (n: number) => { send: (o: unknown) => unknown } }): boolean {
  if (hookTokenValid(req.headers)) return true;
  reply.code(401).send({ error: 'Unauthorized' });
  return false;
}

const OUTCOME_MAX_CHARS = 2000;
const MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export async function hookRoutes(
  app: FastifyInstance,
  dal: DAL,
  attention?: AttentionEngine,
): Promise<void> {
  // Claude Code HTTP hooks POST JSON payloads to these endpoints

  /** Store a hook event, registering the session first so session_events' FK holds. */
  const recordEvent = (
    req: { headers: Record<string, string | string[] | undefined> },
    sessionId: string,
    eventType: string,
    payload: z.infer<typeof hookBodySchema>,
  ): void => {
    const header = req.headers['x-chq-machine'];
    const machineId = typeof header === 'string' && MACHINE_ID_RE.test(header) ? header : 'unknown';
    const cwd = typeof payload.cwd === 'string' ? payload.cwd : '';
    dal.ensureHookSession(sessionId, machineId, cwd);
    dal.insertSessionEvent(sessionId, eventType, JSON.stringify(payload));
  };

  /** Validate the body with `schema`; replies 400 and returns undefined when it does not match. */
  const parseBody = <S extends z.ZodTypeAny>(
    schema: S,
    req: { body: unknown },
    reply: { code: (n: number) => { send: (o: unknown) => unknown } },
  ): z.infer<S> | undefined => {
    const parsed = schema.safeParse(req.body);
    if (parsed.success) return parsed.data as z.infer<S>;
    reply.code(400).send({ error: 'Invalid hook payload' });
    return undefined;
  };

  /** Record the event, then drive the attention state machine when an engine is wired. */
  const handle = (
    req: { headers: Record<string, string | string[] | undefined> },
    payload: z.infer<typeof hookBodySchema>,
    eventType: string,
    event: AttentionEvent | null,
  ): void => {
    recordEvent(req, payload.session_id, eventType, payload);
    if (event && attention) attention.apply({ sessionId: payload.session_id, event });
  };

  /** Keep the Stop/StopFailure last message (trimmed, capped) as the session outcome. */
  const saveOutcome = (claudeSessionId: string, message: string | undefined): void => {
    const summary = (message ?? '').trim().slice(0, OUTCOME_MAX_CHARS);
    if (!summary) return;
    dal.updateSessionOutcomeByClaudeId(claudeSessionId, summary);
  };

  app.post('/hooks/stop', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(stopHookSchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'stop', { kind: 'stop', lastAssistantMessage: payload.last_assistant_message });
    saveOutcome(payload.session_id, payload.last_assistant_message);
    app.log.info({ sessionId: payload.session_id }, 'Stop hook received');

    return { status: 'ok' };
  });

  app.post('/hooks/stop-failure', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(stopFailureHookSchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'stop_failure', {
      kind: 'stop_failure',
      error: payload.error,
      lastAssistantMessage: payload.last_assistant_message,
    });
    saveOutcome(payload.session_id, payload.last_assistant_message);
    app.log.info({ sessionId: payload.session_id }, 'StopFailure hook received');

    return { status: 'ok' };
  });

  app.post('/hooks/user-prompt-submit', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(userPromptSubmitHookSchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'user_prompt_submit', { kind: 'user_prompt' });

    return { status: 'ok' };
  });

  app.post('/hooks/session-end', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(sessionEndHookSchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'session_end', { kind: 'session_end' });
    app.log.info({ sessionId: payload.session_id, reason: payload.reason }, 'SessionEnd hook received');

    return { status: 'ok' };
  });

  app.post('/hooks/pre-tool-use', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(hookBodySchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'pre_tool_use', { kind: 'pre_tool' });

    // For now, always allow — approval system comes in EPIC-016
    return { status: 'ok' };
  });

  app.post('/hooks/post-tool-use', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(hookBodySchema, req, reply);
    if (!payload) return;

    handle(req, payload, 'post_tool_use', { kind: 'post_tool' });

    return { status: 'ok' };
  });

  app.post('/hooks/subagent-stop', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'subagent_stop', payload);

    return { status: 'ok' };
  });

  app.post('/hooks/session-start', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'session_start', payload);
    app.log.info({ sessionId }, 'SessionStart hook received');

    return { status: 'ok' };
  });

  app.post('/hooks/notification', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = parseBody(hookBodySchema, req, reply);
    if (!payload) return;

    // A payload without notification_type is recorded but drives no transition.
    const typed = notificationHookSchema.safeParse(payload);
    handle(
      req,
      payload,
      'notification',
      typed.success
        ? { kind: 'notification', notificationType: typed.data.notification_type, message: typed.data.message }
        : null,
    );
    app.log.info(
      { sessionId: payload.session_id, notificationType: typed.success ? typed.data.notification_type : undefined },
      'Notification hook received',
    );

    return { status: 'ok' };
  });

  app.post('/hooks/subagent-start', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'subagent_start', payload);

    return { status: 'ok' };
  });

  app.post('/hooks/pre-compact', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'pre_compact', payload);
    app.log.info({ sessionId }, 'PreCompact hook received — session context nearing limit');

    return { status: 'ok' };
  });
}
