export interface ApprovalWaitResult {
  decision: 'approve' | 'deny';
  responseText?: string;
}

interface Pending {
  timer: ReturnType<typeof setTimeout>;
  settle: (result: ApprovalWaitResult | null) => void;
}

/**
 * In-memory rendezvous between a long-polling hook request and a dashboard
 * decision. Each approval id has at most one waiter; every path clears its timer.
 */
export class ApprovalWaiter {
  private readonly pending = new Map<string, Pending>();

  /**
   * Wait for a decision on an approval.
   * @param approvalId - approval row id
   * @param timeoutMs - max wait before resolving null
   * @returns the decision, or null on timeout / cancel / abort
   */
  wait(approvalId: string, timeoutMs: number): Promise<ApprovalWaitResult | null> {
    // A second waiter on the same id supersedes the first (released with null).
    this.pending.get(approvalId)?.settle(null);
    return new Promise((resolve) => {
      const settle = (result: ApprovalWaitResult | null): void => {
        const entry = this.pending.get(approvalId);
        if (entry && entry.settle === settle) {
          clearTimeout(entry.timer);
          this.pending.delete(approvalId);
        }
        resolve(result);
      };
      const timer = setTimeout(() => settle(null), timeoutMs);
      this.pending.set(approvalId, { timer, settle });
    });
  }

  /**
   * Deliver a decision (or null to release the waiter without one).
   * @returns true when someone was waiting
   */
  resolve(approvalId: string, result: ApprovalWaitResult | null): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry) return false;
    entry.settle(result);
    return true;
  }

  /** Release every waiter with null (shutdown). */
  cancelAll(): void {
    for (const entry of [...this.pending.values()]) entry.settle(null);
  }
}
