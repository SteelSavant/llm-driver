import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { type AgentConfig, type HubToAgentMessage, type AgentViewSessionInfo } from '@chq/shared';
import { PtyPool } from './pty-pool.js';
import { AttachPool, isWithinRoot, type AttachOptions, type DetachReason } from './attach-pool.js';
import {
  listAgentSessions,
  startBackgroundSession,
  stopAgentSession,
  sendFollowUp,
  isEndedAgentSession,
  agentDisplayStatus,
  AgentViewError,
} from './agent-view.js';
import { BgReplier } from './bg-reply.js';
import { defaultDrivenLaunchDeps, launchDrivenSession } from './driven-launch.js';
import {
  listTmuxPanes,
  TMUX_SOCKETS,
  type TmuxSocket,
  findPaneForPid,
  tmuxPaneSessionId,
  tmuxAttachCommand,
  listTmuxClients,
  type TmuxPane,
} from './tmux.js';
import {
  planTmuxAttach,
  fitOwnClient,
  checkPaneRoot,
  readTmuxPanePath,
  PaneRootCache,
} from './tmux-attach.js';
import { rehostSession, defaultRehostDeps } from './rehost.js';
import { readTranscript, type TranscriptMessage } from './transcript.js';
import { WsClient } from './ws-client.js';
import {
  checkClaudeSettings,
  claudeConfigDir,
  claudeSettingsPaths,
  defaultAuthSettingsDeps,
} from './auth-settings-check.js';
import {
  SubscriptionAuthMonitor,
  defaultAuthCliRunner,
  type AuthSnapshot,
} from './subscription-auth.js';
import { readStartFacts, readEndDiff } from './session-facts.js';
import { Recorder } from './recorder.js';
import { getSystemHealth } from './health.js';
import { writeHooksConfig } from './hooks-config.js';
import { ContainerPool } from './container-pool.js';
import { getDefaultSecurityConfig } from './container-security.js';
import {
  ensureRepoCloned,
  createWorktree,
  commitAndPush,
  removeWorktree,
} from './container-worktree.js';
import { runSetupPipeline } from './container-setup.js';
import type { OutputChunk } from '@chq/shared';
import pino from 'pino';

const log = pino({ name: 'chq-agent' });

const BG_SYNC_INTERVAL_MS = 5000;
const BG_LIST_ERROR_MIN_GAP_MS = 60_000;

// Default image for Claude Code containers (can be overridden via env)
const CONTAINER_IMAGE = process.env.CHQ_CONTAINER_IMAGE ?? 'chq-agent:local';
// Base path for cloned repos on this agent machine
const execFileAsync = promisify(execFile);

const REPOS_BASE_PATH =
  process.env.CHQ_REPOS_PATH ?? path.join(process.env.HOME ?? '/tmp', '.chq', 'repos');

// Track per-container metadata needed for post-exit cleanup
interface ContainerMeta {
  jobId: string;
  repoDir: string;
  worktreePath: string;
  branch: string;
  prompt: string;
  statsInterval: ReturnType<typeof setInterval> | null;
}

/** How a live tmux attach client was started. */
export interface TmuxAttachState {
  readonly: boolean;
  socket: string;
  paneId: string;
  sharedSize?: boolean;
}

/**
 * Picks the attach state a reply must describe. An attach that is already live
 * keeps its own state; a requested plan never overwrites it.
 * @param alreadyAttached - the attach pool already holds this session
 * @param existing - state recorded for the live attach (tmux attaches only)
 * @param planned - state for the newly requested attach (tmux attaches only)
 * @returns state to record (undefined for non-tmux) and the mode/sharedSize to report
 */
export function resolveAttachState(
  alreadyAttached: boolean,
  existing: TmuxAttachState | undefined,
  planned: TmuxAttachState | undefined,
): { state: TmuxAttachState | undefined; mode: 'control' | 'readonly'; sharedSize?: boolean } {
  const state = alreadyAttached ? existing : planned;
  return {
    state,
    mode: state?.readonly ? 'readonly' : 'control',
    ...(state?.sharedSize !== undefined ? { sharedSize: state.sharedSize } : {}),
  };
}

export class Daemon {
  private readonly config: AgentConfig;
  private readonly pool: PtyPool;
  private readonly containerPool: ContainerPool;
  private readonly wsClient: WsClient;
  private readonly recorders = new Map<string, Recorder>();
  private readonly sessionMeta = new Map<string, { prompt: string; cwd: string }>();
  /** HEAD sha at session start, keyed by session id (hub-launched and agent-view), for the end-of-session diff. */
  private readonly startShas = new Map<string, string>();
  /** cwd of agent-view sessions already reported, keyed by session id. */
  private readonly bgFactsSeen = new Map<string, string>();
  private readonly containerMeta = new Map<string, ContainerMeta>();
  private readonly attachPool: AttachPool;
  private readonly bgReplier: BgReplier;
  /** sessionId -> tmux pane, refreshed on every bg sync (Claude-in-tmux and terminal panes). */
  private readonly tmuxPanes = new Map<string, { pane: TmuxPane; terminal: boolean }>();
  /** sessionId -> how our attach client was started (tmux attaches only). */
  private readonly paneRootCache = new PaneRootCache(2000);
  private readonly tmuxAttached = new Map<string, TmuxAttachState>();
  private readonly tmuxFirstSeen = new Map<string, number>();
  private bgSyncTimer: ReturnType<typeof setInterval> | null = null;
  private bgSyncInFlight = false;
  private lastListErrorAt = 0;
  private running = false;

