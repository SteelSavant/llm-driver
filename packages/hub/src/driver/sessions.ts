import { randomUUID } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import {
  agentBgErrorSchema,
  agentBgRepliedSchema,
  agentDrivenErrorSchema,
  agentDrivenStartedSchema,
  hubDrivenStartSchema,
  type DrivenLaunchErrorReason,
  type HubToAgentMessage,
} from '@chq/shared';
import type { DAL } from '../dal.js';
import { replyLocks } from '../routes/sessions.js';

/** Tag that marks a session as run by the driver (`/api/sessions?tag=driven`). */
export const DRIVEN_TAG = 'driven';

const DEFAULT_LAUNCH_TIMEOUT_MS = 90_000;
const DEFAULT_REPLY_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_TIMEOUT_MS = 30_000;

/** The slice of AgentHandler this module needs (AgentHandler satisfies it). */
export interface DrivenAgentLink {
  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean;
  getConnectedAgentIds(): string[];
  readonly bgEvents: EventEmitter;
}

export interface DrivenSessionDeps {
  dal: Pick<DAL, 'getSession' | 'markSessionDriven'>;
  agents: DrivenAgentLink;
  launchTimeoutMs?: number;
  replyTimeoutMs?: number;
  /** How long stopSession listens for an `agent:bg:error` (stop is fire-and-forget on the agent). */
  stopTimeoutMs?: number;
  newId?: () => string;
}

export type LaunchDrivenResult =
  | { ok: true; sessionId: string }
  | {
      ok: false;
      reason: DrivenLaunchErrorReason | 'offline' | 'invalid' | 'timeout';
      message: string;
    };

export type ReplyResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_found' | 'not_driven' | 'offline' | 'busy' | 'failed' | 'forked' | 'timeout';
      message: string;
    };

export type StopResult =
  | { ok: true }
  | {
      ok: false;
      reason: 'not_found' | 'not_driven' | 'offline' | 'failed';
      message: string;
    };

interface Waiter<T> {
  promise: Promise<T | undefined>;
  cancel: () => void;
}

/**
 * Listens on `bgEvents` until `match` returns a value or `timeoutMs` passes (then undefined).
 * Subscribes immediately, so call it before sending the request. `cancel` removes the
 * listener and timer, and resolves undefined.
 */
