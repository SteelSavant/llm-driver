import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { hookRoutes } from '../routes/hooks.js';
import { createAttentionStore, type AttentionStore } from '../attention/store.js';
import {
  attentionNotificationType,
  createAttentionEngine,
  endsWithQuestion,
  nextAttentionState,
  type AttentionMessage,
  type AttentionNotifyEvent,
} from '../attention/engine.js';

const SID = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'engine-test-token';

describe('nextAttentionState', () => {
  it('Stop ending with a question -> awaiting_reply / stop_question', () => {
    const t = nextAttentionState({
      kind: 'stop',
      lastAssistantMessage: 'Done.\n\nWhich option do you prefer?',
    });
    expect(t.state).toBe('awaiting_reply');
    expect(t.item).toMatchObject({
      reason: 'stop_question',
      summary: 'Which option do you prefer?',
    });
  });

  it('Stop without a question -> idle_done / stop_done', () => {
    const t = nextAttentionState({ kind: 'stop', lastAssistantMessage: 'All changes made.' });
    expect(t.state).toBe('idle_done');
    expect(t.item?.reason).toBe('stop_done');
  });

  it('Stop with no message -> idle_done', () => {
    expect(nextAttentionState({ kind: 'stop' }).state).toBe('idle_done');
  });

  it('Notification idle_prompt / permission_prompt', () => {
    expect(
      nextAttentionState({ kind: 'notification', notificationType: 'idle_prompt' }),
    ).toMatchObject({
      state: 'awaiting_reply',
      item: { reason: 'idle_prompt' },
    });
    expect(
      nextAttentionState({ kind: 'notification', notificationType: 'permission_prompt' }),
    ).toMatchObject({
      state: 'awaiting_approval',
      item: { reason: 'permission_prompt' },
    });
  });

  it('unknown notification type changes nothing', () => {
    expect(
      nextAttentionState({ kind: 'notification', notificationType: 'auth_success' }),
    ).toMatchObject({
      state: null,
      item: null,
      resolution: null,
    });
  });

  it('tool and prompt events -> working; StopFailure -> errored; SessionEnd -> ended', () => {
    expect(nextAttentionState({ kind: 'pre_tool' }).state).toBe('working');
    expect(nextAttentionState({ kind: 'post_tool' }).state).toBe('working');
    expect(nextAttentionState({ kind: 'user_prompt' })).toMatchObject({
      state: 'working',
      resolution: 'user_typed',
    });
    expect(nextAttentionState({ kind: 'stop_failure', error: 'rate_limit' })).toMatchObject({
      state: 'errored',
      item: { reason: 'stop_failure', error: 'rate_limit' },
    });
    expect(nextAttentionState({ kind: 'session_end' })).toMatchObject({
      state: 'ended',
      completeSession: true,
    });
  });

  it('endsWithQuestion tolerates trailing markup', () => {
    expect(endsWithQuestion('Shall I continue? ')).toBe(true);
    expect(endsWithQuestion('Shall I continue?**')).toBe(true);
    expect(endsWithQuestion('What? No, done.')).toBe(false);
    expect(endsWithQuestion(undefined)).toBe(false);
  });
});