  constructor(config: AgentConfig) {
    this.config = config;
    this.pool = new PtyPool(config.maxConcurrentSessions);
    this.containerPool = new ContainerPool();
    this.attachPool = new AttachPool(config.machineId);
    this.bgReplier = new BgReplier({
      // Attach through tmux when the session lives in a pane; the replier knows only the id.
      pool: {
        has: (id) => this.attachPool.has(id),
        attach: (id, opts) => this.attachPool.attach(id, this.withTmuxOverride(id, opts)),
        write: (id, input) => this.attachPool.write(id, input),
        detach: (id) => this.attachPool.detach(id),
        on: (event, listener) => this.attachPool.on(event, listener),
        off: (event, listener) => this.attachPool.off(event, listener),
      },
      attachOpts: () => ({ claudeBinary: this.config.claudeBinary, cwd: this.config.defaultCwd }),
      fallback: (id, text) => this.forkReply(id, text),
    });

    this.wsClient = new WsClient({
      url: config.hubUrl,
      machineId: config.machineId,
      agentToken: process.env.CHQ_AGENT_TOKEN,
      version: '0.1.0',
      maxSessions: config.maxConcurrentSessions,
      os: `${os.platform()}-${os.arch()}`,
      authUnsafe: () => this.authMonitor.latest()?.authUnsafe ?? false,
      onMessage: (msg) => this.handleHubMessage(msg),
    });

    this.authMonitor = new SubscriptionAuthMonitor({
      runCli: defaultAuthCliRunner(this.config.claudeBinary),
      checkSettings: (projectDirs) => {
        const report = checkClaudeSettings(
          claudeSettingsPaths(claudeConfigDir(process.env, os.homedir()), projectDirs),
          defaultAuthSettingsDeps,
        );
        if (report.unsafe) {
          log.error(
            { findings: report.findings },
            'claude settings allow paid auth: machine is auth_unsafe',
          );
        }
        return report.unsafe;
      },
      defaultCwd: this.config.defaultCwd,
      now: () => Date.now(),
      report: (snapshot) => this.sendAuthStatus(snapshot),
      log,
    });
  }

  private readonly authMonitor: SubscriptionAuthMonitor;

  private sendAuthStatus(snapshot: AuthSnapshot): void {
    this.wsClient.send({
      type: 'agent:auth:status',
      machineId: this.config.machineId,
      authStatus: snapshot.status,
      authUnsafe: snapshot.authUnsafe,
      checkedAt: snapshot.checkedAt,
    });
  }

  /**
   * Runs a fresh subscription auth check for a launch and throws SubscriptionAuthError unless it passes.
   * @param projectDir - the project's directory, checked as well as the default one
   */
  assertSubscriptionAuth(projectDir?: string): Promise<void> {
    return this.authMonitor.assertSubscriptionAuth(projectDir);
  }

