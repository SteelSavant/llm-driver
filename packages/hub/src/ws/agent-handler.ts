import { EventEmitter } from 'node:events';
import type { WebSocket } from 'ws';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { agentToHubSchema, type AuthStatus, type HubToAgentMessage } from '@chq/shared';
import type { DAL } from '../dal.js';
import { appendRecordingChunks } from '../recordings.js';
import type { AttentionEngine } from '../attention/engine.js';
import type { ContainerOrchestrator } from '../container-orchestrator.js';

const PING_INTERVAL_MS = 30000;

export class AgentHandler {
  private agents = new Map<string, WebSocket>();
  private offlineTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly dal: DAL;
  private readonly db: Database.Database;
  private readonly app: FastifyInstance;
  private readonly recordingsPath: string;
  /** Emits 'bg' with agent:bg:* messages (T-012 awaits agent:bg:started by requestId). */
  readonly bgEvents = new EventEmitter();
  private dashboardBroadcast: ((msg: unknown) => void) | null = null;
  private subscriberBroadcast:
    | ((resource: string, id: string | undefined, msg: unknown) => void)
    | null = null;
  private orchestrator: ContainerOrchestrator | null = null;
  private attentionEngine: AttentionEngine | null = null;
  /** Last `state|waitingFor` fed to the engine per session, so unchanged snapshots do not re-broadcast. */
  private agentViewSignatures = new Map<string, string>();
  /** Consecutive empty snapshots per machine; one empty snapshot must not end every session. */
  private emptySnapshots = new Map<string, number>();

  constructor(app: FastifyInstance, dal: DAL, db: Database.Database, recordingsPath: string) {
    this.app = app;
    this.dal = dal;
    this.db = db;
    this.recordingsPath = recordingsPath;
  }

  setOrchestrator(orchestrator: ContainerOrchestrator): void {
    this.orchestrator = orchestrator;
  }

  setAttentionEngine(engine: AttentionEngine): void {
    this.attentionEngine = engine;
  }

  setDashboardBroadcast(fn: (msg: unknown) => void): void {
    this.dashboardBroadcast = fn;
  }

  setSubscriberBroadcast(
    fn: (resource: string, id: string | undefined, msg: unknown) => void,
  ): void {
    this.subscriberBroadcast = fn;
  }

