import Fastify from 'fastify';
import fastifyWebsocket from '@fastify/websocket';
import fastifyStatic from '@fastify/static';
import rateLimit from '@fastify/rate-limit';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { HubConfig } from '@chq/shared';
import { initDatabase } from './db.js';
import { createDAL } from './dal.js';
import { createAuditLogger } from './audit-log.js';
import { AgentHandler } from './ws/agent-handler.js';
import { machineRoutes } from './routes/machines.js';
import { sessionRoutes } from './routes/sessions.js';
import { reviewRoutes } from './routes/review.js';
import { driverProjectRoutes } from './routes/driver-projects.js';
import { createProjectRegistry, resolveProjectsPath } from './driver/registry.js';
import { createDriverStore } from './driver/store.js';
import { activityRoutes } from './routes/activity.js';
import { hookRoutes } from './routes/hooks.js';
import { createAttentionEngine, createAttentionNotifier } from './attention/engine.js';
import { createAttentionStore } from './attention/store.js';
import { startAttentionSweeper } from './attention/sweeper.js';
import { attentionRoutes } from './routes/attention.js';
import { queueRoutes } from './routes/queues.js';
import { approvalRoutes } from './routes/approvals.js';
import { NotificationEngine } from './notifications.js';
import { notificationRoutes } from './routes/notifications.js';
import { templateRoutes } from './routes/templates.js';
import { healthHistoryRoutes } from './routes/health.js';
import { repoRoutes } from './routes/repos.js';
import { jobRoutes } from './routes/jobs.js';
import { githubRoutes } from './routes/github.js';
import { GitHubClient } from './github/client.js';
import { costRoutes } from './routes/costs.js';
import { scheduledTaskRoutes } from './routes/scheduled-tasks.js';
import { DashboardHandler } from './ws/dashboard-handler.js';
import { ContainerOrchestrator } from './container-orchestrator.js';
import { agentRoutes } from './routes/agents.js';
import { auditLogRoutes } from './routes/audit-log.js';
import { sessionDiscoveryRoutes } from './routes/session-discovery.js';
import { createEnforcementSweeper } from './scheduler/enforcement.js';
import { createFilesystemSdkClient } from './services/agent-sdk-client.js';
import { createTelemetryFromEnv } from './costs/telemetry.js';
import { startRetentionCron } from './retention.js';
import { pruneApprovalHistory } from './approvals/history-retention.js';
import {
  assertAuthConfig,
  registerAuth,
  routedPath,
  verifyToken,
  type AuthHandle,
} from './auth.js';

export interface ResolvedFeatures {
  containers: boolean;
  github: boolean;
  jobs: boolean;
  scheduler: boolean;
}

/**
 * Resolve effective feature flags from config. Jobs require the GitHub client
 * (jobRoutes takes a non-optional GitHubClient), so jobs is off when github is off.
 */
export function resolveFeatures(
  config: Pick<
    HubConfig,
    'featuresContainers' | 'featuresGithub' | 'featuresJobs' | 'featuresScheduler'
  >,
): ResolvedFeatures {
  return {
    containers: config.featuresContainers,
    github: config.featuresGithub,
    jobs: config.featuresJobs && config.featuresGithub,
    scheduler: config.featuresScheduler,
  };
}

/**
 * Parse CHQ_TRUST_PROXY into a Fastify trustProxy value.
 * Unset: loopback + private ranges. "true"/"false": boolean. Digits: hop count.
 * Otherwise a comma-separated list of IPs/CIDRs/keywords.
 */
export function parseTrustProxy(raw: string | undefined): boolean | number | string {
  const v = raw?.trim();
  if (!v) return 'loopback,linklocal,uniquelocal';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^\d+$/.test(v)) return Number(v);
  return v;
}

/**
 * Parse CHQ_ALLOWED_ORIGINS (comma-separated origins) into a normalized list.
 */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter((o) => o.length > 0);
}