  async start(): Promise<void> {
    log.info({ machineId: this.config.machineId }, 'Starting agent daemon');
    log.info(
      {
        sockets: this.exposedTmuxSockets(),
        exposeDefaultTmuxSocket: this.config.exposeDefaultTmuxSocket,
      },
      'tmux sockets exposed',
    );

    // Hub rejects agents without x-agent-token (T-003); fail fast instead of reconnect-looping on 401.
    if (!process.env.CHQ_AGENT_TOKEN && process.env.CHQ_INSECURE_DEV !== '1') {
      log.error('CHQ_AGENT_TOKEN is not set (set CHQ_INSECURE_DEV=1 to skip for local dev)');
      process.exit(1);
    }
    // Sessions spawned by the agent inherit the machine id for hook headers
    process.env.CHQ_MACHINE_ID ??= this.config.machineId;

    this.authMonitor.start().catch((err: unknown) => log.error({ err }, 'auth check failed'));

    // Write Claude Code hooks config before spawning any sessions
    writeHooksConfig(this.config.hubUrl, { machineId: this.config.machineId });
    log.info('Wrote Claude Code hooks config');

    // Wire up pool events → WS client
    this.pool.on('session:started', (sessionId: string) => {
      const session = this.pool.get(sessionId);
      if (!session) return;

      const meta = this.sessionMeta.get(sessionId);
      this.wsClient.send({
        type: 'agent:session:started',
        sessionId,
        machineId: this.config.machineId,
        prompt: meta?.prompt ?? '',
        cwd: meta?.cwd ?? '',
        pid: session.pid ?? 0,
      });
      if (meta?.cwd) void this.reportStartFacts(sessionId, meta.cwd);
    });

    this.pool.on('session:output', (sessionId: string, chunks: OutputChunk[]) => {
      this.wsClient.send({
        type: 'agent:session:output',
        sessionId,
        chunks,
      });

      // Forward to recorder
      const recorder = this.recorders.get(sessionId);
      if (recorder) recorder.addChunks(chunks);
    });

    this.pool.on('session:exit', (sessionId: string, exitCode: number) => {
      const session = this.pool.get(sessionId);
      this.wsClient.send({
        type: 'agent:session:ended',
        sessionId,
        exitCode,
        claudeSessionId: session?.claudeSessionId ?? null,
      });
      void this.reportEndFacts(sessionId, this.sessionMeta.get(sessionId)?.cwd);

      // Finalize recorder
      const recorder = this.recorders.get(sessionId);
      if (recorder) {
        recorder.finalize();
        recorder.dispose();
        this.recorders.delete(sessionId);
      }
    });

    // Wire container pool events → WS client
    this.containerPool.on('container:created', (id: string, containerId: string) => {
      const meta = this.containerMeta.get(id);
      if (!meta) return;
      this.wsClient.send({
        type: 'agent:container:created',
        jobId: meta.jobId,
        containerId,
      });
    });

    this.containerPool.on('container:started', (id: string, containerId: string) => {
      const meta = this.containerMeta.get(id);
      if (!meta) return;
      this.wsClient.send({
        type: 'agent:container:started',
        jobId: meta.jobId,
        containerId,
      });

      // Begin periodic stats reporting (every 15 s)
      const interval = setInterval(async () => {
        const stats = await this.containerPool.getStats(id);
        if (!stats) return;
        this.wsClient.send({
          type: 'agent:container:stats',
          containerId,
          cpuPercent: stats.cpuPercent,
          memoryMB: stats.memoryMB,
          pids: stats.pids,
        });
      }, 15000);

      meta.statsInterval = interval;
    });

    this.containerPool.on('container:stdout', (id: string, data: string) => {
      // Look up the actual Docker container ID for the message
      const containers = this.containerPool.list();
      const entry = containers.find((c) => c.id === id);
      if (!entry) return;
      this.wsClient.send({
        type: 'agent:container:stdout',
        containerId: entry.containerId,
        data,
      });
    });

    this.containerPool.on('container:exited', (id: string, exitCode: number) => {
      const meta = this.containerMeta.get(id);
      if (!meta) return;

      // Stop stats interval
      if (meta.statsInterval) {
        clearInterval(meta.statsInterval);
        meta.statsInterval = null;
      }

      // Commit and push any changes from the worktree
      const { commitHash, filesChanged } = commitAndPush(
        meta.worktreePath,
        `chore: claude code job ${meta.jobId}`,
      );

      const containers = this.containerPool.list();
      const entry = containers.find((c) => c.id === id);
      const containerId = entry?.containerId ?? id;

      this.wsClient.send({
        type: 'agent:container:exited',
        jobId: meta.jobId,
        containerId,
        exitCode,
        commitHash,
        filesChanged,
        branch: meta.branch,
      });

      // Best-effort cleanup: remove container then worktree
      this.containerPool.remove(id).catch((err: unknown) => {
        log.warn({ id, err }, 'Failed to remove container after exit');
      });

      // Remove worktree after container is gone
      removeWorktree(meta.repoDir, meta.worktreePath);
      this.containerMeta.delete(id);
    });

    // Attached agent-view sessions → hub (live output reuses agent:session:output)
    this.attachPool.on('output', (sessionId: string, chunks: OutputChunk[]) => {
      this.wsClient.send({ type: 'agent:session:output', sessionId, chunks });
    });
    this.attachPool.on('detached', (sessionId: string, reason: DetachReason) => {
      this.tmuxAttached.delete(sessionId);
      this.wsClient.send({ type: 'agent:bg:detached', sessionId, reason });
    });

    // Heartbeat handler
    this.wsClient.on('heartbeatTick', () => {
      const health = getSystemHealth();
      this.wsClient.sendHeartbeat(health.cpuPercent, health.memPercent, this.pool.activeCount);
    });

    this.wsClient.on('stateChange', (state: string) => {
      log.info({ state }, 'WebSocket connection state changed');
      if (state === 'connected') {
        const auth = this.authMonitor.latest();
        if (auth) this.sendAuthStatus(auth);
        this.startBgSync();
      } else this.stopBgSync();
    });

    // Connect to Hub
    this.wsClient.connect();
    this.running = true;

    // Graceful shutdown
    const shutdown = async (): Promise<void> => {
      if (!this.running) return;
      this.running = false;
      log.info('Shutting down...');

      this.authMonitor.stop();
      this.stopBgSync();
      this.bgReplier.dispose();
      this.attachPool.disposeAll();
      await this.pool.killAll();
      this.wsClient.destroy();
      this.pool.dispose();

      // Stop stats intervals before disposing containers
      for (const meta of this.containerMeta.values()) {
        if (meta.statsInterval) clearInterval(meta.statsInterval);
      }
      await this.containerPool.dispose();
      this.containerMeta.clear();

      for (const recorder of this.recorders.values()) {
        recorder.dispose();
      }
      this.recorders.clear();

      log.info('Shutdown complete');
      process.exit(0);
    };

    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }

