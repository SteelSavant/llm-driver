import type { AuditLogger } from '../audit-log.js';

/** Audit action recorded for every detach (requested via REST or automatic). */
export const SESSION_DETACH_AUDIT = 'session.detach';

export interface AttachViewersOptions {
  /** Grace period before an unwatched attach is detached. */
  graceMs?: number;
  /** Called once the grace elapses with the session still attached and unwatched. */
  detach: (sessionId: string) => void;
  log?: (msg: string, sessionId: string) => void;
  /** When set, the automatic last-viewer detach is audited (actor 'hub', reason last_viewer). */
  audit?: Pick<AuditLogger, 'append'>;
}

/**
 * Tracks which dashboard clients watch each attached session and detaches the
 * attach only after the last viewer has been gone for the grace period.
 */
export class AttachViewers {
  private readonly graceMs: number;
  private readonly detachFn: (sessionId: string) => void;
  private readonly log?: (msg: string, sessionId: string) => void;
  private readonly audit?: Pick<AuditLogger, 'append'>;
  private readonly viewers = new Map<string, Set<object>>();
  private readonly attached = new Set<string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(opts: AttachViewersOptions) {
    this.graceMs = opts.graceMs ?? 5000;
    this.detachFn = opts.detach;
    this.log = opts.log;
    this.audit = opts.audit;
  }

  markAttached(sessionId: string): void {
    this.attached.add(sessionId);
    this.evaluate(sessionId);
  }

  markDetached(sessionId: string): void {
    this.attached.delete(sessionId);
    this.clearTimer(sessionId);
  }

  viewerJoined(client: object, sessionId: string): void {
    let set = this.viewers.get(sessionId);
    if (!set) {
      set = new Set();
      this.viewers.set(sessionId, set);
    }
    set.add(client);
    this.clearTimer(sessionId);
  }

  viewerLeft(client: object, sessionId: string): void {
    const set = this.viewers.get(sessionId);
    if (!set || !set.delete(client)) return;
    if (set.size === 0) this.viewers.delete(sessionId);
    this.evaluate(sessionId);
  }

  clientGone(client: object): void {
    for (const sessionId of [...this.viewers.keys()]) this.viewerLeft(client, sessionId);
  }

  viewerCount(sessionId: string): number {
    return this.viewers.get(sessionId)?.size ?? 0;
  }

  dispose(): void {
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.viewers.clear();
    this.attached.clear();
  }

  private evaluate(sessionId: string): void {
    if (!this.attached.has(sessionId) || this.viewerCount(sessionId) > 0) return;
    if (this.timers.has(sessionId)) return;
    this.timers.set(
      sessionId,
      setTimeout(() => {
        this.timers.delete(sessionId);
        if (!this.attached.has(sessionId) || this.viewerCount(sessionId) > 0) return;
        this.log?.('last viewer left, detaching', sessionId);
        this.audit?.append({
          action: SESSION_DETACH_AUDIT,
          entityType: 'session',
          entityId: sessionId,
          actor: 'hub',
          details: { reason: 'last_viewer' },
        });
        this.detachFn(sessionId);
      }, this.graceMs),
    );
  }

  private clearTimer(sessionId: string): void {
    const t = this.timers.get(sessionId);
    if (t) {
      clearTimeout(t);
      this.timers.delete(sessionId);
    }
  }
}
