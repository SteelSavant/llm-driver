import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { DAL } from '../dal.js';
import type { AgentHandler } from '../ws/agent-handler.js';
import { SESSION_DETACH_AUDIT } from '../ws/attach-viewers.js';
import type { AuditLogger } from '../audit-log.js';
import { checkHardStop } from '../costs/hard-stop.js';
import { streamRecording, getRecordingMeta } from '../recordings.js';

/** Claude CLI flags a client may pass; value = takes a separate value token. */
const ALLOWED_SESSION_FLAGS: ReadonlyMap<string, boolean> = new Map([
  ['--dangerously-skip-permissions', false],
  ['--verbose', false],
  ['--model', true],
  ['--permission-mode', true],
  ['--max-turns', true],
  ['--allowedTools', true],
  ['--disallowedTools', true],
]);

function findDisallowedFlag(flags: string[]): string | undefined {
  let expectValue = false;
  for (const token of flags) {
    if (expectValue) {
      expectValue = false;
      if (!token.startsWith('-')) continue;
    }
    if (!token.startsWith('-')) return token;
    const [name, ...rest] = token.split('=');
    const takesValue = ALLOWED_SESSION_FLAGS.get(name as string);
    if (takesValue === undefined) return token;
    if (takesValue && rest.length === 0) expectValue = true;
  }
  return undefined;
}

const createSessionBody = z.object({
  machineId: z.string(),
  prompt: z.string().min(1),
  cwd: z
    .string()
    .min(1)
    .refine((p) => p.startsWith('/'), { message: 'cwd must be absolute' })
    .refine((p) => !p.split('/').includes('..'), { message: "cwd must not contain '..'" }),
  flags: z
    .array(z.string())
    .optional()
    .superRefine((flags, ctx) => {
      const bad = flags ? findDisallowedFlag(flags) : undefined;
      if (bad !== undefined) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: `flag not allowed: ${bad}` });
      }
    }),
  // CAP-010: optional tags on create
  tags: z.array(z.string().min(1)).optional(),
  // CAP-070 / story 015-002: per-session budget + timeout controls.
  // When set, the enforcement sweeper (014-004) terminates the
  // session if either limit is breached.
  timeoutSeconds: z.number().int().positive().optional(),
  maxCostUsd: z.number().nonnegative().optional(),
});

const sessionInputBody = z.object({
  input: z.string(),
});

/** tmux shell panes are agent-view sessions with kind 'terminal'; claudeHQ cannot stop, continue or reply to them. */
export function isTerminalSession(session: { kind?: string | null }): boolean {
  return session.kind === 'terminal';
}

const replyLockSets = new WeakMap<object, Set<string>>();

/** Session ids with an in-flight hub:bg:reply, shared by the continue and attention-reply flows. */
export function replyLocks(agentHandler: object): Set<string> {
  let set = replyLockSets.get(agentHandler);
  if (!set) {
    set = new Set();
    replyLockSets.set(agentHandler, set);
  }
  return set;
}

const continueBody = z.object({ text: z.string().min(1).max(65536) }).strict();
const transcriptQuery = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) });

const TRANSCRIPT_TIMEOUT_MS = 10_000;
const CONTINUE_TIMEOUT_MS = 60_000;
// Agent worst case: 15 s exit wait + 5 s appear + 2 s stable + tmux calls (10 s timeout each).
const REHOST_TIMEOUT_MS = 45_000;
const rehostBody = z.object({ interrupt: z.boolean().optional() }).strict();