  private handleHubMessage(msg: HubToAgentMessage): void {
    switch (msg.type) {
      case 'hub:session:start':
        this.handleSessionStart(msg);
        break;
      case 'hub:session:kill':
        this.handleSessionKill(msg.sessionId);
        break;
      case 'hub:session:input':
        this.handleSessionInput(msg.sessionId, msg.input);
        break;
      case 'hub:session:resume':
        log.info({ sessionId: msg.sessionId }, 'Resume not yet implemented');
        break;
      case 'hub:queue:add':
      case 'hub:queue:remove':
      case 'hub:queue:reorder':
        log.info({ type: msg.type }, 'Queue commands not yet implemented');
        break;
      case 'hub:container:create':
        this.handleContainerCreate(msg).catch((err: unknown) => {
          log.error({ jobId: msg.jobId, err }, 'Container create failed');
          this.wsClient.send({
            type: 'agent:container:error',
            jobId: msg.jobId,
            error: err instanceof Error ? err.message : String(err),
            phase: 'create',
          });
        });
        break;
      case 'hub:container:stop':
        this.handleContainerStop(msg.containerId).catch((err: unknown) => {
          log.error({ containerId: msg.containerId, err }, 'Container stop failed');
        });
        break;
      case 'hub:container:remove':
        this.handleContainerRemove(msg.containerId).catch((err: unknown) => {
          log.error({ containerId: msg.containerId, err }, 'Container remove failed');
        });
        break;
      case 'hub:bg:start':
        void this.handleBgStart(msg);
        break;
      case 'hub:driven:start':
        void this.handleDrivenStart(msg);
        break;
      case 'hub:bg:attach':
        void this.handleBgAttach(msg);
        break;
      case 'hub:bg:detach':
        if (!this.attachPool.detach(msg.sessionId)) {
          this.sendBgError('detach', 'Session is not attached', { sessionId: msg.sessionId });
        }
        break;
      case 'hub:bg:stop':
        void this.handleBgStop(msg.sessionId);
        break;
      case 'hub:session:resize':
        // Session ids are unique across pools; each call is a no-op for unknown ids.
        if (this.tmuxAttached.get(msg.sessionId)?.readonly) break;
        this.attachPool.resize(msg.sessionId, msg.cols, msg.rows);
        this.pool.get(msg.sessionId)?.resize(msg.cols, msg.rows);
        break;
      case 'hub:session:fit':
        void this.handleFit(msg.sessionId);
        break;
      case 'hub:session:flow':
        // Session ids are unique across pools; each call is a no-op for unknown ids.
        this.attachPool.setPaused(msg.sessionId, msg.paused);
        if (msg.paused) this.pool.get(msg.sessionId)?.pause();
        else this.pool.get(msg.sessionId)?.resume();
        break;
      case 'hub:bg:reply':
        void this.handleBgReply(msg.sessionId, msg.text);
        break;
      case 'hub:session:transcript':
        void this.handleTranscript(msg.requestId, msg.sessionId, msg.limit);
        break;
      case 'hub:session:rehost':
        void this.handleRehost(msg.requestId, msg.sessionId);
        break;
      // Workspace messages handled elsewhere (workspace-provisioner)
      case 'hub:workspace:provision':
      case 'hub:workspace:cleanup':
        log.info({ type: msg.type }, 'Workspace commands not yet implemented in daemon');
        break;
      // Approval decision is handled by the approvals bridge, not here
      case 'hub:approval:decision':
        log.debug({ type: msg.type }, 'Approval decision received (handled by approvals bridge)');
        break;
    }
  }

  /**
   * Hub→Agent: create a container for a job.
   * Steps: clone/fetch repo → create worktree → run setup pipeline → create+start container.
   */
  private async handleContainerCreate(msg: {
    jobId: string;
    repoId: string;
    repoUrl: string;
    branch: string;
    prompt: string;
    setupCommands: string[];
    preFlightCommands: string[];
    env: Record<string, string>;
  }): Promise<void> {
    if (!this.containerPool.hasCapacity) {
      throw new Error('Container pool at capacity');
    }

    log.info(
      { jobId: msg.jobId, repoUrl: msg.repoUrl, branch: msg.branch },
      'Creating container for job',
    );

    // Ensure repos base directory exists
    mkdirSync(REPOS_BASE_PATH, { recursive: true });

    // Clone or fetch the repo
    const repoDir = ensureRepoCloned(msg.repoUrl, msg.repoId, REPOS_BASE_PATH);

    // Generate a unique ID for the pool entry
    const poolId = randomUUID();

    // Create a git worktree for this job
    const worktreeInfo = createWorktree(repoDir, poolId, msg.jobId, msg.branch);

    const meta: ContainerMeta = {
      jobId: msg.jobId,
      repoDir,
      worktreePath: worktreeInfo.worktreePath,
      branch: worktreeInfo.branch,
      prompt: msg.prompt,
      statsInterval: null,
    };
    this.containerMeta.set(poolId, meta);

    // Run setup pipeline before launching the main container
    if (msg.setupCommands.length > 0 || msg.preFlightCommands.length > 0) {
      log.info(
        { jobId: msg.jobId, setupCount: msg.setupCommands.length },
        'Running setup pipeline',
      );
      const Docker = (await import('dockerode')).default;
      const docker = new Docker();
      const setupResult = await runSetupPipeline(docker, {
        image: CONTAINER_IMAGE,
        workspacePath: worktreeInfo.worktreePath,
        setupCommands: msg.setupCommands,
        preFlightCommands: msg.preFlightCommands,
        env: msg.env,
        security: getDefaultSecurityConfig(),
        onOutput: (data) => {
          this.wsClient.send({
            type: 'agent:container:stdout',
            containerId: poolId,
            data,
          });
        },
      });

      if (!setupResult.success) {
        this.containerMeta.delete(poolId);
        removeWorktree(repoDir, worktreeInfo.worktreePath);
        throw new Error(`Setup pipeline failed at step: ${setupResult.failedStep ?? 'unknown'}`);
      }
    }

    // Create the container (emits container:created event)
    await this.containerPool.create({
      id: poolId,
      jobId: msg.jobId,
      image: CONTAINER_IMAGE,
      prompt: msg.prompt,
      workspacePath: worktreeInfo.worktreePath,
      env: msg.env,
      security: getDefaultSecurityConfig(),
    });

    // Start the container (emits container:started then container:exited when done)
    // Run in background — the exited event handler sends agent:container:exited
    this.containerPool.start(poolId).catch((err: unknown) => {
      log.error({ poolId, jobId: msg.jobId, err }, 'Container start/run failed');
      const meta2 = this.containerMeta.get(poolId);
      this.wsClient.send({
        type: 'agent:container:error',
        jobId: msg.jobId,
        error: err instanceof Error ? err.message : String(err),
        phase: 'run',
      });
      // Cleanup on error
      if (meta2?.statsInterval) clearInterval(meta2.statsInterval);
      this.containerPool.remove(poolId).catch(() => undefined);
      if (meta2) removeWorktree(meta2.repoDir, meta2.worktreePath);
      this.containerMeta.delete(poolId);
    });
  }

