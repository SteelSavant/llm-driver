import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import {
  approvalRequestedMsg,
  approvalResolvedMsg,
  approvalRequestSchema,
} from '@chq/shared/browser';
import { useApprovalsStore } from '../approvals';

function approval(id: string, over: Record<string, unknown> = {}): ReturnType<typeof approvalRequestSchema.parse> {
  return approvalRequestSchema.parse({
    id,
    session_id: 's1',
    machine_id: 'm1',
    request_type: 'permission',
    source: 'hook',
    risk_level: 'low',
    status: 'pending',
    timeout_at: 2000,
    created_at: 1000,
    ...over,
  });
}

function jsonRes(body: unknown, ok = true, status = 200): Response {
  return { ok, status, json: async () => body } as Response;
}

function requested(id: string): ReturnType<typeof approvalRequestedMsg.parse> {
  return approvalRequestedMsg.parse({
    type: 'approval:requested',
    approval: approvalRequestSchema.parse({
      id,
      session_id: 's1',
      machine_id: 'm1',
      request_type: 'permission',
      source: 'hook',
      risk_level: 'low',
      status: 'pending',
      timeout_at: 2000,
      created_at: 1000,
    }),
  });
}

describe('approvals store ws handlers', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('inserts a requested approval once', () => {
    const store = useApprovalsStore();
    const msg = requested('a1');
    store.handleRequested(msg.approval);
    store.handleRequested(msg.approval);
    expect(store.approvals).toHaveLength(1);
    expect(store.pendingCount).toBe(1);
  });

  it('updates status on resolved', () => {
    const store = useApprovalsStore();
    store.handleRequested(requested('a1').approval);
    const msg = approvalResolvedMsg.parse({
      type: 'approval:resolved',
      approvalId: 'a1',
      status: 'approved',
      resolvedBy: 'user',
    });
    store.handleResolved(msg.approvalId, msg.status, msg.resolvedBy);
    expect(store.approvals[0]?.status).toBe('approved');
    expect(store.approvals[0]?.resolved_by).toBe('user');
    expect(store.pendingCount).toBe(0);
  });

  it('ignores resolved for unknown id', () => {
    const store = useApprovalsStore();
    store.handleResolved('nope', 'denied');
    expect(store.approvals).toHaveLength(0);
  });
});

describe('approvals store rules, history and low-risk', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetchRules normalises raw rows into display patterns', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonRes([
          { id: 'r1', name: 'git', enabled: 1, action: 'auto_approve', match_tool_name: '["Bash"]', match_bash_command_pattern: 'git status*' },
          { id: 'r2', name: 'edits', enabled: 0, action: 'auto_approve', match_tool_name: '["Edit"]', match_file_path_pattern: 'src/**' },
          { id: 'r3', name: 'reads', description: 'd', enabled: 1, action: 'auto_approve', match_tool_name: '["Read"]' },
          { id: 'r4', name: 'misc', enabled: 1, action: 'require_approval' },
        ]),
      ),
    );
    const store = useApprovalsStore();
    await store.fetchRules();
    expect(store.rules.map((r) => r.pattern)).toEqual(['Bash(git status*)', 'Edit(src/**)', 'Read', 'misc']);
    expect(store.rules.map((r) => r.enabled)).toEqual([true, false, true, true]);
    expect(store.rules[2]?.description).toBe('d');
    expect(store.rulesError).toBeNull();
  });

  it('fetchRules sets rulesError on failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonRes({}, false, 500)));
    const store = useApprovalsStore();
    await store.fetchRules();
    expect(store.rulesError).toBe('HTTP 500');
  });

  it('toggleRule applies optimistically and keeps the change on success', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url === '/api/approval-policies'
        ? jsonRes([{ id: 'r1', name: 'a', enabled: 1, action: 'auto_approve' }])
        : jsonRes({ id: 'r1', enabled: false }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const store = useApprovalsStore();
    await store.fetchRules();
    await store.toggleRule('r1', false);
    expect(store.rules[0]?.enabled).toBe(false);
    const call = fetchMock.mock.calls[1] as unknown as [string, RequestInit];
    expect(call[0]).toBe('/api/approval-policies/r1');
    expect(call[1].method).toBe('PATCH');
    expect(call[1].body).toBe(JSON.stringify({ enabled: false }));
  });

  it('toggleRule rolls back and sets rulesError on failure', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/approval-policies'
          ? jsonRes([{ id: 'r1', name: 'a', enabled: 1, action: 'auto_approve' }])
          : jsonRes({}, false, 500),
      ),
    );
    const store = useApprovalsStore();
    await store.fetchRules();
    await store.toggleRule('r1', false);
    expect(store.rules[0]?.enabled).toBe(true);
    expect(store.rulesError).toBe('HTTP 500');
  });

  it('history lists resolved approvals newest first with actors', () => {
    const store = useApprovalsStore();
    store.approvals = [
      approval('p', {}),
      approval('a', { status: 'approved', resolved_by: 'user', resolved_at: 1100 }),
      approval('b', { status: 'approved', resolved_by: 'policy', resolved_at: 1300 }),
      approval('c', { status: 'denied', resolved_by: 'timeout', resolved_at: 1200 }),
      approval('d', { status: 'denied', resolved_by: 'other', resolved_at: 1050 }),
    ];
    expect(store.history.map((h) => h.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(store.history.map((h) => h.actor)).toEqual(['rule', 'timeout', 'you', 'other']);
  });

  it('lowRiskPending excludes medium and high risk', () => {
    const store = useApprovalsStore();
    store.approvals = [
      approval('l', { risk_level: 'low' }),
      approval('m', { risk_level: 'medium' }),
      approval('h', { risk_level: 'high' }),
    ];
    expect(store.lowRiskPending.map((a) => a.id)).toEqual(['l']);
  });

  it('approveLowRisk bulk-approves only low-risk ids and no-ops when none', async () => {
    const fetchMock = vi.fn(async () => jsonRes([]));
    vi.stubGlobal('fetch', fetchMock);
    const store = useApprovalsStore();
    await store.approveLowRisk();
    expect(fetchMock).not.toHaveBeenCalled();
    store.approvals = [approval('l'), approval('m', { risk_level: 'medium' })];
    await store.approveLowRisk();
    const call = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(call[0]).toBe('/api/approvals/bulk/respond');
    expect(JSON.parse(call[1].body as string)).toEqual({ approvalIds: ['l'], decision: 'approve' });
  });

  it('fetchApprovals keeps pending requests when history is crowded', async () => {
    const history = Array.from({ length: 100 }, (_, i) =>
      approval(`h${i}`, { status: 'approved', resolved_by: 'policy', resolved_at: 1500 - i }),
    );
    const pendingRows = [approval('p1'), approval('p2')];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => jsonRes(url === '/api/approvals?status=pending' ? pendingRows : history)),
    );
    const store = useApprovalsStore();
    await store.fetchApprovals();
    expect(store.pending.length).toBe(2);
    expect(store.pendingCount).toBe(2);
    expect(store.approvals).toHaveLength(102);
    expect(store.approvals[0]?.id).toBe('p1');
    expect(store.error).toBeNull();
  });

  it('fetchApprovals sets error but keeps the half that loaded', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url === '/api/approvals?status=pending' ? jsonRes([approval('p1')]) : jsonRes({}, false, 500),
      ),
    );
    const store = useApprovalsStore();
    await store.fetchApprovals();
    expect(store.error).toBe('HTTP 500');
    expect(store.pendingCount).toBe(1);
  });
});