/**
 * Whether a WebSocket upgrade Origin is acceptable. A missing Origin (non-browser
 * client) is allowed; otherwise it must match the request Host or be allowlisted.
 */
export function isOriginAllowed(
  origin: string | undefined,
  host: string | undefined,
  allowed: readonly string[],
): boolean {
  if (!origin) return true;
  if (allowed.includes(origin)) return true;
  try {
    return host !== undefined && new URL(origin).host === host;
  } catch {
    return false;
  }
}

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  // Nuxt SPA emits an inline bootstrap script (window.__NUXT__ config).
  "script-src 'self' 'unsafe-inline'",
  // Vuetify injects inline styles.
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' ws: wss:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
].join('; ');

function isCountedPath(url: string): boolean {
  return url.startsWith('/api/') || url.startsWith('/hooks/') || url.startsWith('/ws/');
}

/** Requests per minute per client for dashboard API traffic and unauthenticated hook calls. */
const DEFAULT_RATE_LIMIT = 100;
/**
 * Requests per minute per client for hook calls carrying a valid X-Hook-Token. Every Claude Code
 * session on a machine posts PreToolUse + PostToolUse (+ prompt/stop/subagent) events from one IP,
 * so 100/min is exhausted by a few busy sessions; the token already authenticates these calls and
 * this limit only guards against a runaway client.
 */
const DEFAULT_HOOK_RATE_LIMIT = 6000;

/** Parses CHQ_HOOK_RATE_LIMIT (positive integer); falls back to the default otherwise. */
export function parseHookRateLimit(raw: string | undefined): number {
  const n = raw === undefined ? NaN : Number(raw);
  return Number.isInteger(n) && n > 0 ? n : DEFAULT_HOOK_RATE_LIMIT;
}

/** True when a /hooks/ request carries the hook token (same rule as the hook routes). */
function hookRequestAuthenticated(headers: Record<string, string | string[] | undefined>): boolean {
  const expected = process.env.CHQ_HOOK_TOKEN;
  if (!expected) return process.env.CHQ_INSECURE_DEV === '1';
  const provided = headers['x-hook-token'];
  return typeof provided === 'string' && verifyToken(provided, expected);
}