  handleConnection(socket: WebSocket): void {
    let machineId: string | null = null;

    // Liveness: ping every interval; a socket that never answered the previous ping is dead.
    let alive = true;
    socket.on('pong', () => {
      alive = true;
    });
    const pingTimer = setInterval(() => {
      if (!alive) {
        socket.terminate();
        return;
      }
      alive = false;
      socket.ping();
    }, PING_INTERVAL_MS);

    socket.on('message', (raw) => {
      try {
        const data = JSON.parse(raw.toString()) as unknown;
        const msg = agentToHubSchema.parse(data);

        switch (msg.type) {
          case 'agent:register':
            machineId = msg.machineId;
            this.handleRegister(socket, msg);
            break;
          case 'agent:heartbeat':
            this.handleHeartbeat(msg);
            break;
          case 'agent:auth:status':
            this.handleAuthStatus(msg);
            break;
          case 'agent:session:started':
            this.handleSessionStarted(msg);
            break;
          case 'agent:session:output':
            this.handleSessionOutput(msg);
            break;
          case 'agent:session:facts':
            this.handleSessionFacts(machineId, msg);
            break;
          case 'agent:session:ended':
            this.handleSessionEnded(msg);
            break;
          case 'agent:recording:upload':
            this.handleRecordingUpload(msg);
            break;
          case 'agent:queue:updated':
            this.app.log.debug({ machineId: msg.machineId }, 'Queue update received');
            this.broadcastToDashboard({
              type: 'queue:updated',
              machineId: msg.machineId,
              queue: msg.queue,
            });
            break;
          // CAP-056 / story 016-008: workspace lifecycle messages.
          // Persist the state transition + mark idle_since so the TTL
          // sweeper (016-001) can eventually clean up, and fan out to
          // the dashboard so the workspace view updates live.
          case 'agent:workspace:ready':
            this.handleWorkspaceReady(msg);
            break;
          case 'agent:workspace:error':
            this.handleWorkspaceError(msg);
            break;
          // E007: container sandbox lifecycle handlers.
          case 'agent:container:created':
            this.handleContainerCreated(msg);
            break;
          case 'agent:container:started':
            this.handleContainerStarted(msg);
            break;
          case 'agent:container:stdout':
            this.handleContainerStdout(msg);
            break;
          case 'agent:container:exited':
            this.handleContainerExited(msg);
            break;
          case 'agent:container:stats':
            this.handleContainerStats(msg);
            break;
          case 'agent:container:error':
            this.handleContainerError(msg);
            break;
          case 'agent:bgsessions':
            this.handleBgSessions(msg);
            break;
          case 'agent:bg:started':
          case 'agent:bg:attached':
          case 'agent:bg:detached':
          case 'agent:bg:error':
          case 'agent:bg:replied':
          case 'agent:driven:started':
          case 'agent:driven:error':
          case 'agent:session:transcript':
          case 'agent:session:rehosted':
            this.app.log.info({ ...msg }, 'Agent-view event');
            this.bgEvents.emit('bg', msg);
            break;
          default:
            // Approval messages are members of the discriminated union
            // (HI-01 fix) but their handlers land in E002 (approvals).
            // Log and drop so unhandled-but-valid messages are observable.
            this.app.log.debug({ type: (msg as { type: string }).type }, 'Unhandled agent message');
            break;
        }
      } catch (err) {
        this.app.log.warn({ err }, 'Failed to parse agent message');
      }
    });

    socket.on('close', () => {
      clearInterval(pingTimer);
      if (machineId) {
        // A newer socket may have re-registered this machine; only evict our own.
        if (this.agents.get(machineId) !== socket) return;
        this.agents.delete(machineId);

        // If this was a spawned container agent, mark it stopped immediately.
        this.orchestrator?.markStopped(machineId);

        // Mark offline after 60s timeout
        const timer = setTimeout(() => {
          this.dal.updateMachineStatus(machineId!, 'offline', Math.floor(Date.now() / 1000));
          this.offlineTimers.delete(machineId!);
          const offlineMachine = this.dal.getMachine(machineId!);
          if (offlineMachine) {
            this.broadcastToDashboard({ type: 'machine:updated', machine: offlineMachine });
          }
          this.app.log.info({ machineId }, 'Agent marked offline');
        }, 60000);
        this.offlineTimers.set(machineId, timer);
        this.app.log.info({ machineId }, 'Agent disconnected, offline timer started');
      }
    });
  }

  sendToAgent(machineId: string, msg: HubToAgentMessage): boolean {
    const agent = this.agents.get(machineId);
    if (!agent) return false;
    agent.send(JSON.stringify(msg));
    return true;
  }

  getConnectedAgentIds(): string[] {
    return [...this.agents.keys()];
  }

  private handleRegister(
    socket: WebSocket,
    msg: {
      machineId: string;
      version: string;
      maxSessions: number;
      os: string;
      authUnsafe?: boolean;
    },
  ): void {
    if (msg.authUnsafe === true) {
      this.app.log.error(
        { machineId: msg.machineId },
        'Machine registered as auth_unsafe: claude settings allow paid auth',
      );
    }

    // Clear any pending offline timer
    const timer = this.offlineTimers.get(msg.machineId);
    if (timer) {
      clearTimeout(timer);
      this.offlineTimers.delete(msg.machineId);
    }

    this.agents.set(msg.machineId, socket);

    this.dal.upsertMachine({
      id: msg.machineId,
      lastSeen: Math.floor(Date.now() / 1000),
      status: 'online',
      maxSessions: msg.maxSessions,
      meta: JSON.stringify({ version: msg.version, os: msg.os, arch: process.arch }),
    });

    if (msg.authUnsafe !== undefined) this.dal.setMachineAuthUnsafe(msg.machineId, msg.authUnsafe);

    const registeredMachine = this.dal.getMachine(msg.machineId);
    if (registeredMachine) {
      this.broadcastToDashboard({ type: 'machine:updated', machine: registeredMachine });
    }

    // If this machine ID corresponds to a spawned container agent, promote it to running.
    this.orchestrator?.markRunning(msg.machineId);

    this.app.log.info({ machineId: msg.machineId, version: msg.version }, 'Agent registered');
  }