  /**
   * Hub→Agent: stop a running container by its Docker container ID.
   * We find the pool entry by matching containerId.
   */
  private async handleContainerStop(containerId: string): Promise<void> {
    const entry = this.containerPool.list().find((c) => c.containerId === containerId);
    if (!entry) {
      log.warn({ containerId }, 'Container stop: not found in pool');
      return;
    }
    log.info({ containerId, poolId: entry.id }, 'Stopping container');
    await this.containerPool.stop(entry.id);
  }

  /**
   * Hub→Agent: remove a container by its Docker container ID.
   */
  private async handleContainerRemove(containerId: string): Promise<void> {
    const entry = this.containerPool.list().find((c) => c.containerId === containerId);
    if (!entry) {
      log.warn({ containerId }, 'Container remove: not found in pool');
      return;
    }
    const meta = this.containerMeta.get(entry.id);
    log.info({ containerId, poolId: entry.id }, 'Removing container');

    if (meta?.statsInterval) clearInterval(meta.statsInterval);
    await this.containerPool.remove(entry.id);
    if (meta) removeWorktree(meta.repoDir, meta.worktreePath);
    this.containerMeta.delete(entry.id);
  }

  private handleSessionStart(msg: {
    sessionId: string;
    prompt: string;
    cwd: string;
    flags: string[];
  }): void {
    if (!this.pool.hasCapacity) {
      log.warn({ sessionId: msg.sessionId }, 'No capacity for new session');
      return;
    }

    const root = this.config.defaultCwd;
    const cwd = msg.cwd || root || process.cwd();
    if (!root || !isWithinRoot(root, cwd)) {
      log.warn(
        { sessionId: msg.sessionId, hasRoot: Boolean(root) },
        'Session start rejected: cwd outside project root',
      );
      this.wsClient.send({
        type: 'agent:session:ended',
        sessionId: msg.sessionId,
        exitCode: 1,
        claudeSessionId: null,
      });
      return;
    }

    // Store session metadata for the started event
    this.sessionMeta.set(msg.sessionId, { prompt: msg.prompt, cwd: msg.cwd });

    // Create recorder for this session
    const recorder = new Recorder({
      sessionId: msg.sessionId,
      wsClient: this.wsClient,
      uploadIntervalMs: this.config.recordingUploadIntervalMs,
    });
    recorder.start();
    this.recorders.set(msg.sessionId, recorder);

    // Spawn the session
    this.pool.spawn({
      sessionId: msg.sessionId,
      prompt: msg.prompt,
      cwd,
      flags: msg.flags.length > 0 ? msg.flags : this.config.defaultFlags,
      machineId: this.config.machineId,
      claudeBinary: this.config.claudeBinary,
    });

    log.info({ sessionId: msg.sessionId, prompt: msg.prompt.slice(0, 100) }, 'Session started');
  }

  private handleSessionKill(sessionId: string): void {
    try {
      this.pool.kill(sessionId);
      log.info({ sessionId }, 'Session killed');
    } catch (err) {
      log.error({ sessionId, err }, 'Failed to kill session');
    }
  }

  private startBgSync(): void {
    if (this.bgSyncTimer) return;
    this.bgSyncTimer = setInterval(() => void this.syncBgSessions(), BG_SYNC_INTERVAL_MS);
    void this.syncBgSessions();
  }

  private stopBgSync(): void {
    if (this.bgSyncTimer) clearInterval(this.bgSyncTimer);
    this.bgSyncTimer = null;
  }

  /** The chq socket is always exposed; the user's default tmux server only with the per-machine opt-in. */
  private exposedTmuxSockets(): readonly TmuxSocket[] {
    return this.config.exposeDefaultTmuxSocket ? TMUX_SOCKETS : ['chq'];
  }

  /** Fire-and-forget: send branch + HEAD and remember the start sha. Never throws. */
  private async reportStartFacts(sessionId: string, cwd: string): Promise<void> {
    try {
      const { branch, headSha } = await readStartFacts(cwd);
      if (headSha) this.startShas.set(sessionId, headSha);
      this.wsClient.send({ type: 'agent:session:facts', sessionId, branch, headSha });
    } catch (err) {
      log.debug({ sessionId, err }, 'Start facts failed');
    }
  }

  /** Send the diff against the remembered start sha, then forget it. Never throws. */
  private async reportEndFacts(sessionId: string, cwd: string | undefined): Promise<void> {
    const startSha = this.startShas.get(sessionId);
    this.startShas.delete(sessionId);
    if (!cwd || !startSha) return;
    try {
      const diff = await readEndDiff(cwd, startSha);
      if (diff) this.wsClient.send({ type: 'agent:session:facts', sessionId, diff });
    } catch (err) {
      log.debug({ sessionId, err }, 'End facts failed');
    }
  }