export async function sessionRoutes(
  app: FastifyInstance,
  dal: DAL,
  agentHandler: AgentHandler,
  audit: AuditLogger,
  db: Database.Database,
): Promise<void> {
  const sessionStatusSchema = z.enum(['queued', 'running', 'completed', 'failed']).optional();

  // List sessions
  app.get<{
    Querystring: {
      machine?: string;
      status?: string;
      tag?: string;
      limit?: string;
      offset?: string;
    };
  }>('/api/sessions', async (req, reply) => {
    const statusResult = sessionStatusSchema.safeParse(req.query.status);
    if (!statusResult.success) {
      return reply.code(400).send({ error: 'Invalid status value' });
    }
    return dal.listSessions({
      machineId: req.query.machine,
      status: statusResult.data,
      tag: req.query.tag,
      limit: req.query.limit ? parseInt(req.query.limit, 10) : undefined,
      offset: req.query.offset ? parseInt(req.query.offset, 10) : undefined,
    });
  });

  // Get session detail
  app.get<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Session not found' });
    return session;
  });

  // Start new session
  app.post('/api/sessions', async (req, reply) => {
    const parsedBody = createSessionBody.safeParse(req.body);
    if (!parsedBody.success) {
      return reply
        .code(400)
        .send({ error: parsedBody.error.issues.map((i) => i.message).join('; ') });
    }
    const body = parsedBody.data;

    // CAP-071 / story 015-004: hard-stop guard. Blocks new sessions
    // when the monthly budget has been reached AND budget_config
    // has the hard_stop flag set. Standard HTTP 402.
    const hardStop = checkHardStop(db);
    if (hardStop.blocked) {
      return reply.code(402).send({
        error: 'Monthly budget reached',
        detail: hardStop.reason,
        spentUsd: hardStop.spentUsd,
        limitUsd: hardStop.limitUsd,
      });
    }

    // Check machine exists and has agent connected
    const machine = dal.getMachine(body.machineId);
    if (!machine) return reply.code(404).send({ error: 'Machine not found' });
    if (machine.status !== 'online') {
      return reply.code(400).send({ error: 'Machine is offline' });
    }

    // Atomic capacity check + insert (prevents race condition exceeding maxSessions)
    const sessionId = randomUUID();
    const activeSessions = dal
      .listSessions({ machineId: body.machineId, status: 'running' })
      .filter((s) => !isTerminalSession(s));
    if (activeSessions.length >= machine.max_sessions) {
      return reply.code(400).send({ error: 'Machine at capacity' });
    }

    dal.insertSession({
      id: sessionId,
      machineId: body.machineId,
      prompt: body.prompt,
      cwd: body.cwd,
      flags: body.flags,
      status: 'queued',
      tags: body.tags,
      timeoutSeconds: body.timeoutSeconds,
      maxCostUsd: body.maxCostUsd,
    });
    // Note: SQLite with better-sqlite3 is single-threaded synchronous,
    // so the check+insert above is already atomic within a single Node.js process.
    // If multiple Hub processes ever run against the same DB, use a transaction.

    // CAP-015: audit the successful create
    audit.append({
      action: 'session.create',
      entityType: 'session',
      entityId: sessionId,
      actor: 'user',
      details: {
        machineId: body.machineId,
        cwd: body.cwd,
        tags: body.tags,
      },
    });

    // Send start command to agent
    const sent = agentHandler.sendToAgent(body.machineId, {
      type: 'hub:session:start',
      sessionId,
      prompt: body.prompt,
      cwd: body.cwd,
      flags: body.flags ?? [],
    });

    if (!sent) {
      dal.updateSessionStatus(sessionId, 'failed');
      return reply.code(500).send({ error: 'Failed to reach agent' });
    }

    return reply.code(201).send(dal.getSession(sessionId));
  });

  // Resume session
  const resumeBody = z.object({
    prompt: z.string().min(1),
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/resume', async (req, reply) => {
    const parent = dal.getSession(req.params.id);
    if (!parent) return reply.code(404).send({ error: 'Session not found' });

    if (parent.status !== 'completed' && parent.status !== 'failed') {
      return reply.code(400).send({ error: 'Can only resume completed/failed sessions' });
    }

    if (!parent.claude_session_id) {
      return reply.code(400).send({ error: 'No Claude session ID available for resume' });
    }

    const body = resumeBody.parse(req.body);
    const newSessionId = randomUUID();

    dal.insertSession({
      id: newSessionId,
      machineId: parent.machine_id,
      prompt: body.prompt,
      cwd: parent.cwd,
      flags: parent.flags,
      status: 'queued',
    });
    // TODO: persist parent_session_id once dal.insertSession / the sessions schema supports it

    audit.append({
      action: 'session.resume',
      entityType: 'session',
      entityId: newSessionId,
      actor: 'user',
      details: { parentSessionId: parent.id, claudeSessionId: parent.claude_session_id },
    });

    const sent = agentHandler.sendToAgent(parent.machine_id, {
      type: 'hub:session:resume',
      sessionId: newSessionId,
      prompt: body.prompt,
      claudeSessionId: parent.claude_session_id,
      cwd: parent.cwd,
    });

    if (!sent) {
      dal.updateSessionStatus(newSessionId, 'failed');
      return reply.code(500).send({ error: 'Failed to reach agent' });
    }

    return reply.code(201).send(dal.getSession(newSessionId));
  });

  // Kill session
  app.delete<{ Params: { id: string } }>('/api/sessions/:id', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Session not found' });

    if (session.status !== 'running') {
      return reply.code(400).send({ error: 'Session is not running' });
    }

    agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:session:kill',
      sessionId: session.id,
    });

    // CAP-015: audit the kill command (issued even though the actual
    // status transition happens asynchronously when the agent reports
    // the process exit).
    audit.append({
      action: 'session.kill',
      entityType: 'session',
      entityId: session.id,
      actor: 'user',
    });

    return { status: 'kill_sent', sessionId: session.id };
  });

  // Send PTY input
  app.post<{ Params: { id: string } }>('/api/sessions/:id/input', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Session not found' });

    if (session.source !== 'agent_view' && session.status !== 'running') {
      return reply.code(400).send({ error: 'Session is not running' });
    }

    const body = sessionInputBody.parse(req.body);

    agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:session:input',
      sessionId: session.id,
      input: body.input,
    });

    return { status: 'input_sent' };
  });

  // ── Agent-view (claude --bg) sessions ───────────────────────

  const bgStartBody = z.object({
    prompt: z.string().min(1).max(65536),
    cwd: z
      .string()
      .refine((p) => p.startsWith('/'), { message: 'cwd must be absolute' })
      .refine((p) => !p.split('/').includes('..'), { message: "cwd must not contain '..'" }),
  });

  const bgAttachBody = z.object({
    cols: z.number().int().min(20).max(500).optional(),
    rows: z.number().int().min(5).max(200).optional(),
    mode: z.enum(['control', 'readonly']).optional(),
  });

  const BG_ATTACH_TIMEOUT_MS = 5_000;
  /** Last attach mode per session; cleared when the agent reports the session detached. */
  const attachModes = new Map<string, 'control' | 'readonly'>();
  const detachListener = (msg: Record<string, unknown>): void => {
    if (msg.type === 'agent:bg:detached' && typeof msg.sessionId === 'string') {
      attachModes.delete(msg.sessionId);
    }
  };
  let detachListening = false;
  const ensureDetachListener = (): void => {
    if (detachListening) return;
    detachListening = true;
    agentHandler.bgEvents.on('bg', detachListener);
  };
  app.addHook('onClose', async () => {
    if (detachListening) agentHandler.bgEvents.off('bg', detachListener);
  });

  const BG_START_TIMEOUT_MS = 30_000;

  app.post<{ Params: { id: string } }>('/api/machines/:id/bg-sessions', async (req, reply) => {
    const parsed = bgStartBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    }
    const machineId = req.params.id;
    if (!dal.getMachine(machineId)) return reply.code(404).send({ error: 'Machine not found' });
    if (!agentHandler.getConnectedAgentIds().includes(machineId)) {
      return reply.code(409).send({ error: 'Agent is not connected' });
    }

    const requestId = randomUUID();
    type Outcome =
      | { kind: 'started'; sessionId?: string; name?: string }
      | { kind: 'error'; message: string; op: string }
      | { kind: 'timeout' };

    let listener: ((msg: Record<string, unknown>) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const outcome = new Promise<Outcome>((resolve) => {
      listener = (msg) => {
        if (msg.requestId !== requestId) return;
        if (msg.type === 'agent:bg:started') {
          resolve({
            kind: 'started',
            sessionId: typeof msg.sessionId === 'string' ? msg.sessionId : undefined,
            name: typeof msg.name === 'string' ? msg.name : undefined,
          });
        } else if (msg.type === 'agent:bg:error') {
          resolve({
            kind: 'error',
            message: typeof msg.message === 'string' ? msg.message : 'Agent error',
            op: typeof msg.op === 'string' ? msg.op : 'start',
          });
        }
      };
      agentHandler.bgEvents.on('bg', listener);
      timer = setTimeout(() => resolve({ kind: 'timeout' }), BG_START_TIMEOUT_MS);
    });

    const sent = agentHandler.sendToAgent(machineId, {
      type: 'hub:bg:start',
      requestId,
      prompt: parsed.data.prompt,
      cwd: parsed.data.cwd,
    });
    const result: Outcome = sent
      ? await outcome
      : { kind: 'error', message: 'Failed to reach agent', op: 'start' };
    if (timer) clearTimeout(timer);
    if (listener) agentHandler.bgEvents.off('bg', listener);

    audit.append({
      action: 'session.bg_start',
      entityType: 'machine',
      entityId: machineId,
      actor: 'dashboard',
      details: { requestId, cwd: parsed.data.cwd, outcome: result.kind },
    });

    if (result.kind === 'started') {
      return reply.code(201).send({ requestId, sessionId: result.sessionId, name: result.name });
    }
    if (result.kind === 'error') {
      return reply.code(502).send({ error: result.message, op: result.op });
    }
    return reply.code(202).send({ requestId, pending: true });
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/attach', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    const parsed = bgAttachBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: 'Invalid cols/rows' });
    if (!agentHandler.getConnectedAgentIds().includes(session.machine_id)) {
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    if (session.attachable === false) {
      return reply.code(409).send({
        error:
          'This session runs in a terminal and cannot be attached. Type /bg in that terminal to hand it to the background, or continue it as a copy.',
      });
    }
    ensureDetachListener();
    const mode = parsed.data.mode ?? 'control';
    type Out =
      | { kind: 'attached'; sharedSize: boolean; mode?: 'control' | 'readonly' }
      | { kind: 'error'; message: string }
      | { kind: 'timeout' };
    let listener: ((msg: Record<string, unknown>) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finish: (o: Out) => void = () => undefined;
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (listener) agentHandler.bgEvents.off('bg', listener);
      cleanups.delete(cleanup);
    };
    const outcome = new Promise<Out>((resolve) => {
      finish = resolve;
      listener = (msg) => {
        if (msg.sessionId !== session.id) return;
        if (msg.type === 'agent:bg:attached') {
          resolve({
            kind: 'attached',
            sharedSize: msg.sharedSize === true,
            mode: msg.mode === 'control' || msg.mode === 'readonly' ? msg.mode : undefined,
          });
        } else if (msg.type === 'agent:bg:error' && msg.op === 'attach') {
          resolve({ kind: 'error', message: typeof msg.message === 'string' ? msg.message : 'Agent error' });
        }
      };
      agentHandler.bgEvents.on('bg', listener);
      timer = setTimeout(() => resolve({ kind: 'timeout' }), BG_ATTACH_TIMEOUT_MS);
    });
    cleanups.add(cleanup);
    cleanups.add(() => finish({ kind: 'error', message: 'Hub shutting down' }));
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:bg:attach',
      sessionId: session.id,
      cols: parsed.data.cols,
      rows: parsed.data.rows,
      mode: parsed.data.mode,
    });
    if (!sent) {
      cleanup();
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    const result = await outcome;
    cleanup();
    // Audited once, after the wait resolves, so the outcome is known (keystrokes are never audited).
    audit.append({
      action: 'session.attach',
      entityType: 'session',
      entityId: session.id,
      actor: 'dashboard',
      details: {
        mode,
        outcome: result.kind === 'attached' ? 'attached' : result.kind === 'error' ? 'error' : 'attaching',
      },
    });
    if (result.kind === 'attached') {
      const actualMode = result.mode ?? mode;
      attachModes.set(session.id, actualMode);
      return reply.code(200).send({ status: 'attached', sharedSize: result.sharedSize, mode: actualMode });
    }
    if (result.kind === 'error') return reply.code(502).send({ error: result.message });
    attachModes.set(session.id, mode);
    return reply.code(202).send({ status: 'attaching' });
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/fit', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    if (!agentHandler.getConnectedAgentIds().includes(session.machine_id)) {
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    if (attachModes.get(session.id) === 'readonly') {
      return reply.code(409).send({ error: 'Session is attached read-only; fit-to-screen needs a control attach' });
    }
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:session:fit',
      sessionId: session.id,
    });
    if (!sent) return reply.code(409).send({ error: 'Agent is not connected' });
    return reply.code(202).send({ status: 'fitting' });
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/detach', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:bg:detach',
      sessionId: session.id,
    });
    if (!sent) return reply.code(409).send({ error: 'Agent is not connected' });
    audit.append({
      action: SESSION_DETACH_AUDIT,
      entityType: 'session',
      entityId: session.id,
      actor: 'dashboard',
      details: { reason: 'requested' },
    });
    return reply.code(202).send({ status: 'detaching' });
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/stop', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    if (isTerminalSession(session)) {
      return reply.code(409).send({ error: 'Terminals are closed in tmux, not from claudeHQ' });
    }
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:bg:stop',
      sessionId: session.id,
    });
    if (!sent) return reply.code(409).send({ error: 'Agent is not connected' });
    audit.append({
      action: 'session.bg_stop',
      entityType: 'session',
      entityId: session.id,
      actor: 'dashboard',
    });
    return reply.code(202).send({ status: 'stopping' });
  });

  // Teardown for in-flight transcript/continue waits (cleared on every path and on close).
  const cleanups = new Set<() => void>();
  app.addHook('onClose', async () => {
    for (const fn of [...cleanups]) fn();
  });
  const locks = replyLocks(agentHandler);

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>(
    '/api/sessions/:id/transcript',
    async (req, reply) => {
      const session = dal.getSession(req.params.id);
      if (!session || session.source !== 'agent_view') {
        return reply.code(404).send({ error: 'Agent-view session not found' });
      }
      const q = transcriptQuery.safeParse(req.query);
      if (!q.success) return reply.code(400).send({ error: 'Invalid limit' });
      if (!agentHandler.getConnectedAgentIds().includes(session.machine_id)) {
        return reply.code(409).send({ error: 'Agent is not connected' });
      }
      const requestId = randomUUID();
      type Out =
        | { kind: 'ok'; messages: unknown[]; truncated: boolean }
        | { kind: 'error'; message: string }
        | { kind: 'timeout' };
      let listener: ((msg: Record<string, unknown>) => void) | undefined;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let finish: (o: Out) => void = () => undefined;
      const cleanup = (): void => {
        if (timer) clearTimeout(timer);
        if (listener) agentHandler.bgEvents.off('bg', listener);
        cleanups.delete(cleanup);
      };
      const outcome = new Promise<Out>((resolve) => {
        finish = resolve;
        listener = (msg) => {
          if (msg.type !== 'agent:session:transcript' || msg.requestId !== requestId) return;
          if (msg.ok === true) {
            resolve({
              kind: 'ok',
              messages: Array.isArray(msg.messages) ? msg.messages : [],
              truncated: msg.truncated === true,
            });
          } else {
            resolve({ kind: 'error', message: typeof msg.error === 'string' ? msg.error : 'Agent error' });
          }
        };
        agentHandler.bgEvents.on('bg', listener);
        timer = setTimeout(() => resolve({ kind: 'timeout' }), TRANSCRIPT_TIMEOUT_MS);
      });
      cleanups.add(cleanup);
      cleanups.add(() => finish({ kind: 'error', message: 'Hub shutting down' }));
      const sent = agentHandler.sendToAgent(session.machine_id, {
        type: 'hub:session:transcript',
        requestId,
        sessionId: session.id,
        limit: q.data.limit,
      });
      const result: Out = sent ? await outcome : { kind: 'error', message: 'Failed to reach agent' };
      cleanup();
      if (result.kind === 'ok') return reply.code(200).send({ messages: result.messages, truncated: result.truncated });
      if (result.kind === 'error') return reply.code(502).send({ error: result.message });
      return reply.code(504).send({ error: 'Agent did not answer in time' });
    },
  );

  app.post<{ Params: { id: string } }>('/api/sessions/:id/continue', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    if (isTerminalSession(session)) {
      return reply.code(409).send({ error: 'Terminals take input in the terminal view, not as a continued reply' });
    }
    const parsed = continueBody.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    }
    if (!agentHandler.getConnectedAgentIds().includes(session.machine_id)) {
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    if (locks.has(session.id)) {
      return reply.code(409).send({ error: 'A reply is already pending for this session' });
    }
    type Out = { kind: 'replied'; ok: boolean; forkedSessionId?: string; error?: string } | { kind: 'timeout' };
    let listener: ((msg: Record<string, unknown>) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finish: (o: Out) => void = () => undefined;
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (listener) agentHandler.bgEvents.off('bg', listener);
      locks.delete(session.id);
      cleanups.delete(cleanup);
    };
    const outcome = new Promise<Out>((resolve) => {
      finish = resolve;
      listener = (msg) => {
        if (msg.type !== 'agent:bg:replied' || msg.sessionId !== session.id) return;
        resolve({
          kind: 'replied',
          ok: msg.ok === true,
          forkedSessionId: typeof msg.forkedSessionId === 'string' ? msg.forkedSessionId : undefined,
          error: typeof msg.error === 'string' ? msg.error : undefined,
        });
      };
      agentHandler.bgEvents.on('bg', listener);
      timer = setTimeout(() => resolve({ kind: 'timeout' }), CONTINUE_TIMEOUT_MS);
    });
    locks.add(session.id);
    cleanups.add(cleanup);
    cleanups.add(() => finish({ kind: 'replied', ok: false, error: 'Hub shutting down' }));
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:bg:reply',
      sessionId: session.id,
      text: parsed.data.text,
    });
    const result: Out = sent
      ? await outcome
      : { kind: 'replied', ok: false, error: 'Failed to reach agent' };
    cleanup();

    audit.append({
      action: 'session.continue',
      entityType: 'session',
      entityId: session.id,
      actor: 'dashboard',
      details: {
        sessionId: session.id,
        machineId: session.machine_id,
        length: parsed.data.text.length,
        result: result.kind === 'timeout' ? 'timeout' : result.ok ? 'ok' : 'error',
      },
    });

    if (result.kind === 'timeout') return reply.code(504).send({ error: 'Agent did not confirm in time' });
    if (!result.ok) return reply.code(502).send({ error: result.error ?? 'Agent failed to deliver' });
    return reply.code(200).send({ ok: true, ...(result.forkedSessionId ? { forkedSessionId: result.forkedSessionId } : {}) });
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/rehost', async (req, reply) => {
    const session = dal.getSession(req.params.id);
    if (!session || session.source !== 'agent_view') {
      return reply.code(404).send({ error: 'Agent-view session not found' });
    }
    const parsed = rehostBody.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues.map((i) => i.message).join('; ') });
    }
    const interrupt = parsed.data.interrupt === true;
    if (isTerminalSession(session)) {
      return reply.code(409).send({ error: 'Terminals already live in tmux and cannot be restarted from claudeHQ' });
    }
    if (session.agent_status === 'working' && !interrupt) {
      return reply
        .code(409)
        .send({ error: 'Session is working; restarting interrupts the running turn', code: 'session_working' });
    }
    if (!agentHandler.getConnectedAgentIds().includes(session.machine_id)) {
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    const requestId = randomUUID();
    type Out = { kind: 'rehosted'; ok: boolean; error?: string } | { kind: 'timeout' };
    let listener: ((msg: Record<string, unknown>) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finish: (o: Out) => void = () => undefined;
    const cleanup = (): void => {
      if (timer) clearTimeout(timer);
      if (listener) agentHandler.bgEvents.off('bg', listener);
      cleanups.delete(cleanup);
    };
    const outcome = new Promise<Out>((resolve) => {
      finish = resolve;
      listener = (msg) => {
        if (msg.type !== 'agent:session:rehosted' || msg.requestId !== requestId) return;
        resolve({ kind: 'rehosted', ok: msg.ok === true, error: typeof msg.error === 'string' ? msg.error : undefined });
      };
      agentHandler.bgEvents.on('bg', listener);
      timer = setTimeout(() => resolve({ kind: 'timeout' }), REHOST_TIMEOUT_MS);
    });
    cleanups.add(cleanup);
    cleanups.add(() => finish({ kind: 'rehosted', ok: false, error: 'Hub shutting down' }));
    const sent = agentHandler.sendToAgent(session.machine_id, {
      type: 'hub:session:rehost',
      requestId,
      sessionId: session.id,
    });
    if (!sent) {
      cleanup();
      return reply.code(409).send({ error: 'Agent is not connected' });
    }
    audit.append({
      action: 'session.rehost',
      entityType: 'session',
      entityId: session.id,
      actor: 'dashboard',
      details: { interrupt },
    });
    const result = await outcome;
    cleanup();
    if (result.kind === 'timeout') return reply.code(504).send({ error: 'Agent did not answer in time' });
    if (!result.ok) return reply.code(502).send({ error: result.error ?? 'Agent failed to restart the session' });
    return reply.code(200).send({ ok: true });
  });

  const uuidSchema = z.string().uuid();

  // Get recording stream
  app.get<{ Params: { id: string } }>('/api/sessions/:id/recording', async (req, reply) => {
    const parseResult = uuidSchema.safeParse(req.params.id);
    if (!parseResult.success) return reply.code(400).send({ error: 'Invalid session ID' });

    const session = dal.getSession(req.params.id);
    if (!session) return reply.code(404).send({ error: 'Session not found' });

    const recordingsPath = (app as unknown as { recordingsPath: string }).recordingsPath;
    const stream = streamRecording(recordingsPath, req.params.id);
    if (!stream) return reply.code(404).send({ error: 'Recording not found' });

    reply.type('application/x-ndjson');
    return reply.send(stream);
  });

  // Get recording metadata
  app.get<{ Params: { id: string } }>(
    '/api/sessions/:id/recording/meta',
    async (req, reply) => {
      const parseResult = uuidSchema.safeParse(req.params.id);
      if (!parseResult.success) return reply.code(400).send({ error: 'Invalid session ID' });

      const recordingsPath = (app as unknown as { recordingsPath: string }).recordingsPath;
      const meta = getRecordingMeta(recordingsPath, req.params.id);
      if (!meta.exists) return reply.code(404).send({ error: 'Recording not found' });
      return meta;
    },
  );
}