  private handleAuthStatus(msg: {
    machineId: string;
    authStatus: AuthStatus;
    authUnsafe: boolean;
    checkedAt: number;
  }): void {
    this.dal.updateMachineAuth(msg.machineId, {
      status: msg.authStatus,
      unsafe: msg.authUnsafe,
      checkedAt: msg.checkedAt,
    });
    if (msg.authStatus !== 'subscription' || msg.authUnsafe) {
      this.app.log.error(
        { machineId: msg.machineId, authStatus: msg.authStatus, authUnsafe: msg.authUnsafe },
        'Machine failed the subscription auth check',
      );
    }
    const machine = this.dal.getMachine(msg.machineId);
    if (machine) this.broadcastToDashboard({ type: 'machine:updated', machine });
  }

  private handleHeartbeat(msg: {
    machineId: string;
    activeSessions: number;
    cpuPercent: number;
    memPercent: number;
  }): void {
    this.dal.updateMachineHeartbeat(
      msg.machineId,
      Math.floor(Date.now() / 1000),
      JSON.stringify({
        cpuPercent: msg.cpuPercent,
        memPercent: msg.memPercent,
        activeSessions: msg.activeSessions,
      }),
    );
    // CAP-075 (story 012-005): persist heartbeat into the
    // machine_health_history time series so the dashboard sparklines
    // and the workforce scheduler have real data to read.
    this.app.recordHealthData(
      msg.machineId,
      msg.cpuPercent,
      msg.memPercent,
      null,
      msg.activeSessions,
    );
  }

  private handleBgSessions(msg: {
    machineId: string;
    sessions: Parameters<DAL['applyAgentViewSnapshot']>[1];
  }): void {
    if (msg.sessions.length === 0) {
      const empties = (this.emptySnapshots.get(msg.machineId) ?? 0) + 1;
      this.emptySnapshots.set(msg.machineId, empties);
      if (empties < 2) return;
    } else {
      this.emptySnapshots.delete(msg.machineId);
    }
    const { changedIds, upserted, ended } = this.dal.applyAgentViewSnapshot(
      msg.machineId,
      msg.sessions,
    );
    this.syncAttention(msg.sessions, changedIds);
    if (changedIds.length === 0) return;
    this.app.log.debug(
      { machineId: msg.machineId, upserted, ended },
      'Agent-view snapshot applied',
    );
    for (const id of changedIds.slice(0, 50)) {
      const session = this.dal.getSession(id);
      if (session) this.broadcastToDashboard({ type: 'session:updated', session });
    }
  }

  /** Feed agent-view `state` / `waitingFor` to the attention engine; ended sessions resolve their items. */
  private syncAttention(
    sessions: Parameters<DAL['applyAgentViewSnapshot']>[1],
    changedIds: string[],
  ): void {
    const engine = this.attentionEngine;
    if (!engine) return;
    const present = new Set(sessions.map((s) => s.sessionId));
    for (const s of sessions) {
      if (s.state === undefined && !s.waitingFor) continue;
      const signature = `${s.state ?? ''}|${s.waitingFor ?? ''}`;
      if (this.agentViewSignatures.get(s.sessionId) === signature) continue;
      this.agentViewSignatures.set(s.sessionId, signature);
      engine.apply({
        sessionId: s.sessionId,
        event: { kind: 'agent_view', state: s.state, waitingFor: s.waitingFor },
      });
    }
    for (const id of changedIds) {
      if (present.has(id)) continue;
      this.agentViewSignatures.delete(id);
      engine.apply({ sessionId: id, event: { kind: 'session_end' } });
    }
  }

  private handleSessionStarted(msg: {
    sessionId: string;
    machineId: string;
    prompt: string;
    cwd: string;
    pid: number;
  }): void {
    this.dal.updateSession(msg.sessionId, {
      status: 'running',
      pid: msg.pid,
      startedAt: Math.floor(Date.now() / 1000),
      recordingPath: `${msg.sessionId}.jsonl`,
    });

    const session = this.dal.getSession(msg.sessionId);
    this.broadcastToDashboard({ type: 'session:updated', session });
    this.app.log.info({ sessionId: msg.sessionId, pid: msg.pid }, 'Session started');
  }

