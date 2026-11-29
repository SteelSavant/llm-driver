import { describe, it, expect, beforeEach } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import {
  approvalRequestedMsg,
  approvalResolvedMsg,
  approvalRequestSchema,
} from '@chq/shared/browser';
import { useApprovalsStore } from '../approvals';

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