  private async syncBgSessions(): Promise<void> {
    if (this.bgSyncInFlight) return;
    this.bgSyncInFlight = true;
    try {
      const listed = await listAgentSessions({ claudeBinary: this.config.claudeBinary, all: true });
      // `--all` keeps failed/stopped sessions listed; omit them so the hub marks them ended.
      // `done` sessions stay: they are idle/dormant and resumable with `claude attach`.
      const panes = await listTmuxPanes({ sockets: this.exposedTmuxSockets() });
      const paneMap = new Map<string, { pane: TmuxPane; terminal: boolean }>();
      const claudePaneIds = new Set<string>();
      const sessions: AgentViewSessionInfo[] = listed
        .filter((s) => !isEndedAgentSession(s))
        .map((s) => {
          const pane = s.pid !== undefined ? findPaneForPid(s.pid, panes) : null;
          if (pane) {
            paneMap.set(s.sessionId, { pane, terminal: false });
            claudePaneIds.add(`${pane.socket}:${pane.paneId}`);
          }
          return {
            sessionId: s.sessionId,
            kind: s.kind,
            status: agentDisplayStatus(s),
            name: s.name,
            cwd: s.cwd,
            startedAt: s.startedAt,
            pid: s.pid,
            // Best guess: agent view attaches background sessions; interactive ones may not be attachable.
            attachable: pane !== null || s.kind !== 'interactive',
            state: s.state ?? undefined,
            waitingFor: typeof s.waitingFor === 'string' ? s.waitingFor : undefined,
          };
        });
      const bgIds = new Set(sessions.map((x) => x.sessionId));
      for (const [id, cwd] of this.bgFactsSeen) {
        if (bgIds.has(id)) continue;
        this.bgFactsSeen.delete(id);
        void this.reportEndFacts(id, cwd);
      }
      for (const x of sessions) {
        if (this.bgFactsSeen.has(x.sessionId) || !x.cwd) continue;
        this.bgFactsSeen.set(x.sessionId, x.cwd);
        void this.reportStartFacts(x.sessionId, x.cwd);
      }
      const root = this.config.defaultCwd;
      const seen = new Set<string>();
      for (const pane of panes) {
        if (claudePaneIds.has(`${pane.socket}:${pane.paneId}`)) continue;
        if (pane.socket !== 'chq' && !(root && isWithinRoot(root, pane.cwd))) continue;
        const sessionId = tmuxPaneSessionId(
          this.config.machineId,
          pane.socket,
          pane.paneId,
          pane.sessionName,
        );
        seen.add(sessionId);
        let startedAt = pane.createdAt;
        if (startedAt === 0) {
          startedAt = this.tmuxFirstSeen.get(sessionId) ?? Date.now();
          this.tmuxFirstSeen.set(sessionId, startedAt);
        }
        paneMap.set(sessionId, { pane, terminal: true });
        sessions.push({
          sessionId,
          kind: 'terminal',
          status: 'running',
          name: `${pane.sessionName}:${pane.windowIndex}.${pane.paneIndex} ${pane.command}`.slice(
            0,
            120,
          ),
          cwd: pane.cwd,
          startedAt,
          pid: pane.panePid,
          attachable: true,
        });
      }
      for (const id of this.tmuxFirstSeen.keys()) if (!seen.has(id)) this.tmuxFirstSeen.delete(id);
      this.tmuxPanes.clear();
      for (const [id, v] of paneMap) this.tmuxPanes.set(id, v);
      this.wsClient.send({
        type: 'agent:bgsessions',
        machineId: this.config.machineId,
        sessions: sessions.slice(0, 200),
        at: Date.now(),
      });
    } catch (err) {
      log.warn({ err }, 'Agent-view list failed');
      const now = Date.now();
      if (err instanceof AgentViewError && now - this.lastListErrorAt >= BG_LIST_ERROR_MIN_GAP_MS) {
        this.lastListErrorAt = now;
        this.sendBgError('list', err.message);
      }
    } finally {
      this.bgSyncInFlight = false;
    }
  }

  private sendBgError(
    op: 'start' | 'attach' | 'detach' | 'stop' | 'list',
    message: string,
    ids: { requestId?: string; sessionId?: string } = {},
  ): void {
    this.wsClient.send({ type: 'agent:bg:error', op, message: message.slice(0, 500), ...ids });
  }

  private async handleBgStart(msg: {
    requestId: string;
    prompt: string;
    cwd: string;
  }): Promise<void> {
    const root = this.config.defaultCwd;
    if (!root || !isWithinRoot(root, msg.cwd)) {
      log.warn(
        { requestId: msg.requestId, hasRoot: Boolean(root) },
        'Background start rejected: cwd outside project root',
      );
      this.sendBgError('start', 'cwd is outside the allowed project root', {
        requestId: msg.requestId,
      });
      return;
    }
    try {
      const res = await startBackgroundSession({
        prompt: msg.prompt,
        cwd: msg.cwd,
        claudeBinary: this.config.claudeBinary,
      });
      this.wsClient.send({
        type: 'agent:bg:started',
        requestId: msg.requestId,
        machineId: this.config.machineId,
        sessionId: res.sessionId,
        name: res.name,
        cwd: msg.cwd,
      });
      void this.syncBgSessions();
    } catch (err) {
      log.error({ err }, 'Background session start failed');
      this.sendBgError('start', err instanceof Error ? err.message : 'start failed', {
        requestId: msg.requestId,
      });
    }
  }

  private async handleDrivenStart(msg: {
    requestId: string;
    prompt: string;
    cwd: string;
  }): Promise<void> {
    const out = await launchDrivenSession(
      { prompt: msg.prompt, cwd: msg.cwd },
      defaultDrivenLaunchDeps({
        projectRoot: this.config.defaultCwd,
        claudeBinary: this.config.claudeBinary,
        assertSubscriptionAuth: (dir) => this.assertSubscriptionAuth(dir),
      }),
    );
    if (out.ok) {
      this.wsClient.send({
        type: 'agent:driven:started',
        requestId: msg.requestId,
        sessionId: out.sessionId,
        cwd: msg.cwd,
      });
      void this.syncBgSessions();
    } else {
      log.warn({ requestId: msg.requestId, reason: out.reason }, 'Driven session start failed');
      this.wsClient.send({
        type: 'agent:driven:error',
        requestId: msg.requestId,
        reason: out.reason,
        message: out.message,
      });
    }
  }