  private handleSessionFacts(
    machineId: string | null,
    msg: {
      sessionId: string;
      branch?: string | null | undefined;
      headSha?: string | null | undefined;
      diff?: { filesChanged: number; insertions: number; deletions: number } | null | undefined;
    },
  ): void {
    const existing = this.dal.getSession(msg.sessionId);
    if (!existing || !machineId || existing.machine_id !== machineId) {
      this.app.log.debug(
        { sessionId: msg.sessionId },
        'Ignoring session facts for unknown or foreign session',
      );
      return;
    }
    this.dal.updateSessionFacts(msg.sessionId, {
      ...(msg.branch ? { branch: msg.branch } : {}),
      ...(msg.headSha ? { headSha: msg.headSha } : {}),
      ...(msg.diff ? { diff: msg.diff } : {}),
    });
    const session = this.dal.getSession(msg.sessionId);
    this.broadcastToDashboard({ type: 'session:updated', session });
  }

  private handleSessionOutput(msg: {
    sessionId: string;
    chunks: Array<{ ts: number; data: string }>;
  }): void {
    this.dal.updateSession(msg.sessionId, {
      lastActivityAt: Math.floor(Date.now() / 1000),
    });

    // Only dashboards subscribed to this session (or session:*) get raw output
    this.broadcastToSubscribers('session', msg.sessionId, {
      type: 'session:output',
      sessionId: msg.sessionId,
      chunks: msg.chunks,
    });
  }

  private handleSessionEnded(msg: {
    sessionId: string;
    exitCode: number;
    claudeSessionId: string | null;
  }): void {
    this.dal.updateSession(msg.sessionId, {
      status: msg.exitCode === 0 ? 'completed' : 'failed',
      exitCode: msg.exitCode,
      claudeSessionId: msg.claudeSessionId ?? undefined,
      endedAt: Math.floor(Date.now() / 1000),
    });

    const session = this.dal.getSession(msg.sessionId);
    this.broadcastToDashboard({ type: 'session:updated', session });
    this.app.log.info({ sessionId: msg.sessionId, exitCode: msg.exitCode }, 'Session ended');
  }

  private handleRecordingUpload(msg: {
    sessionId: string;
    chunks: Array<{ ts: number; data: string }>;
    final: boolean;
  }): void {
    appendRecordingChunks(this.recordingsPath, msg.sessionId, msg.chunks);

    if (msg.final) {
      this.app.log.info({ sessionId: msg.sessionId }, 'Recording finalized');
    }
  }

  // CAP-056 / story 016-008: workspace lifecycle handlers.
  private handleWorkspaceReady(msg: {
    workspaceId: string;
    path: string;
    branch: string;
    diskUsageBytes: number;
  }): void {
    const now = Math.floor(Date.now() / 1000);
    this.db
      .prepare(
        `UPDATE workspaces
         SET status = 'ready', path = ?, branch = ?, disk_usage_bytes = ?,
             last_used_at = ?, idle_since = ?
         WHERE id = ?`,
      )
      .run(msg.path, msg.branch, msg.diskUsageBytes, now, now, msg.workspaceId);
    // Dashboard subscribers filter by type via onAnyMessage.
    this.broadcastToDashboard({
      type: 'workspace:updated',
      workspaceId: msg.workspaceId,
      status: 'ready',
      path: msg.path,
      branch: msg.branch,
      diskUsageBytes: msg.diskUsageBytes,
    });
    this.app.log.info({ workspaceId: msg.workspaceId, path: msg.path }, 'Workspace ready');
  }

  private handleWorkspaceError(msg: { workspaceId: string; error: string; phase: string }): void {
    this.db.prepare("UPDATE workspaces SET status = 'cleanup' WHERE id = ?").run(msg.workspaceId);
    this.broadcastToDashboard({
      type: 'workspace:updated',
      workspaceId: msg.workspaceId,
      status: 'error',
      error: msg.error,
      phase: msg.phase,
    });
    this.app.log.warn(
      { workspaceId: msg.workspaceId, error: msg.error, phase: msg.phase },
      'Workspace error',
    );
  }

