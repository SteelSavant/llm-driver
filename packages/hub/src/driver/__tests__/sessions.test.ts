import { EventEmitter } from 'node:events';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HubToAgentMessage } from '@chq/shared';
import { initDatabase } from '../../db.js';
import { createDAL, type DAL } from '../../dal.js';
import { hookRoutes } from '../../routes/hooks.js';
import { replyLocks } from '../../routes/sessions.js';
import {
  launchDrivenSession,
  replyToSession,
  stopSession,
  type DrivenAgentLink,
  type DrivenSessionDeps,
} from '../sessions.js';

const MACHINE = 'sandbox-1';
const SESSION = '22222222-2222-4222-8222-222222222222';
const FORK = '33333333-3333-4333-8333-333333333333';
const REQ = '44444444-4444-4444-8444-444444444444';
const CWD = '/home/dev/projects/demo';

class FakeLink extends EventEmitter implements DrivenAgentLink {
  readonly bgEvents = new EventEmitter();
  sent: HubToAgentMessage[] = [];
  connected = [MACHINE];
  sendResult = true;
  /** Called after each send, to script the agent's answer. */
  onSend: (msg: HubToAgentMessage) => void = () => undefined;
  sendToAgent(_machineId: string, msg: HubToAgentMessage): boolean {
    this.sent.push(msg);
    if (this.sendResult) this.onSend(msg);
    return this.sendResult;
  }
  getConnectedAgentIds(): string[] {
    return this.connected;
  }
  emit2(msg: Record<string, unknown>): void {
    this.bgEvents.emit('bg', msg);
  }
}

let dal: DAL;
let link: FakeLink;
let deps: DrivenSessionDeps;

beforeEach(() => {
  dal = createDAL(initDatabase(':memory:'));
  link = new FakeLink();
  deps = { dal, agents: link, newId: () => REQ };
});

afterEach(() => {
  vi.useRealTimers();
});

const started = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'agent:driven:started',
  requestId: REQ,
  sessionId: SESSION,
  cwd: CWD,
  ...over,
});

describe('launchDrivenSession', () => {
  it('sends hub:driven:start and returns the session id, tagged driven', async () => {
    link.onSend = () => link.emit2(started());
    const res = await launchDrivenSession(deps, {
      machine: MACHINE,
      path: CWD,
      prompt: 'run track',
    });
    expect(res).toEqual({ ok: true, sessionId: SESSION });
    expect(link.sent[0]).toEqual({
      type: 'hub:driven:start',
      requestId: REQ,
      prompt: 'run track',
      cwd: CWD,
    });
    const row = dal.getSession(SESSION)!;
    expect(row.tags).toEqual(['driven']);
    expect(row.claude_session_id).toBe(SESSION);
    expect(row.machine_id).toBe(MACHINE);
    expect(dal.listSessions({ tag: 'driven' }).map((s) => s.id)).toEqual([SESSION]);
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('passes the agent error reason through (auth)', async () => {
    link.onSend = () =>
      link.emit2({
        type: 'agent:driven:error',
        requestId: REQ,
        reason: 'auth',
        message: 'no subscription',
      });
    const res = await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: 'p' });
    expect(res).toEqual({ ok: false, reason: 'auth', message: 'no subscription' });
    expect(dal.listSessions({ tag: 'driven' })).toEqual([]);
  });

  it('returns offline for a machine that is not connected, sending nothing', async () => {
    link.connected = [];
    const res = await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: 'p' });
    expect(res).toMatchObject({ ok: false, reason: 'offline' });
    expect(link.sent).toEqual([]);
  });

  it('returns offline when the send fails, and removes its listener', async () => {
    link.sendResult = false;
    const res = await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: 'p' });
    expect(res).toMatchObject({ ok: false, reason: 'offline' });
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it.each([['relative/dir'], ['/a/../etc']])('rejects an invalid path %s', async (path) => {
    const res = await launchDrivenSession(deps, { machine: MACHINE, path, prompt: 'p' });
    expect(res).toMatchObject({ ok: false, reason: 'invalid' });
    expect(link.sent).toEqual([]);
  });

  it('rejects an empty prompt', async () => {
    const res = await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: '' });
    expect(res).toMatchObject({ ok: false, reason: 'invalid' });
  });

  it('times out when the agent never answers, and removes its listener', async () => {
    vi.useFakeTimers();
    const p = launchDrivenSession(
      { ...deps, launchTimeoutMs: 1000 },
      { machine: MACHINE, path: CWD, prompt: 'p' },
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
    expect(dal.listSessions({ tag: 'driven' })).toEqual([]);
  });

  it('ignores a reply with a different requestId', async () => {
    vi.useFakeTimers();
    link.onSend = () => link.emit2(started({ requestId: '55555555-5555-4555-8555-555555555555' }));
    const p = launchDrivenSession(
      { ...deps, launchTimeoutMs: 1000 },
      { machine: MACHINE, path: CWD, prompt: 'p' },
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
    expect(dal.getSession(SESSION)).toBeUndefined();
  });
});