  private async handleBgAttach(msg: {
    sessionId: string;
    cols?: number;
    rows?: number;
    mode?: 'control' | 'readonly';
  }): Promise<void> {
    this.bgReplier.release(msg.sessionId);
    try {
      if (this.attachPool.has(msg.sessionId)) {
        // Already attached: keep the live attach's mode and size, report it as-is.
        const live = resolveAttachState(true, this.tmuxAttached.get(msg.sessionId), undefined);
        this.wsClient.send({
          type: 'agent:bg:attached',
          sessionId: msg.sessionId,
          mode: live.mode,
          ...(live.sharedSize !== undefined ? { sharedSize: live.sharedSize } : {}),
        });
        return;
      }
      const entry = this.tmuxPanes.get(msg.sessionId);
      const opts: AttachOptions = {
        claudeBinary: this.config.claudeBinary,
        cwd: this.config.defaultCwd,
        cols: msg.cols,
        rows: msg.rows,
      };
      let sharedSize: boolean | undefined;
      let attachOpts = opts;
      let state: TmuxAttachState | undefined;
      if (entry) {
        if (entry.pane.socket === 'default' && !this.config.exposeDefaultTmuxSocket) {
          log.warn(
            { sessionId: msg.sessionId },
            'Attach rejected: default tmux socket not exposed',
          );
          this.sendBgError(
            'attach',
            'This machine does not expose its own tmux server; set exposeDefaultTmuxSocket in the agent config',
            { sessionId: msg.sessionId },
          );
          return;
        }
        const verdict = await checkPaneRoot(
          { readPanePath: readTmuxPanePath },
          entry.pane,
          this.config.defaultCwd,
        );
        if (!verdict.ok) {
          log.warn({ sessionId: msg.sessionId }, 'Attach rejected: pane outside project root');
          this.sendBgError('attach', verdict.reason, { sessionId: msg.sessionId });
          return;
        }
        const existing = (await listTmuxClients(entry.pane.socket, entry.pane.paneId)).length;
        const plan = planTmuxAttach(entry.pane, msg.mode ?? 'control', existing);
        attachOpts = { ...opts, override: plan.override };
        sharedSize = plan.sharedSize;
        state = {
          readonly: plan.readonly,
          socket: entry.pane.socket,
          paneId: entry.pane.paneId,
          sharedSize: plan.sharedSize,
        };
      }
      this.attachPool.attach(msg.sessionId, attachOpts);
      if (state) this.tmuxAttached.set(msg.sessionId, state);
      this.wsClient.send({
        type: 'agent:bg:attached',
        sessionId: msg.sessionId,
        mode: state?.readonly ? 'readonly' : 'control',
        ...(sharedSize !== undefined ? { sharedSize } : {}),
      });
    } catch (err) {
      log.error({ sessionId: msg.sessionId, err }, 'Attach failed');
      this.sendBgError('attach', err instanceof Error ? err.message : 'attach failed', {
        sessionId: msg.sessionId,
      });
    }
  }

  /** Makes our own tmux client count towards window size again (fit to screen). */
  private async handleFit(sessionId: string): Promise<void> {
    const st = this.tmuxAttached.get(sessionId);
    const pid = this.attachPool.pid(sessionId);
    if (!st || st.readonly || pid === undefined) {
      this.sendBgError('attach', 'Fit needs a control attach through tmux', { sessionId });
      return;
    }
    try {
      const ok = await fitOwnClient(
        {
          listClients: listTmuxClients,
          run: async (command, args) => {
            await execFileAsync(command, args, { timeout: 5000 });
          },
        },
        st.socket,
        st.paneId,
        pid,
      );
      if (!ok) this.sendBgError('attach', 'tmux client for this attach not found', { sessionId });
    } catch (err) {
      log.error({ sessionId, err }, 'Fit failed');
      this.sendBgError('attach', err instanceof Error ? err.message : 'fit failed', { sessionId });
    }
  }

  /** Adds the tmux attach command when the session lives in a tmux pane. */
  private withTmuxOverride(sessionId: string, opts: AttachOptions): AttachOptions {
    const entry = this.tmuxPanes.get(sessionId);
    // Replier attaches are short-lived and must never resize a window someone is watching.
    return entry
      ? { ...opts, override: tmuxAttachCommand(entry.pane, { ignoreSize: true }) }
      : opts;
  }

  private async handleBgStop(sessionId: string): Promise<void> {
    if (this.tmuxPanes.get(sessionId)?.terminal) {
      this.sendBgError('stop', 'Terminals are not stopped from claudeHQ; close them in tmux', {
        sessionId,
      });
      return;
    }
    this.attachPool.detach(sessionId);
    try {
      await stopAgentSession(sessionId, { claudeBinary: this.config.claudeBinary });
      void this.syncBgSessions();
    } catch (err) {
      log.error({ sessionId, err }, 'Background session stop failed');
      this.sendBgError('stop', err instanceof Error ? err.message : 'stop failed', { sessionId });
    }
  }