export async function createServer(config: HubConfig): Promise<ReturnType<typeof Fastify>> {
  const app = Fastify({
    logger: {
      level: config.logLevel,
    },
    trustProxy: parseTrustProxy(process.env.CHQ_TRUST_PROXY),
  });

  // Ensure data directories exist
  const dbDir = path.dirname(config.databasePath);
  if (!existsSync(dbDir)) mkdirSync(dbDir, { recursive: true });
  if (!existsSync(config.recordingsPath)) mkdirSync(config.recordingsPath, { recursive: true });

  // Initialize database and DAL
  const db = initDatabase(config.databasePath);
  const dal = createDAL(db);
  const auditLogger = createAuditLogger(db);

  // CAP-074 / stories 015-007 + 015-008: cost telemetry exporter.
  // Resolves to a no-op unless CLAUDE_CODE_ENABLE_TELEMETRY=1 and
  // either OTEL_EXPORTER_OTLP_ENDPOINT or LANGFUSE_* env is set.
  // The consumer that records costs into session_costs will call
  // telemetry.emit() alongside the DB write — that wiring lands
  // with the stream-json parser integration (follow-up).
  const telemetry = createTelemetryFromEnv(process.env, {
    logger: app.log,
  });

  // Make recordingsPath accessible to routes
  (app as unknown as Record<string, unknown>).recordingsPath = config.recordingsPath;

  // Agent handler
  const agentHandler = new AgentHandler(app, dal, db, config.recordingsPath);

  // Dashboard handler (with subscribe/unsubscribe support)
  const dashboardHandler = new DashboardHandler(app, dal, auditLogger);
  const broadcastToDashboard = (msg: unknown): void => {
    dashboardHandler.broadcast(msg);
  };
  agentHandler.setDashboardBroadcast(broadcastToDashboard);
  agentHandler.setSubscriberBroadcast((resource, id, msg) => {
    dashboardHandler.broadcastToSubscribers(resource, id, msg);
  });
  dashboardHandler.setAgentSender((machineId, msg) => agentHandler.sendToAgent(machineId, msg));
  agentHandler.bgEvents.on('bg', (msg: { type: string; sessionId?: string }) => {
    if (!msg.sessionId) return;
    if (msg.type === 'agent:bg:attached')
      dashboardHandler.attachViewers.markAttached(msg.sessionId);
    else if (msg.type === 'agent:bg:detached')
      dashboardHandler.attachViewers.markDetached(msg.sessionId);
  });

  // Container orchestrator for dynamic agent spawning
  const features = resolveFeatures(config);
  const disabled = Object.entries(features)
    .filter(([, on]) => !on)
    .map(([name]) => name);
  if (disabled.length > 0) app.log.info({ disabled }, 'Disabled features: ' + disabled.join(', '));

  const orchestrator = features.containers
    ? new ContainerOrchestrator(db, config, app.log as unknown as import('pino').Logger)
    : undefined;
  if (orchestrator) {
    orchestrator.setDashboardBroadcast(broadcastToDashboard);
    agentHandler.setOrchestrator(orchestrator);
  }

  // Security headers on every response
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('Content-Security-Policy', CONTENT_SECURITY_POLICY);
    reply.header('X-Frame-Options', 'DENY');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    return payload;
  });

  // Rate limiting: only /api, /hooks, /ws are counted (static assets exempt);
  // hooks are keyed separately from dashboard traffic. Client IP comes from
  // trustProxy (CHQ_TRUST_PROXY), so a reverse proxy does not collapse all
  // clients into one bucket. The onRoute hook must precede the plugin so its
  // per-route login override (10/min) is seen by the plugin's own onRoute hook.
  app.addHook('onRoute', (route) => {
    if (route.method === 'POST' && route.url === '/api/auth/login') {
      route.config = { ...route.config, rateLimit: { max: 10, timeWindow: '1 minute' } };
    }
  });
  // Authenticated hook calls get their own, much larger bucket (see DEFAULT_HOOK_RATE_LIMIT);
  // hook calls without a valid token stay at the default so the unauthenticated path is still
  // throttled.
  const hookRateLimit = parseHookRateLimit(process.env.CHQ_HOOK_RATE_LIMIT);
  await app.register(rateLimit, {
    max: (_req, key) => (key.startsWith('hooks-auth:') ? hookRateLimit : DEFAULT_RATE_LIMIT),
    timeWindow: '1 minute',
    keyGenerator: (req) => {
      if (!routedPath(req).startsWith('/hooks/')) return `api:${req.ip}`;
      return `${hookRequestAuthenticated(req.headers) ? 'hooks-auth' : 'hooks'}:${req.ip}`;
    },
    allowList: (req) => !isCountedPath(routedPath(req)),
  });

  // Auth guard: refuse to start without tokens (unless CHQ_INSECURE_DEV=1)
  assertAuthConfig(process.env, app.log);
  const dashboardToken = process.env.CHQ_DASHBOARD_TOKEN;
  const auth: AuthHandle = dashboardToken
    ? await registerAuth(app, { dashboardToken, sessionSecret: process.env.CHQ_SESSION_SECRET })
    : { isAuthenticated: () => true };

  // WebSocket support
  await app.register(fastifyWebsocket);

  // Serve dashboard static files
  if (config.dashboardStaticPath && existsSync(config.dashboardStaticPath)) {
    await app.register(fastifyStatic, {
      root: path.resolve(config.dashboardStaticPath),
      wildcard: false,
    });
  }

  // Health endpoint
  app.get('/health', async () => ({
    status: 'ok',
    version: '0.1.0',
    uptime: process.uptime(),
    machines: dal.listMachines().length,
    connectedAgents: agentHandler.getConnectedAgentIds().length,
  }));

  // Agent WebSocket — token via x-agent-token header only
  app.get('/ws/agent', { websocket: true }, (socket, req) => {
    const expectedToken = process.env.CHQ_AGENT_TOKEN;
    if (expectedToken) {
      const header = req.headers['x-agent-token'];
      const provided = Array.isArray(header) ? header[0] : header;
      if (!verifyToken(provided, expectedToken)) {
        app.log.warn('Agent WebSocket rejected: invalid token');
        socket.close(4401, 'Unauthorized');
        return;
      }
    }
    agentHandler.handleConnection(socket);
  });

  // Dashboard WebSocket (with subscribe/unsubscribe message handling)
  app.get('/ws/dashboard', { websocket: true }, (socket, req) => {
    if (!auth.isAuthenticated(req)) {
      socket.close(4401, 'Unauthorized');
      return;
    }
    const originHeader = req.headers.origin;
    const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (
      !isOriginAllowed(
        origin,
        req.headers.host,
        parseAllowedOrigins(process.env.CHQ_ALLOWED_ORIGINS),
      )
    ) {
      app.log.warn({ origin }, 'Dashboard WebSocket rejected: origin not allowed');
      socket.close(4403, 'Forbidden origin');
      return;
    }
    dashboardHandler.handleConnection(socket);
  });

  // Capture raw request body for webhook signature verification.
  // This must be added before routes so the hook runs on /hooks/github.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    (req as unknown as Record<string, unknown>).rawBody = body;
    try {
      done(null, JSON.parse(body.toString('utf-8')));
    } catch (err) {
      done(err as Error, undefined);
    }
  });

  // REST routes
  await machineRoutes(app, dal);
  await sessionRoutes(app, dal, agentHandler, auditLogger, db);
  await reviewRoutes(app, dal);
  // An invalid projects file throws here, so the hub fails to start (fail safe).
  const projectsPath = resolveProjectsPath(process.env);
  const projectRegistry = createProjectRegistry(projectsPath);
  app.log.info(
    { path: projectsPath, count: projectRegistry.list().length },
    'driver project registry loaded',
  );
  const driverStore = createDriverStore({
    db,
    audit: auditLogger,
    broadcast: broadcastToDashboard,
  });
  driverStore.syncProjects(projectRegistry.list().map((p) => p.id));
  await driverProjectRoutes(app, projectRegistry);
  await activityRoutes(app, db);
  const attentionNotifications = new NotificationEngine(db, app.log);
  const attentionEngine = createAttentionEngine({
    store: createAttentionStore(db),
    dal,
    broadcast: broadcastToDashboard,
    notify: createAttentionNotifier({
      dal,
      dispatch: (e) => attentionNotifications.dispatch(e),
      onError: (err) => app.log.error({ err }, 'attention notification failed'),
    }),
  });
  agentHandler.setAttentionEngine(attentionEngine);
  await hookRoutes(app, dal, attentionEngine);
  await attentionRoutes(app, db, attentionEngine, {
    agentHandler,
    audit: auditLogger,
    broadcast: broadcastToDashboard,
  });
  const stopAttentionSweeper = startAttentionSweeper({
    db,
    engine: attentionEngine,
    logger: app.log,
  });
  app.addHook('onClose', async () => {
    stopAttentionSweeper();
  });
  await queueRoutes(app, dal, auditLogger);
  await approvalRoutes(app, db, auditLogger, broadcastToDashboard);
  await notificationRoutes(app, db);
  await templateRoutes(app, db);
  await healthHistoryRoutes(app, db);
  await repoRoutes(app, db);
  app.get('/api/features', async () => features);
  if (features.github) {
    const githubClient = new GitHubClient(db, app.log);
    await githubClient.initialize();
    if (features.jobs) await jobRoutes(app, db, agentHandler, githubClient);
    await githubRoutes(app, db, githubClient, broadcastToDashboard);
  }
  await costRoutes(app, db);
  if (features.scheduler) await scheduledTaskRoutes(app, db);
  if (orchestrator) await agentRoutes(app, orchestrator);
  await auditLogRoutes(app, auditLogger);
  // CAP-016: SDK session discovery — filesystem fallback until the
  // official SDK client ships.
  const sdkClient = createFilesystemSdkClient();
  await sessionDiscoveryRoutes(app, dal, sdkClient);

  // CAP-011 / story 014-004: start the timeout + cost enforcement
  // sweeper. Kills expired or over-budget sessions via the existing
  // `hub:session:kill` agent channel.
  const enforcementSweeper = createEnforcementSweeper({
    db,
    logger: app.log,
    killSession: (violation) => {
      agentHandler.sendToAgent(violation.machineId, {
        type: 'hub:session:kill',
        sessionId: violation.sessionId,
      });
      auditLogger.append({
        action: `session.enforce_${violation.reason}`,
        entityType: 'session',
        entityId: violation.sessionId,
        actor: 'system',
        details: violation.detail,
      });
    },
  });
  enforcementSweeper.start();

  // CAP-047 / story 019-004: recordings retention sweeper.
  // Runs every 6h, deletes JSONL files older than `recordingsMaxAgeDays`
  // and trims oldest-first until under `recordingsMaxSizeGb`.
  let recordingsRetentionTimer: ReturnType<typeof setInterval> | null = null;
  if (config.recordingsMaxAgeDays > 0) {
    recordingsRetentionTimer = startRetentionCron(
      config.recordingsPath,
      {
        maxAgeDays: config.recordingsMaxAgeDays,
        maxSizeGb: config.recordingsMaxSizeGb,
      },
      app.log,
    );
    recordingsRetentionTimer.unref?.();
  }

  // Policy auto-decision history retention (CHQ_APPROVAL_HISTORY_DAYS, default 30, min 1).
  const approvalHistoryDaysRaw = Number(process.env.CHQ_APPROVAL_HISTORY_DAYS);
  const approvalHistoryDays = Math.max(
    1,
    Number.isFinite(approvalHistoryDaysRaw) && approvalHistoryDaysRaw > 0
      ? approvalHistoryDaysRaw
      : 30,
  );
  const sweepApprovalHistory = (): void => {
    try {
      const deleted = pruneApprovalHistory(db, approvalHistoryDays);
      app.log.info(
        { deleted, maxAgeDays: approvalHistoryDays },
        'Approval history retention sweep',
      );
    } catch (err) {
      app.log.error({ err }, 'Approval history retention sweep failed');
    }
  };
  sweepApprovalHistory();
  const approvalHistoryTimer = setInterval(sweepApprovalHistory, 6 * 60 * 60 * 1000);
  approvalHistoryTimer.unref?.();

  // SPA fallback
  app.setNotFoundHandler((req, reply) => {
    if (
      req.method === 'GET' &&
      !req.url.startsWith('/api/') &&
      !req.url.startsWith('/ws/') &&
      !req.url.startsWith('/hooks/')
    ) {
      if (config.dashboardStaticPath && existsSync(config.dashboardStaticPath)) {
        return reply.sendFile('index.html');
      }
    }
    return reply.code(404).send({ error: 'Not found' });
  });

  if (orchestrator) await orchestrator.initialize();

  // Graceful shutdown
  const shutdown = async (): Promise<void> => {
    app.log.info('Shutting down...');
    enforcementSweeper.stop();
    if (recordingsRetentionTimer) clearInterval(recordingsRetentionTimer);
    clearInterval(approvalHistoryTimer);
    await telemetry.flush();
    agentHandler.dispose();
    dashboardHandler.dispose();
    if (orchestrator) await orchestrator.dispose();
    db.close();
    await app.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  return app;
}
