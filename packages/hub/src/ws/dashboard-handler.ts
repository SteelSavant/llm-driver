import type { WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import { dashboardToHubSchema, type HubToAgentMessage, type SessionResizeMessage } from '@chq/shared';
import type { DAL } from '../dal.js';
import { AttachViewers } from './attach-viewers.js';
import type { AuditLogger } from '../audit-log.js';
import { OutputFlowControl, flowMessage } from './flow-control.js';


/** Close a dashboard socket whose send buffer exceeds this many bytes. */
const MAX_BUFFERED_BYTES = 8 * 1024 * 1024;

interface ConnectedDashboard {
  socket: WebSocket;
  subscriptions: Set<string>; // "session:*" or "session:abc123"
}

/** Sum of chunk `data` string lengths for a session:output message, else null. */
function sessionOutputBytes(msg: unknown): number | null {
  if (typeof msg !== 'object' || msg === null) return null;
  const m = msg as { type?: unknown; chunks?: unknown };
  if (m.type !== 'session:output' || !Array.isArray(m.chunks)) return null;
  let n = 0;
  for (const c of m.chunks as Array<{ data?: unknown }>) {
    if (typeof c?.data === 'string') n += c.data.length;
  }
  return n;
}

export class DashboardHandler {
  private clients = new Set<ConnectedDashboard>();
  private readonly dal: DAL;
  /** Dashboard whose resizes are honoured per session; others are dropped. */
  private readonly sizeOwner = new Map<string, ConnectedDashboard>();
  /** Per session, the dashboards that declared themselves read-only; their input/resizes are dropped. */
  private readonly readonlyViewers = new Map<string, Set<ConnectedDashboard>>();
  private readonly app: FastifyInstance;

  private sendToAgent: ((machineId: string, msg: HubToAgentMessage) => boolean) | null = null;

  /** Detaches an agent attach once its last session viewer has left. */
  readonly attachViewers: AttachViewers;

  /** Pauses the agent when slow dashboards fall too far behind on output. */
  readonly flow: OutputFlowControl;

  constructor(app: FastifyInstance, dal: DAL, audit?: Pick<AuditLogger, 'append'>) {
    this.app = app;
    this.dal = dal;
    this.attachViewers = new AttachViewers({
      detach: (sessionId) => {
        const session = this.dal.getSession(sessionId);
        if (!session || !this.sendToAgent) return;
        this.sendToAgent(session.machine_id, { type: 'hub:bg:detach', sessionId });
      },
      log: (msg, sessionId) => this.app.log.info({ sessionId }, msg),
      audit,
    });
    this.flow = new OutputFlowControl({
      send: (sessionId, paused) => {
        const session = this.dal.getSession(sessionId);
        if (!session || !this.sendToAgent) return;
        this.sendToAgent(session.machine_id, flowMessage(sessionId, paused));
      },
    });
  }

  setAgentSender(fn: (machineId: string, msg: HubToAgentMessage) => boolean): void {
    this.sendToAgent = fn;
  }

  handleConnection(socket: WebSocket): void {
    const client: ConnectedDashboard = {
      socket,
      subscriptions: new Set(),
    };
    this.clients.add(client);
    this.app.log.info('Dashboard client connected');

    socket.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as unknown;
        const msg = dashboardToHubSchema.parse(data);

        switch (msg.type) {
          case 'subscribe':
            this.handleSubscribe(client, msg);
            break;
          case 'unsubscribe':
            this.handleUnsubscribe(client, msg);
            break;
          case 'session:resize':
            this.handleResize(client, msg);
            break;
          case 'session:input':
            this.handleInput(client, msg);
            break;
          case 'session:viewer-mode':
            this.handleViewerMode(client, msg);
            break;
          case 'session:ack':
            this.flow.acked(client, msg.sessionId, msg.bytes);
            break;
        }
      } catch (err) {
        this.app.log.warn({ err }, 'Failed to parse dashboard message');
      }
    });

    socket.on('close', () => {
      this.clients.delete(client);
      this.attachViewers.clientGone(client);
      this.flow.clientGone(client);
      this.releaseSizeOwner(client);
      this.clearReadonly(client);
      this.app.log.info('Dashboard client disconnected');
    });
  }

  broadcast(msg: unknown): void {
    const data = JSON.stringify(msg);
    for (const client of this.clients) {
      if (client.socket.readyState === 1) {
        client.socket.send(data);
      }
    }
  }

  broadcastToSubscribers(resource: string, id: string | undefined, msg: unknown): void {
    const data = JSON.stringify(msg);
    const outputBytes = resource === 'session' && id ? sessionOutputBytes(msg) : null;
    const wildcardKey = `${resource}:*`;
    const specificKey = id ? `${resource}:${id}` : null;

    for (const client of this.clients) {
      if (client.socket.readyState !== 1) continue;

      const isSubscribed =
        client.subscriptions.has(wildcardKey) ||
        (specificKey && client.subscriptions.has(specificKey));

      if (isSubscribed) {
        if ((client.socket.bufferedAmount ?? 0) > MAX_BUFFERED_BYTES) {
          this.app.log.warn({ sessionId: id }, 'Closing slow dashboard consumer');
          client.socket.close(1013, 'slow consumer');
          continue;
        }
        client.socket.send(data);
        if (outputBytes !== null && id) this.flow.sent(client, id, outputBytes);
      }
    }
  }

  /**
   * Forward keystrokes to the agent. Drops input from viewers that declared read-only
   * (`session:viewer-mode`), and for view-only (non-attachable) or non-running sessions.
   */
  private handleInput(client: ConnectedDashboard, msg: { sessionId: string; input: string }): void {
    const subscribed =
      client.subscriptions.has(`session:${msg.sessionId}`) || client.subscriptions.has('session:*');
    if (!subscribed || !this.sendToAgent) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Dropped session:input (not subscribed)');
      return;
    }
    if (this.readonlyViewers.get(msg.sessionId)?.has(client)) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Dropped session:input (read-only viewer)');
      return;
    }
    const session = this.dal.getSession(msg.sessionId);
    const controllable = session
      ? session.source === 'agent_view'
        ? session.attachable !== false
        : session.status === 'running'
      : false;
    if (!session || !controllable) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Dropped session:input (not controllable)');
      return;
    }
    this.sendToAgent(session.machine_id, {
      type: 'hub:session:input',
      sessionId: msg.sessionId,
      input: msg.input,
    });
  }

  private handleResize(client: ConnectedDashboard, msg: SessionResizeMessage): void {
    const subscribed =
      client.subscriptions.has(`session:${msg.sessionId}`) || client.subscriptions.has('session:*');
    if (!subscribed || !this.sendToAgent) return;
    if (this.readonlyViewers.get(msg.sessionId)?.has(client)) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Dropped resize from read-only viewer');
      return;
    }
    const session = this.dal.getSession(msg.sessionId);
    if (!session) return;
    const owner = this.sizeOwner.get(msg.sessionId);
    if (!owner || msg.claim === true) this.sizeOwner.set(msg.sessionId, client);
    else if (owner !== client) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Dropped resize from non-owner dashboard');
      return;
    }
    const cols = Math.min(400, Math.max(20, msg.cols));
    const rows = Math.min(200, Math.max(5, msg.rows));
    this.sendToAgent(session.machine_id, {
      type: 'hub:session:resize',
      sessionId: msg.sessionId,
      cols,
      rows,
    });
  }

  private handleViewerMode(
    client: ConnectedDashboard,
    msg: { sessionId: string; readonly: boolean },
  ): void {
    const subscribed =
      client.subscriptions.has(`session:${msg.sessionId}`) || client.subscriptions.has('session:*');
    if (!subscribed) {
      this.app.log.debug({ sessionId: msg.sessionId }, 'Ignored session:viewer-mode (not subscribed)');
      return;
    }
    if (msg.readonly) {
      let set = this.readonlyViewers.get(msg.sessionId);
      if (!set) this.readonlyViewers.set(msg.sessionId, (set = new Set()));
      set.add(client);
    } else {
      this.removeReadonly(client, msg.sessionId);
    }
  }

  private removeReadonly(client: ConnectedDashboard, sessionId: string): void {
    const set = this.readonlyViewers.get(sessionId);
    if (!set) return;
    set.delete(client);
    if (set.size === 0) this.readonlyViewers.delete(sessionId);
  }

  /** Forgets every read-only mark of a client (disconnect). */
  private clearReadonly(client: ConnectedDashboard): void {
    for (const sessionId of [...this.readonlyViewers.keys()]) this.removeReadonly(client, sessionId);
  }

  private handleSubscribe(
    client: ConnectedDashboard,
    msg: { resource: string; id?: string },
  ): void {
    const key = msg.id ? `${msg.resource}:${msg.id}` : `${msg.resource}:*`;
    client.subscriptions.add(key);
    if (msg.resource === 'session' && msg.id) this.attachViewers.viewerJoined(client, msg.id);

    // Send initial state
    this.sendInitialState(client, msg.resource, msg.id);
  }

  private handleUnsubscribe(
    client: ConnectedDashboard,
    msg: { resource: string; id?: string },
  ): void {
    const key = msg.id ? `${msg.resource}:${msg.id}` : `${msg.resource}:*`;
    client.subscriptions.delete(key);
    if (msg.resource === 'session' && msg.id) this.attachViewers.viewerLeft(client, msg.id);
    if (msg.resource === 'session' && msg.id) this.flow.viewerLeft(client, msg.id);
    if (msg.resource === 'session' && msg.id) this.removeReadonly(client, msg.id);
    this.releaseSizeOwner(client);
  }

  /** Clears sizes owned by a client that is no longer subscribed to the session. */
  private releaseSizeOwner(client: ConnectedDashboard): void {
    for (const [sessionId, owner] of this.sizeOwner) {
      if (owner !== client) continue;
      const subscribed =
        client.subscriptions.has(`session:${sessionId}`) || client.subscriptions.has('session:*');
      if (!subscribed || !this.clients.has(client)) this.sizeOwner.delete(sessionId);
    }
  }

  private sendInitialState(client: ConnectedDashboard, resource: string, id?: string): void {
    if (client.socket.readyState !== 1) return;
    switch (resource) {
      case 'session':
        if (id) {
          const session = this.dal.getSession(id);
          if (session) {
            client.socket.send(JSON.stringify({ type: 'session:updated', session }));
          }
        } else {
          for (const session of this.dal.listSessions({})) {
            client.socket.send(JSON.stringify({ type: 'session:updated', session }));
          }
        }
        break;
      case 'machine':
        if (id) {
          const machine = this.dal.getMachine(id);
          if (machine) {
            client.socket.send(JSON.stringify({ type: 'machine:updated', machine }));
          }
        } else {
          for (const machine of this.dal.listMachines()) {
            client.socket.send(JSON.stringify({ type: 'machine:updated', machine }));
          }
        }
        break;
      case 'queue':
        if (id) {
          const tasks = this.dal.listQueueTasks(id);
          client.socket.send(JSON.stringify({ type: 'queue:updated', machineId: id, queue: tasks }));
        }
        break;
    }
  }

  dispose(): void {
    for (const client of this.clients) {
      client.socket.terminate();
    }
    this.clients.clear();
    this.sizeOwner.clear();
    this.readonlyViewers.clear();
    this.attachViewers.dispose();
    this.flow.dispose();
  }
}
