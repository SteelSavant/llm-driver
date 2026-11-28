import { describe, it, expect } from 'vitest';
import {
  attentionStateSchema,
  attentionItemSchema,
  agentViewSessionSchema,
  hubToDashboardSchema,
  dashboardToHubSchema,
  hubToAgentSchema,
  agentToHubSchema,
  stopHookSchema,
  stopFailureHookSchema,
  sessionEndHookSchema,
  userPromptSubmitHookSchema,
  notificationHookSchema,
} from '../index.js';
import * as browser from '../browser.js';

const uuid = '123e4567-e89b-42d3-a456-426614174000';
const item = {
  id: uuid,
  sessionId: uuid,
  machineId: 'm1',
  state: 'awaiting_reply',
  reason: 'stop_question',
  summary: 'q?',
  autoContinueCount: 0,
  createdAt: 1,
};

describe('attention protocol', () => {
  it('accepts all seven states and rejects others', () => {
    for (const s of ['working', 'awaiting_reply', 'awaiting_approval', 'idle_done', 'errored', 'stalled', 'ended']) {
      expect(attentionStateSchema.safeParse(s).success).toBe(true);
    }
    expect(attentionStateSchema.safeParse('bogus').success).toBe(false);
  });

  it('parses attention item and dashboard messages', () => {
    expect(attentionItemSchema.safeParse(item).success).toBe(true);
    expect(hubToDashboardSchema.safeParse({ type: 'attention:upserted', item }).success).toBe(true);
    expect(hubToDashboardSchema.safeParse({ type: 'attention:resolved', id: uuid, resolution: 'replied' }).success).toBe(true);
  });

  it('agent view session carries optional state and waitingFor', () => {
    const base = { sessionId: uuid, kind: 'bg', status: 'running', cwd: '/x', startedAt: 1 };
    expect(agentViewSessionSchema.safeParse(base).success).toBe(true);
    expect(agentViewSessionSchema.safeParse({ ...base, state: 'working', waitingFor: null }).success).toBe(true);
    expect(agentViewSessionSchema.safeParse({ ...base, state: 'blocked' }).success).toBe(true);
    expect(agentViewSessionSchema.safeParse({ ...base, state: 5 }).success).toBe(false);
  });

  it('hub:bg:reply enforces 64KiB limit', () => {
    expect(hubToAgentSchema.safeParse({ type: 'hub:bg:reply', sessionId: uuid, text: 'hi' }).success).toBe(true);
    expect(hubToAgentSchema.safeParse({ type: 'hub:bg:reply', sessionId: uuid, text: 'x'.repeat(65537) }).success).toBe(false);
    expect(hubToAgentSchema.safeParse({ type: 'hub:bg:reply', sessionId: uuid, text: '' }).success).toBe(false);
  });

  it('agent:bg:replied parses', () => {
    expect(agentToHubSchema.safeParse({ type: 'agent:bg:replied', sessionId: uuid, ok: true, forkedSessionId: uuid }).success).toBe(true);
    expect(agentToHubSchema.safeParse({ type: 'agent:bg:replied', sessionId: uuid, ok: false, error: 'boom' }).success).toBe(true);
  });

  it('resize messages validate bounds', () => {
    expect(hubToAgentSchema.safeParse({ type: 'hub:session:resize', sessionId: 's', cols: 80, rows: 24 }).success).toBe(true);
    expect(hubToAgentSchema.safeParse({ type: 'hub:session:resize', sessionId: 's', cols: 5, rows: 24 }).success).toBe(false);
    expect(dashboardToHubSchema.safeParse({ type: 'session:resize', sessionId: 's', cols: 80, rows: 24 }).success).toBe(true);
    expect(dashboardToHubSchema.safeParse({ type: 'session:resize', sessionId: 's', cols: 80, rows: 999 }).success).toBe(false);
  });

  it('hook payload schemas parse and passthrough unknown keys', () => {
    const stop = stopHookSchema.parse({ session_id: uuid, extra: 1 });
    expect(stop.stop_hook_active).toBe(false);
    expect((stop as Record<string, unknown>).extra).toBe(1);
    expect(stopFailureHookSchema.safeParse({ session_id: uuid, error: 'rate_limit' }).success).toBe(true);
    expect(sessionEndHookSchema.safeParse({ session_id: uuid, reason: 'clear' }).success).toBe(true);
    expect(userPromptSubmitHookSchema.safeParse({ session_id: uuid, prompt: 'p' }).success).toBe(true);
    expect(notificationHookSchema.safeParse({ session_id: uuid, notification_type: 'idle_prompt' }).success).toBe(true);
    expect(stopHookSchema.safeParse({ session_id: 'nope' }).success).toBe(false);
  });

  it('browser entry re-exports attention schemas', () => {
    expect(browser.attentionItemSchema).toBe(attentionItemSchema);
    expect(browser.attentionUpsertedSchema).toBeDefined();
    expect(browser.hubBgReplySchema).toBeDefined();
    expect(browser.sessionResizeSchema).toBeDefined();
  });
});