  private async handleBgReply(sessionId: string, text: string): Promise<void> {
    const reply = (r: { ok: boolean; forkedSessionId?: string; error?: string }): void =>
      this.wsClient.send({ type: 'agent:bg:replied', sessionId, ...r });
    try {
      // An interactive session can never be attached; fork directly.
      const listed = await listAgentSessions({ claudeBinary: this.config.claudeBinary, all: true });
      const target = listed.find((s) => s.sessionId.toLowerCase() === sessionId.toLowerCase());
      // An interactive session inside tmux is replied to through its tmux attach PTY.
      const res =
        target?.kind === 'interactive' && !this.tmuxPanes.has(sessionId)
          ? await this.forkReply(sessionId, text)
          : await this.bgReplier.reply(sessionId, text);
      reply({ ok: true, forkedSessionId: res.forkedSessionId });
    } catch (err) {
      log.error({ sessionId, err }, 'Background reply failed');
      reply({
        ok: false,
        error: (err instanceof Error ? err.message : 'reply failed').slice(0, 500),
      });
    }
  }

  private async handleTranscript(
    requestId: string,
    sessionId: string,
    limit: number,
  ): Promise<void> {
    const send = (r: {
      ok: boolean;
      messages?: TranscriptMessage[];
      truncated?: boolean;
      error?: string;
    }): void => {
      try {
        this.wsClient.send({
          type: 'agent:session:transcript',
          requestId,
          sessionId,
          messages: [],
          ...r,
        });
      } catch (err) {
        log.error({ sessionId, err }, 'Transcript reply failed to send');
      }
    };
    try {
      const sessions = await listAgentSessions({
        claudeBinary: this.config.claudeBinary,
        all: true,
      });
      const target = sessions.find((s) => s.sessionId.toLowerCase() === sessionId.toLowerCase());
      const root = this.config.defaultCwd;
      if (!target) throw new Error('session not found');
      if (!root || !isWithinRoot(root, target.cwd))
        throw new Error('session cwd is outside the allowed project root');
      const res = await readTranscript(sessionId, { limit });
      send({ ok: true, messages: res.messages, truncated: res.truncated });
    } catch (err) {
      log.warn({ sessionId, err }, 'Transcript read failed');
      send({
        ok: false,
        error: (err instanceof Error ? err.message : 'transcript failed').slice(0, 500),
      });
    }
  }

  private async handleRehost(requestId: string, sessionId: string): Promise<void> {
    const send = (ok: boolean, error?: string): void => {
      try {
        this.wsClient.send({
          type: 'agent:session:rehosted',
          requestId,
          sessionId,
          ok,
          ...(error ? { error } : {}),
        });
      } catch (err) {
        log.error({ sessionId, err }, 'Rehost reply failed to send');
      }
    };
    try {
      const sessions = await listAgentSessions({
        claudeBinary: this.config.claudeBinary,
        all: true,
      });
      const target = sessions.find((s) => s.sessionId.toLowerCase() === sessionId.toLowerCase());
      await rehostSession(
        target && {
          sessionId: target.sessionId,
          pid: target.pid,
          cwd: target.cwd,
          kind: target.kind,
        },
        defaultRehostDeps({
          projectRoot: this.config.defaultCwd,
          claudeBinary: this.config.claudeBinary,
        }),
      );
      log.info({ sessionId }, 'Session restarted in claudeHQ');
      void this.syncBgSessions();
      send(true);
    } catch (err) {
      log.warn(
        { sessionId, err: err instanceof Error ? err.message : 'rehost failed' },
        'Rehost failed',
      );
      send(false, (err instanceof Error ? err.message : 'restart failed').slice(0, 500));
    }
  }

  /** Fork fallback: `claude --resume --bg` in the session's cwd (must be inside the project root). */
  private async forkReply(sessionId: string, text: string): Promise<{ forkedSessionId?: string }> {
    const sessions = await listAgentSessions({ claudeBinary: this.config.claudeBinary, all: true });
    const target = sessions.find((s) => s.sessionId.toLowerCase() === sessionId.toLowerCase());
    const root = this.config.defaultCwd;
    if (target && (!root || !isWithinRoot(root, target.cwd))) {
      log.warn({ sessionId }, 'Background reply rejected: cwd outside project root');
      throw new AgentViewError('session cwd is outside the allowed project root');
    }
    const res = await sendFollowUp(sessionId, text, {
      claudeBinary: this.config.claudeBinary,
      cwd: target?.cwd,
    });
    void this.syncBgSessions();
    return res;
  }

  private handleSessionInput(sessionId: string, input: string): void {
    if (this.attachPool.has(sessionId)) {
      const entry = this.tmuxPanes.get(sessionId);
      if (entry?.terminal) {
        const apply = (ok: boolean, reason?: string): void => {
          if (ok) {
            this.attachPool.write(sessionId, input);
            return;
          }
          if (this.paneRootCache.claimReport(sessionId)) {
            log.warn({ sessionId }, 'Input rejected: pane outside project root');
            this.sendBgError('attach', reason ?? 'Terminal is outside the project root', {
              sessionId,
            });
            this.attachPool.detach(sessionId);
          }
        };
        const cached = this.paneRootCache.peek(sessionId);
        if (cached) {
          apply(cached.ok, cached.ok ? undefined : cached.reason);
        } else {
          void this.paneRootCache
            .get(sessionId, () =>
              checkPaneRoot({ readPanePath: readTmuxPanePath }, entry.pane, this.config.defaultCwd),
            )
            .then((r) => apply(r.ok, r.ok ? undefined : r.reason));
        }
        return;
      }
      this.attachPool.write(sessionId, input);
      return;
    }
    try {
      this.pool.write(sessionId, input);
    } catch (err) {
      log.error({ sessionId, err }, 'Failed to write to session');
    }
  }

  getStatus(): { running: boolean; sessions: ReturnType<PtyPool['list']>; connected: boolean } {
    return {
      running: this.running,
      sessions: this.pool.list(),
      connected: this.wsClient.state === 'connected',
    };
  }
}
