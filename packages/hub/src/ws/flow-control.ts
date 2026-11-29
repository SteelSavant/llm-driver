import type { HubSessionFlowMessage } from '@chq/shared';

/** Builds the hub->agent flow-control message for a session. */
export function flowMessage(sessionId: string, paused: boolean): HubSessionFlowMessage {
  return { type: 'hub:session:flow', sessionId, paused };
}

interface ClientCounter {
  unacked: number;
  /** True once the client has sent at least one ACK for this session. */
  capable: boolean;
}

export interface OutputFlowControlOptions {
  high?: number;
  low?: number;
  send: (sessionId: string, paused: boolean) => void;
}

/**
 * Tracks unacked output per (client, session) and tells the agent to pause above a
 * high watermark and resume below a low watermark.
 *
 * Unit of "bytes": JavaScript string length of each chunk's `data` (summed over
 * `msg.chunks`), the same unit dashboards ACK.
 *
 * Only ACK-capable clients (those that have ACKed at least once for the session)
 * count toward the pause decision, so old dashboards never stall the agent. A
 * client's counter is reset to 0 on its first ACK; earlier `sent` bytes are not
 * credited because the client was not ACKing then.
 */
export class OutputFlowControl {
  private readonly high: number;
  private readonly low: number;
  private readonly send: (sessionId: string, paused: boolean) => void;
  private readonly sessions = new Map<string, Map<object, ClientCounter>>();
  private readonly paused = new Set<string>();

  constructor(opts: OutputFlowControlOptions) {
    this.high = opts.high ?? 512 * 1024;
    this.low = opts.low ?? 128 * 1024;
    this.send = opts.send;
  }

  /** Records `bytes` delivered to `client` for `sessionId`. */
  sent(client: object, sessionId: string, bytes: number): void {
    this.counter(client, sessionId).unacked += bytes;
    this.evaluate(sessionId);
  }

  /** Records an ACK of `bytes`; marks the client ACK-capable. Floors at 0. */
  acked(client: object, sessionId: string, bytes: number): void {
    const c = this.counter(client, sessionId);
    if (!c.capable) {
      c.capable = true;
      c.unacked = 0;
    } else {
      c.unacked = Math.max(0, c.unacked - bytes);
    }
    this.evaluate(sessionId);
  }

  viewerLeft(client: object, sessionId: string): void {
    const m = this.sessions.get(sessionId);
    if (!m?.delete(client)) return;
    this.evaluate(sessionId);
  }

  clientGone(client: object): void {
    for (const sessionId of [...this.sessions.keys()]) this.viewerLeft(client, sessionId);
  }

  dispose(): void {
    this.sessions.clear();
    this.paused.clear();
  }

  private counter(client: object, sessionId: string): ClientCounter {
    let m = this.sessions.get(sessionId);
    if (!m) {
      m = new Map();
      this.sessions.set(sessionId, m);
    }
    let c = m.get(client);
    if (!c) {
      c = { unacked: 0, capable: false };
      m.set(client, c);
    }
    return c;
  }

  private evaluate(sessionId: string): void {
    const m = this.sessions.get(sessionId);
    let max = 0;
    if (m) {
      for (const c of m.values()) if (c.capable && c.unacked > max) max = c.unacked;
      if (m.size === 0) this.sessions.delete(sessionId);
    }
    const isPaused = this.paused.has(sessionId);
    if (!isPaused && max > this.high) {
      this.paused.add(sessionId);
      this.send(sessionId, true);
    } else if (isPaused && max < this.low) {
      this.paused.delete(sessionId);
      this.send(sessionId, false);
    }
  }
}
