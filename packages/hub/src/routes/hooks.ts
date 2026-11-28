import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DAL } from '../dal.js';
import { verifyToken } from '../auth.js';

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

const MACHINE_ID_RE = /^[A-Za-z0-9._-]{1,64}$/;

export async function hookRoutes(app: FastifyInstance, dal: DAL): Promise<void> {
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

  app.post('/hooks/stop', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'stop', payload);
    app.log.info({ sessionId }, 'Stop hook received');

    return { status: 'ok' };
  });

  app.post('/hooks/pre-tool-use', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'pre_tool_use', payload);

    // For now, always allow — approval system comes in EPIC-016
    return { status: 'ok' };
  });

  app.post('/hooks/post-tool-use', async (req, reply) => {
    if (!checkHookToken(req, reply)) return;
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'post_tool_use', payload);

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
    const payload = hookBodySchema.parse(req.body);
    const { session_id: sessionId } = payload;

    recordEvent(req, sessionId, 'notification', payload);
    app.log.info({ sessionId, payload }, 'Notification hook received');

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