  // ── E007: Container sandbox lifecycle handlers ───────────────────────────

  private handleContainerCreated(msg: { jobId: string; containerId: string }): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'preparing' WHERE id = ? AND status IN ('pending', 'provisioning')",
      )
      .run(msg.jobId);
    this.app.log.info({ jobId: msg.jobId, containerId: msg.containerId }, 'Container created');
  }

  private handleContainerStarted(msg: { jobId: string; containerId: string }): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'running', started_at = unixepoch() WHERE id = ? AND status NOT IN ('completed', 'failed', 'cancelled')",
      )
      .run(msg.jobId);

    this.broadcastToDashboard({
      type: 'job:updated',
      jobId: msg.jobId,
      status: 'running',
      containerId: msg.containerId,
    });
    this.app.log.info({ jobId: msg.jobId, containerId: msg.containerId }, 'Container started');
  }

  private handleContainerStdout(msg: { containerId: string; data: string }): void {
    // Forward output to dashboard so live streaming works for container jobs.
    // We use the containerId as the stream identifier so the dashboard can
    // subscribe to it independently of session IDs.
    this.broadcastToDashboard({
      type: 'container:output',
      containerId: msg.containerId,
      data: msg.data,
    });
  }

  private handleContainerExited(msg: {
    jobId: string;
    containerId: string;
    exitCode: number;
    commitHash: string | null;
    filesChanged: number;
    branch: string;
  }): void {
    const finalStatus = msg.exitCode === 0 ? 'completed' : 'failed';

    this.db
      .prepare(
        `UPDATE jobs
         SET status = ?, ended_at = unixepoch(),
             files_changed = ?, branch_created = ?
         WHERE id = ?`,
      )
      .run(finalStatus, msg.filesChanged, msg.branch, msg.jobId);

    this.broadcastToDashboard({
      type: 'job:updated',
      jobId: msg.jobId,
      status: finalStatus,
      containerId: msg.containerId,
      exitCode: msg.exitCode,
      commitHash: msg.commitHash,
      filesChanged: msg.filesChanged,
      branch: msg.branch,
    });

    this.app.log.info(
      {
        jobId: msg.jobId,
        containerId: msg.containerId,
        exitCode: msg.exitCode,
        status: finalStatus,
      },
      'Container exited',
    );
  }

  private handleContainerStats(msg: {
    containerId: string;
    cpuPercent: number;
    memoryMB: number;
    pids: number;
  }): void {
    // Forward stats to dashboard for live monitoring — no DB persistence needed
    this.broadcastToDashboard({
      type: 'container:stats',
      containerId: msg.containerId,
      cpuPercent: msg.cpuPercent,
      memoryMB: msg.memoryMB,
      pids: msg.pids,
    });
  }

  private handleContainerError(msg: {
    jobId: string;
    containerId?: string | undefined;
    error: string;
    phase: string;
  }): void {
    this.db
      .prepare(
        "UPDATE jobs SET status = 'failed', ended_at = unixepoch(), error_message = ? WHERE id = ?",
      )
      .run(`Container error in phase '${msg.phase}': ${msg.error}`, msg.jobId);

    this.broadcastToDashboard({
      type: 'job:updated',
      jobId: msg.jobId,
      status: 'failed',
      containerId: msg.containerId,
      error: msg.error,
      phase: msg.phase,
    });

    this.app.log.error(
      { jobId: msg.jobId, containerId: msg.containerId, error: msg.error, phase: msg.phase },
      'Container error',
    );
  }

  private broadcastToSubscribers(resource: string, id: string | undefined, msg: unknown): void {
    this.subscriberBroadcast?.(resource, id, msg);
  }

  private broadcastToDashboard(msg: unknown): void {
    this.dashboardBroadcast?.(msg);
  }

  dispose(): void {
    for (const timer of this.offlineTimers.values()) {
      clearTimeout(timer);
    }
    this.offlineTimers.clear();
  }
}