function waitForBgEvent<T>(
  events: EventEmitter,
  timeoutMs: number,
  match: (msg: Record<string, unknown>) => T | undefined,
): Waiter<T> {
  let listener: ((msg: Record<string, unknown>) => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let done: (v: T | undefined) => void = () => undefined;
  const cleanup = (): void => {
    if (timer) clearTimeout(timer);
    if (listener) events.off('bg', listener);
  };
  const promise = new Promise<T | undefined>((resolve) => {
    done = (v) => {
      cleanup();
      resolve(v);
    };
    listener = (msg) => {
      const hit = match(msg);
      if (hit !== undefined) done(hit);
    };
    events.on('bg', listener);
    timer = setTimeout(() => done(undefined), timeoutMs);
  });
  return { promise, cancel: () => done(undefined) };
}

/**
 * Starts a driven session on `machine`. The agent checks subscription auth fresh and
 * returns the Claude session id, which is also the claudeHQ session id, so every later hook
 * lands on the same row. Never throws for expected failures.
 */
export async function launchDrivenSession(
  deps: DrivenSessionDeps,
  req: { machine: string; path: string; prompt: string },
): Promise<LaunchDrivenResult> {
  const requestId = (deps.newId ?? randomUUID)();
  const msg = hubDrivenStartSchema.safeParse({
    type: 'hub:driven:start',
    requestId,
    prompt: req.prompt,
    cwd: req.path,
  });
  if (!msg.success) {
    return {
      ok: false,
      reason: 'invalid',
      message: msg.error.issues.map((i) => i.message).join('; '),
    };
  }
  if (!deps.agents.getConnectedAgentIds().includes(req.machine)) {
    return { ok: false, reason: 'offline', message: 'Agent is not connected' };
  }
  type Reply =
    | { kind: 'started'; sessionId: string }
    | { kind: 'error'; reason: DrivenLaunchErrorReason; message: string };
  const waiter = waitForBgEvent<Reply>(
    deps.agents.bgEvents,
    deps.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS,
    (m) => {
      if (m.requestId !== requestId) return undefined;
      const started = agentDrivenStartedSchema.safeParse(m);
      if (started.success) return { kind: 'started', sessionId: started.data.sessionId };
      const error = agentDrivenErrorSchema.safeParse(m);
      if (error.success)
        return { kind: 'error', reason: error.data.reason, message: error.data.message };
      return undefined;
    },
  );
  if (!deps.agents.sendToAgent(req.machine, msg.data)) {
    waiter.cancel();
    return { ok: false, reason: 'offline', message: 'Failed to reach agent' };
  }
  const reply = await waiter.promise;
  if (!reply) return { ok: false, reason: 'timeout', message: 'Agent did not answer in time' };
  if (reply.kind === 'error') return { ok: false, reason: reply.reason, message: reply.message };
  deps.dal.markSessionDriven({
    id: reply.sessionId,
    machineId: req.machine,
    cwd: req.path,
    prompt: req.prompt,
  });
  return { ok: true, sessionId: reply.sessionId };
}

function isDriven(tags: string[] | undefined): boolean {
  return tags?.includes(DRIVEN_TAG) === true;
}

/**
 * Sends a reply to a driven session through the bg reply path. A reply that forks the
 * session is a failure: the fork is stopped and `forked` returned, so the driver holds.
 */
export async function replyToSession(
  deps: DrivenSessionDeps,
  sessionId: string,
  text: string,
): Promise<ReplyResult> {
  const session = deps.dal.getSession(sessionId);
  if (!session) return { ok: false, reason: 'not_found', message: 'Session not found' };
  if (!isDriven(session.tags))
    return { ok: false, reason: 'not_driven', message: 'Session is not driven' };
  if (!deps.agents.getConnectedAgentIds().includes(session.machine_id)) {
    return { ok: false, reason: 'offline', message: 'Agent is not connected' };
  }
  const locks = replyLocks(deps.agents);
  if (locks.has(sessionId)) {
    return { ok: false, reason: 'busy', message: 'A reply is already pending for this session' };
  }
  locks.add(sessionId);
  try {
    const waiter = waitForBgEvent(
      deps.agents.bgEvents,
      deps.replyTimeoutMs ?? DEFAULT_REPLY_TIMEOUT_MS,
      (m) => {
        if (m.sessionId !== sessionId) return undefined;
        const replied = agentBgRepliedSchema.safeParse(m);
        return replied.success ? replied.data : undefined;
      },
    );
    if (!deps.agents.sendToAgent(session.machine_id, { type: 'hub:bg:reply', sessionId, text })) {
      waiter.cancel();
      return { ok: false, reason: 'offline', message: 'Failed to reach agent' };
    }
    const replied = await waiter.promise;
    if (!replied) return { ok: false, reason: 'timeout', message: 'Agent did not confirm in time' };
    if (!replied.ok) {
      return { ok: false, reason: 'failed', message: replied.error ?? 'Agent failed to deliver' };
    }
    if (replied.forkedSessionId) {
      deps.agents.sendToAgent(session.machine_id, {
        type: 'hub:bg:stop',
        sessionId: replied.forkedSessionId,
      });
      return {
        ok: false,
        reason: 'forked',
        message: 'The reply forked the session; the fork was stopped',
      };
    }
    return { ok: true };
  } finally {
    locks.delete(sessionId);
  }
}

/**
 * Stops a driven session through the bg stop path. The agent only reports a stop
 * failure, so no error within `stopTimeoutMs` counts as stopped.
 */
export async function stopSession(deps: DrivenSessionDeps, sessionId: string): Promise<StopResult> {
  const session = deps.dal.getSession(sessionId);
  if (!session) return { ok: false, reason: 'not_found', message: 'Session not found' };
  if (!isDriven(session.tags))
    return { ok: false, reason: 'not_driven', message: 'Session is not driven' };
  if (!deps.agents.getConnectedAgentIds().includes(session.machine_id)) {
    return { ok: false, reason: 'offline', message: 'Agent is not connected' };
  }
  const waiter = waitForBgEvent(
    deps.agents.bgEvents,
    deps.stopTimeoutMs ?? DEFAULT_STOP_TIMEOUT_MS,
    (m) => {
      if (m.sessionId !== sessionId) return undefined;
      const err = agentBgErrorSchema.safeParse(m);
      return err.success && err.data.op === 'stop' ? err.data : undefined;
    },
  );
  if (!deps.agents.sendToAgent(session.machine_id, { type: 'hub:bg:stop', sessionId })) {
    waiter.cancel();
    return { ok: false, reason: 'offline', message: 'Failed to reach agent' };
  }
  const err = await waiter.promise;
  if (err) return { ok: false, reason: 'failed', message: err.message };
  return { ok: true };
}