describe('hook routes + attention engine', () => {
  let app: FastifyInstance;
  let dal: DAL;
  let db: ReturnType<typeof initDatabase>;
  let store: AttentionStore;
  let messages: AttentionMessage[];
  let notified: AttentionNotifyEvent[];

  beforeEach(async () => {
    vi.stubEnv('CHQ_HOOK_TOKEN', TOKEN);
    db = initDatabase(':memory:');
    dal = createDAL(db);
    store = createAttentionStore(db);
    messages = [];
    notified = [];
    const engine = createAttentionEngine({
      store,
      dal,
      broadcast: (m) => messages.push(m),
      notify: (e) => notified.push(e),
    });
    app = Fastify();
    await hookRoutes(app, dal, engine);
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
    vi.unstubAllEnvs();
  });

  const post = (path: string, payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: `/hooks/${path}`,
      headers: { 'x-hook-token': TOKEN, 'x-chq-machine': 'devbox' },
      payload: { session_id: SID, cwd: '/tmp/x', ...payload },
    });

  const sessionState = (): string | null =>
    (db.prepare('SELECT attention_state FROM sessions WHERE id = ?').get(SID) as { attention_state: string | null })
      .attention_state;
  const lastActivity = (): number | null =>
    (db.prepare('SELECT last_activity_at FROM sessions WHERE id = ?').get(SID) as { last_activity_at: number | null })
      .last_activity_at;

  it('Stop with question creates an open item, broadcasts, notifies once', async () => {
    const res = await post('stop', { last_assistant_message: 'Want me to proceed?' });
    expect(res.statusCode).toBe(200);
    const open = store.listOpenBySession(SID);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({
      state: 'awaiting_reply',
      reason: 'stop_question',
      machineId: 'devbox',
    });
    expect(sessionState()).toBe('awaiting_reply');
    expect(messages.map((m) => m.type)).toEqual(['attention:upserted']);
    expect(notified).toHaveLength(1);

    await post('stop', { last_assistant_message: 'Still unsure, proceed?' });
    expect(store.listOpenBySession(SID)).toHaveLength(1);
    expect(notified).toHaveLength(1);
  });

  it('later Stop without question supersedes the question item', async () => {
    await post('stop', { last_assistant_message: 'Proceed?' });
    await post('stop', { last_assistant_message: 'Finished everything.' });
    const open = store.listOpenBySession(SID);
    expect(open.map((i) => i.reason)).toEqual(['stop_done']);
    expect(messages.map((m) => m.type)).toEqual([
      'attention:upserted',
      'attention:resolved',
      'attention:upserted',
    ]);
  });

  it('finished turn keeps one open item when agent-view reports blocked or idle_prompt', async () => {
    await post('stop', { last_assistant_message: 'All done.' });
    const replyNotifies = (): number =>
      notified.filter((e) => attentionNotificationType(e.item) === 'attention.awaiting_reply').length;
    expect(replyNotifies()).toBe(0);
    const engine = createAttentionEngine({
      store,
      dal,
      broadcast: (m) => messages.push(m),
      notify: (e) => notified.push(e),
    });
    engine.apply({ sessionId: SID, event: { kind: 'agent_view', state: 'blocked', waitingFor: null } });
    await post('notification', { notification_type: 'idle_prompt', message: 'Claude is waiting' });
    const open = store.listOpenBySession(SID);
    expect(open.map((i) => i.reason)).toEqual(['stop_done']);
    expect(open[0]).toMatchObject({ state: 'idle_done' });
    expect(sessionState()).toBe('idle_done');
    expect(replyNotifies()).toBe(0);
  });

  it('Stop resolves a stale permission_prompt item', async () => {
    await post('notification', { notification_type: 'permission_prompt', message: 'Allow Bash?' });
    await post('stop', { last_assistant_message: 'Done.' });
    expect(store.listOpenBySession(SID).map((i) => i.reason)).toEqual(['stop_done']);
  });

  it('UserPromptSubmit resolves open reply items as user_typed and sets working', async () => {
    await post('stop', { last_assistant_message: 'Proceed?' });
    const id = store.listOpenBySession(SID)[0]!.id;
    const res = await post('user-prompt-submit', { prompt: 'yes' });
    expect(res.statusCode).toBe(200);
    expect(store.listOpenBySession(SID)).toHaveLength(0);
    expect(store.get(id)).toMatchObject({ resolution: 'user_typed' });
    expect(sessionState()).toBe('working');
    expect(messages.at(-1)).toMatchObject({
      type: 'attention:resolved',
      id,
      resolution: 'user_typed',
    });
  });

  it('PreToolUse keeps a pending permission prompt; PostToolUse resolves it', async () => {
    await post('notification', { notification_type: 'permission_prompt', message: 'Allow Bash?' });
    expect(sessionState()).toBe('awaiting_approval');
    await post('pre-tool-use', { tool_name: 'Bash' });
    expect(store.listOpenBySession(SID)).toHaveLength(1);
    await post('post-tool-use', { tool_name: 'Bash' });
    expect(store.listOpenBySession(SID)).toHaveLength(0);
    expect(sessionState()).toBe('working');
  });

  it('idle_prompt notification -> awaiting_reply item', async () => {
    await post('notification', { notification_type: 'idle_prompt', message: 'Claude is waiting' });
    expect(store.listOpenBySession(SID)[0]).toMatchObject({
      state: 'awaiting_reply',
      reason: 'idle_prompt',
    });
  });

  it('StopFailure -> errored item', async () => {
    const res = await post('stop-failure', { error: 'rate_limit' });
    expect(res.statusCode).toBe(200);
    expect(store.listOpenBySession(SID)[0]).toMatchObject({
      state: 'errored',
      reason: 'stop_failure',
      error: 'rate_limit',
    });
    expect(sessionState()).toBe('errored');
  });

  it('SessionEnd -> ended, resolves items, session completed', async () => {
    await post('stop', { last_assistant_message: 'Proceed?' });
    const res = await post('session-end', { reason: 'logout' });
    expect(res.statusCode).toBe(200);
    expect(store.listOpenBySession(SID)).toHaveLength(0);
    expect(dal.getSession(SID)).toMatchObject({ status: 'completed' });
    expect(sessionState()).toBe('ended');
  });

  it('every hook bumps last_activity_at', async () => {
    await post('session-start', {});
    store.touchSessionActivity(SID, 1);
    await post('pre-tool-use', {});
    expect(lastActivity()).toBeGreaterThan(1_000_000);
  });

  it('bad bodies -> 400', async () => {
    expect((await post('stop-failure', { error: 5 })).statusCode).toBe(400);
    expect((await post('session-end', {})).statusCode).toBe(400);
    expect((await post('user-prompt-submit', {})).statusCode).toBe(400);
    const res = await app.inject({
      method: 'POST',
      url: '/hooks/stop',
      headers: { 'x-hook-token': TOKEN },
      payload: { session_id: 'not-a-uuid' },
    });
    expect(res.statusCode).toBe(400);
  });
});