describe('launchDrivenSession fail-safe', () => {
  it('rejects a 65537-char prompt as invalid, sending nothing', async () => {
    const res = await launchDrivenSession(deps, {
      machine: MACHINE,
      path: CWD,
      prompt: 'x'.repeat(65537),
    });
    expect(res).toMatchObject({ ok: false, reason: 'invalid' });
    expect(link.sent).toEqual([]);
  });

  it.each([
    ['a non-UUID sessionId', started({ sessionId: 'nope' })],
    [
      'an unknown error reason',
      { type: 'agent:driven:error', requestId: REQ, reason: 'bogus', message: 'x' },
    ],
  ])('ignores a matching-requestId message with %s: times out, nothing tagged', async (_n, bad) => {
    vi.useFakeTimers();
    link.onSend = () => link.emit2(bad);
    const p = launchDrivenSession(
      { ...deps, launchTimeoutMs: 1000 },
      { machine: MACHINE, path: CWD, prompt: 'p' },
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
    expect(dal.listSessions({ tag: 'driven' })).toEqual([]);
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('ignores a started message that arrives after the timeout', async () => {
    vi.useFakeTimers();
    const p = launchDrivenSession(
      { ...deps, launchTimeoutMs: 1000 },
      { machine: MACHINE, path: CWD, prompt: 'p' },
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
    link.emit2(started());
    expect(dal.getSession(SESSION)).toBeUndefined();
  });
});

describe('Claude session id linking', () => {
  let app: FastifyInstance;
  beforeEach(async () => {
    vi.stubEnv('CHQ_INSECURE_DEV', '1');
    vi.stubEnv('CHQ_HOOK_TOKEN', '');
    app = Fastify();
    await hookRoutes(app, dal);
    await app.ready();
  });
  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const sessionStart = (): Promise<{ statusCode: number }> =>
    app.inject({
      method: 'POST',
      url: '/hooks/session-start',
      headers: { 'x-chq-machine': MACHINE },
      payload: { session_id: SESSION, cwd: CWD, hook_event_name: 'SessionStart' },
    });
  const rowCount = (): number =>
    (dal.listSessions().filter((s) => s.id === SESSION) as unknown[]).length;

  it('records a SessionStart hook on the driven row: one row, tag kept', async () => {
    link.onSend = () => link.emit2(started());
    await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: 'p' });
    expect((await sessionStart()).statusCode).toBeLessThan(300);
    expect(rowCount()).toBe(1);
    expect(dal.getSession(SESSION)!.tags).toEqual(['driven']);
    expect(dal.listSessionEvents(SESSION).length).toBeGreaterThan(0);
  });

  it('keeps one row and the tag when the hook arrives before markSessionDriven', async () => {
    expect((await sessionStart()).statusCode).toBeLessThan(300);
    expect(dal.getSession(SESSION)!.tags).toBeUndefined();
    link.onSend = () => link.emit2(started());
    await launchDrivenSession(deps, { machine: MACHINE, path: CWD, prompt: 'p' });
    expect(rowCount()).toBe(1);
    expect(dal.getSession(SESSION)!.tags).toEqual(['driven']);
    expect(dal.listSessionEvents(SESSION).length).toBeGreaterThan(0);
  });

  it('keeps the tag, and other tags without duplicates, across an agent-view snapshot upsert', async () => {
    dal.markSessionDriven({ id: SESSION, machineId: MACHINE, cwd: CWD, prompt: 'p' });
    dal.upsertAgentViewSession(MACHINE, {
      sessionId: SESSION,
      cwd: CWD,
      kind: 'background',
      startedAt: 1000,
      status: 'busy',
    } as Parameters<DAL['upsertAgentViewSession']>[1]);
    dal.markSessionDriven({ id: SESSION, machineId: MACHINE, cwd: CWD, prompt: 'p' });
    expect(dal.getSession(SESSION)!.tags).toEqual(['driven']);
    expect(rowCount()).toBe(1);
  });
});

describe('replyToSession', () => {
  beforeEach(() => {
    dal.markSessionDriven({ id: SESSION, machineId: MACHINE, cwd: CWD, prompt: 'p' });
  });
  const replied = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    type: 'agent:bg:replied',
    sessionId: SESSION,
    ok: true,
    ...over,
  });

  it('sends hub:bg:reply and returns ok, releasing the lock', async () => {
    link.onSend = () => link.emit2(replied());
    expect(await replyToSession(deps, SESSION, 'continue')).toEqual({ ok: true });
    expect(link.sent[0]).toEqual({ type: 'hub:bg:reply', sessionId: SESSION, text: 'continue' });
    expect(replyLocks(link).has(SESSION)).toBe(false);
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('fails with the agent error when the reply was not delivered', async () => {
    link.onSend = () => link.emit2(replied({ ok: false, error: 'attach failed' }));
    expect(await replyToSession(deps, SESSION, 'x')).toEqual({
      ok: false,
      reason: 'failed',
      message: 'attach failed',
    });
    expect(replyLocks(link).has(SESSION)).toBe(false);
  });

  it('stops the fork and returns forked when the reply forked the session', async () => {
    link.onSend = (m) => {
      if (m.type === 'hub:bg:reply') link.emit2(replied({ forkedSessionId: FORK }));
    };
    const res = await replyToSession(deps, SESSION, 'x');
    expect(res).toMatchObject({ ok: false, reason: 'forked' });
    expect(link.sent).toContainEqual({ type: 'hub:bg:stop', sessionId: FORK });
    expect(replyLocks(link).has(SESSION)).toBe(false);
  });

  it('times out and releases the lock', async () => {
    vi.useFakeTimers();
    const p = replyToSession({ ...deps, replyTimeoutMs: 500 }, SESSION, 'x');
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).toMatchObject({ ok: false, reason: 'timeout' });
    expect(replyLocks(link).has(SESSION)).toBe(false);
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('returns busy while another reply holds the lock, and leaves that lock alone', async () => {
    replyLocks(link).add(SESSION);
    expect(await replyToSession(deps, SESSION, 'x')).toMatchObject({ ok: false, reason: 'busy' });
    expect(link.sent).toEqual([]);
    expect(replyLocks(link).has(SESSION)).toBe(true);
  });

  it('returns not_driven for a session without the driven tag', async () => {
    dal.upsertAgentViewSession(MACHINE, {
      sessionId: FORK,
      cwd: CWD,
      kind: 'background',
      startedAt: 1000,
      status: 'busy',
    } as Parameters<DAL['upsertAgentViewSession']>[1]);
    expect(await replyToSession(deps, FORK, 'x')).toMatchObject({
      ok: false,
      reason: 'not_driven',
    });
    expect(link.sent).toEqual([]);
  });

  it('returns not_found for an unknown session', async () => {
    expect(await replyToSession(deps, FORK, 'x')).toMatchObject({ ok: false, reason: 'not_found' });
  });

  it('returns offline when the machine is not connected', async () => {
    link.connected = [];
    expect(await replyToSession(deps, SESSION, 'x')).toMatchObject({
      ok: false,
      reason: 'offline',
    });
    expect(replyLocks(link).has(SESSION)).toBe(false);
  });
});

describe('stopSession', () => {
  beforeEach(() => {
    dal.markSessionDriven({ id: SESSION, machineId: MACHINE, cwd: CWD, prompt: 'p' });
  });

  it('sends hub:bg:stop and is ok when no error arrives within the window', async () => {
    vi.useFakeTimers();
    const p = stopSession({ ...deps, stopTimeoutMs: 1000 }, SESSION);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await p).toEqual({ ok: true });
    expect(link.sent).toEqual([{ type: 'hub:bg:stop', sessionId: SESSION }]);
    expect(link.bgEvents.listenerCount('bg')).toBe(0);
  });

  it('fails when the agent reports a stop error for the session', async () => {
    link.onSend = () =>
      link.emit2({
        type: 'agent:bg:error',
        op: 'stop',
        sessionId: SESSION,
        message: 'cannot stop',
      });
    expect(await stopSession(deps, SESSION)).toEqual({
      ok: false,
      reason: 'failed',
      message: 'cannot stop',
    });
  });

  it('ignores a stop error for another session', async () => {
    vi.useFakeTimers();
    link.onSend = () =>
      link.emit2({ type: 'agent:bg:error', op: 'stop', sessionId: FORK, message: 'other' });
    const p = stopSession({ ...deps, stopTimeoutMs: 100 }, SESSION);
    await vi.advanceTimersByTimeAsync(100);
    expect(await p).toEqual({ ok: true });
  });

  it('returns not_driven, not_found and offline without sending', async () => {
    dal.upsertAgentViewSession(MACHINE, {
      sessionId: FORK,
      cwd: CWD,
      kind: 'background',
      startedAt: 1000,
      status: 'busy',
    } as Parameters<DAL['upsertAgentViewSession']>[1]);
    expect(await stopSession(deps, FORK)).toMatchObject({ ok: false, reason: 'not_driven' });
    expect(await stopSession(deps, '66666666-6666-4666-8666-666666666666')).toMatchObject({
      ok: false,
      reason: 'not_found',
    });
    link.connected = [];
    expect(await stopSession(deps, SESSION)).toMatchObject({ ok: false, reason: 'offline' });
    expect(link.sent).toEqual([]);
  });
});
