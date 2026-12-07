import { z } from 'zod';
import {
  sessionRecordSchema,
  machineRecordSchema,
  queueTaskSchema,
  notificationRecordSchema,
  spawnedAgentRecordSchema,
} from './types.js';
import { agentAuthStatusSchema } from './subscription-auth.js';
import {
  driverStateSnapshotSchema,
  heldItemSchema,
  projectStateSnapshotSchema,
} from './driver-state.js';
import {
  agentApprovalRequestMsg,
  hubApprovalDecisionMsg,
  approvalRequestedMsg,
  approvalResolvedMsg,
  approvalCountMsg,
} from './approvals.js';
import {
  hubWorkspaceProvisionMsg,
  hubWorkspaceCleanupMsg,
  agentWorkspaceReadyMsg,
  agentWorkspaceErrorMsg,
  hubContainerCreateMsg,
  hubContainerStopMsg,
  hubContainerRemoveMsg,
  agentContainerCreatedMsg,
  agentContainerStartedMsg,
  agentContainerStdoutMsg,
  agentContainerExitedMsg,
  agentContainerStatsMsg,
  agentContainerErrorMsg,
} from './workforce.js';

// ── Shared chunk type ───────────────────────────────────────────
export const outputChunkSchema = z.object({
  ts: z.number(),
  data: z.string(),
});
export type OutputChunk = z.infer<typeof outputChunkSchema>;

// ═══════════════════════════════════════════════════════════════
// Agent → Hub messages
// ═══════════════════════════════════════════════════════════════

export const agentRegisterSchema = z.object({
  type: z.literal('agent:register'),
  machineId: z.string(),
  version: z.string(),
  maxSessions: z.number(),
  os: z.string(),
  authUnsafe: z.boolean().optional(),
});

export const agentHeartbeatSchema = z.object({
  type: z.literal('agent:heartbeat'),
  machineId: z.string(),
  activeSessions: z.number(),
  cpuPercent: z.number(),
  memPercent: z.number(),
});

export const agentSessionStartedSchema = z.object({
  type: z.literal('agent:session:started'),
  sessionId: z.string(),
  machineId: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  pid: z.number(),
});

export const agentSessionOutputSchema = z.object({
  type: z.literal('agent:session:output'),
  sessionId: z.string(),
  chunks: z.array(outputChunkSchema),
});

export const agentSessionEndedSchema = z.object({
  type: z.literal('agent:session:ended'),
  sessionId: z.string(),
  exitCode: z.number(),
  claudeSessionId: z.string().nullable(),
});

export const agentRecordingUploadSchema = z.object({
  type: z.literal('agent:recording:upload'),
  sessionId: z.string(),
  chunks: z.array(z.object({ ts: z.number(), data: z.string().max(65536) })).max(1000),
  final: z.boolean(),
});

export const agentQueueUpdatedSchema = z.object({
  type: z.literal('agent:queue:updated'),
  machineId: z.string(),
  queue: z.array(queueTaskSchema),
});

// ═══════════════════════════════════════════════════════════════
// Agent view (background) sessions
// Live output of an attached session reuses agent:session:output
// (sessionId = claude sessionId); input reuses hub:session:input.
// ═══════════════════════════════════════════════════════════════

export const attentionStateSchema = z.enum([
  'working',
  'awaiting_reply',
  'awaiting_approval',
  'idle_done',
  'errored',
  'stalled',
  'ended',
]);
export type AttentionState = z.infer<typeof attentionStateSchema>;

export const attentionReasonSchema = z.enum([
  'stop_question',
  'stop_done',
  'terminal_marker',
  'idle_prompt',
  'agent_needs_input',
  'agent_completed',
  'elicitation',
  'permission_prompt',
  'waiting_for',
  'stop_failure',
  'stall',
]);
export type AttentionReason = z.infer<typeof attentionReasonSchema>;

export const attentionResolutionSchema = z.enum([
  'replied',
  'auto_continued',
  'user_typed',
  'dismissed',
  'superseded',
  'ended',
]);
export type AttentionResolution = z.infer<typeof attentionResolutionSchema>;

export const attentionItemSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string(),
  machineId: z.string(),
  state: attentionStateSchema,
  reason: attentionReasonSchema,
  summary: z.string().max(500),
  lastAssistantMessage: z.string().max(8000).optional(),
  notificationType: z.string().optional(),
  waitingFor: z.string().nullable().optional(),
  error: z.string().optional(),
  autoContinueCount: z.number().int().min(0),
  createdAt: z.number().int(),
  resolvedAt: z.number().int().optional(),
  resolution: attentionResolutionSchema.optional(),
});
export type AttentionItem = z.infer<typeof attentionItemSchema>;

// Claude Code hook payloads (parsed in hub routes/hooks.ts)
export const stopHookSchema = z
  .object({
    session_id: z.string().uuid(),
    stop_hook_active: z.boolean().default(false),
    last_assistant_message: z.string().optional(),
    background_tasks: z.array(z.object({ status: z.string().optional() }).passthrough()).optional(),
  })
  .passthrough();
export type StopHookPayload = z.infer<typeof stopHookSchema>;

export const stopFailureHookSchema = z
  .object({
    session_id: z.string().uuid(),
    error: z.string(),
    error_details: z.unknown().optional(),
    last_assistant_message: z.string().optional(),
  })
  .passthrough();
export type StopFailureHookPayload = z.infer<typeof stopFailureHookSchema>;

export const sessionEndHookSchema = z
  .object({
    session_id: z.string().uuid(),
    reason: z.string(),
  })
  .passthrough();
export type SessionEndHookPayload = z.infer<typeof sessionEndHookSchema>;

export const userPromptSubmitHookSchema = z
  .object({ session_id: z.string().uuid(), prompt: z.string() })
  .passthrough();
export type UserPromptSubmitHookPayload = z.infer<typeof userPromptSubmitHookSchema>;

export const notificationHookSchema = z
  .object({
    session_id: z.string().uuid(),
    notification_type: z.string(),
    message: z.string().optional(),
    title: z.string().optional(),
  })
  .passthrough();
export type NotificationHookPayload = z.infer<typeof notificationHookSchema>;

export const agentViewSessionSchema = z.object({
  sessionId: z.string().uuid(),
  kind: z.string(),
  status: z.string(),
  name: z.string().optional(),
  cwd: z.string(),
  startedAt: z.number(),
  pid: z.number().int().optional(),
  attachable: z.boolean().optional(),
  // Claude's own agent-view state string (done/blocked/failed/working/...); unknown values must not fail parsing.
  state: z.string().optional(),
  waitingFor: z.string().nullable().optional(),
});
export type AgentViewSessionInfo = z.infer<typeof agentViewSessionSchema>;

export const agentBgSessionsSchema = z.object({
  type: z.literal('agent:bgsessions'),
  machineId: z.string(),
  sessions: z.array(agentViewSessionSchema).max(200),
  at: z.number(),
});
export type AgentBgSessionsMessage = z.infer<typeof agentBgSessionsSchema>;

export const agentBgStartedSchema = z.object({
  type: z.literal('agent:bg:started'),
  requestId: z.string(),
  machineId: z.string(),
  sessionId: z.string().uuid().optional(),
  name: z.string().optional(),
  cwd: z.string(),
});
export type AgentBgStartedMessage = z.infer<typeof agentBgStartedSchema>;

export const agentBgAttachedSchema = z.object({
  type: z.literal('agent:bg:attached'),
  sessionId: z.string().uuid(),
  /** true when the attach client is size-neutral (ignore-size) and the view may be cropped */
  sharedSize: z.boolean().optional(),
  /** mode of the live attach; may differ from the requested mode when the session was already attached */
  mode: z.enum(['control', 'readonly']).optional(),
});
export type AgentBgAttachedMessage = z.infer<typeof agentBgAttachedSchema>;

export const agentBgDetachedSchema = z.object({
  type: z.literal('agent:bg:detached'),
  sessionId: z.string().uuid(),
  reason: z.enum(['requested', 'exited', 'error']),
});
export type AgentBgDetachedMessage = z.infer<typeof agentBgDetachedSchema>;

export const agentBgErrorSchema = z.object({
  type: z.literal('agent:bg:error'),
  requestId: z.string().optional(),
  sessionId: z.string().optional(),
  op: z.enum(['start', 'attach', 'detach', 'stop', 'list']),
  message: z.string().max(500),
});
export type AgentBgErrorMessage = z.infer<typeof agentBgErrorSchema>;

export const hubBgStartSchema = z.object({
  type: z.literal('hub:bg:start'),
  requestId: z.string(),
  prompt: z.string().min(1).max(65536),
  cwd: z.string().refine((p) => p.startsWith('/'), { message: 'cwd must be absolute' }),
});
export type HubBgStartMessage = z.infer<typeof hubBgStartSchema>;

export const hubBgAttachSchema = z.object({
  type: z.literal('hub:bg:attach'),
  sessionId: z.string().uuid(),
  cols: z.number().int().min(20).max(500).optional(),
  rows: z.number().int().min(5).max(200).optional(),
  /** 'readonly' attaches with -r; default 'control' */
  mode: z.enum(['control', 'readonly']).optional(),
});
export type HubBgAttachMessage = z.infer<typeof hubBgAttachSchema>;

export const hubBgDetachSchema = z.object({
  type: z.literal('hub:bg:detach'),
  sessionId: z.string().uuid(),
});
export type HubBgDetachMessage = z.infer<typeof hubBgDetachSchema>;

export const hubBgStopSchema = z.object({
  type: z.literal('hub:bg:stop'),
  sessionId: z.string().uuid(),
});
export type HubBgStopMessage = z.infer<typeof hubBgStopSchema>;

export const agentBgRepliedSchema = z.object({
  type: z.literal('agent:bg:replied'),
  sessionId: z.string().uuid(),
  ok: z.boolean(),
  forkedSessionId: z.string().uuid().optional(),
  error: z.string().max(500).optional(),
});
export type AgentBgRepliedMessage = z.infer<typeof agentBgRepliedSchema>;

export const hubBgReplySchema = z.object({
  type: z.literal('hub:bg:reply'),
  sessionId: z.string().uuid(),
  text: z.string().min(1).max(65536),
});
export type HubBgReplyMessage = z.infer<typeof hubBgReplySchema>;

// Driven sessions (driver): launched only after a fresh subscription-auth check on the agent.
export const hubDrivenStartSchema = z.object({
  type: z.literal('hub:driven:start'),
  requestId: z.string().uuid(),
  prompt: z.string().min(1).max(65536),
  cwd: z
    .string()
    .refine((p) => p.startsWith('/'), { message: 'cwd must be absolute' })
    .refine((p) => !p.split('/').includes('..'), { message: "cwd must not contain '..'" }),
});
export type HubDrivenStartMessage = z.infer<typeof hubDrivenStartSchema>;

export const agentDrivenStartedSchema = z.object({
  type: z.literal('agent:driven:started'),
  requestId: z.string().uuid(),
  /** The Claude session id, which is also the claudeHQ session id for agent-view sessions. */
  sessionId: z.string().uuid(),
  cwd: z.string(),
});
export type AgentDrivenStartedMessage = z.infer<typeof agentDrivenStartedSchema>;

export const drivenLaunchErrorReasonSchema = z.enum(['auth', 'rejected', 'start', 'unresolved']);
export type DrivenLaunchErrorReason = z.infer<typeof drivenLaunchErrorReasonSchema>;

export const agentDrivenErrorSchema = z.object({
  type: z.literal('agent:driven:error'),
  requestId: z.string().uuid(),
  reason: drivenLaunchErrorReasonSchema,
  message: z.string().max(500),
});
export type AgentDrivenErrorMessage = z.infer<typeof agentDrivenErrorSchema>;

export const transcriptMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'tool']),
  text: z.string().max(8000),
  toolName: z.string().max(200).optional(),
  ts: z.number().int().optional(),
});
export type TranscriptMessage = z.infer<typeof transcriptMessageSchema>;

export const hubSessionTranscriptSchema = z.object({
  type: z.literal('hub:session:transcript'),
  requestId: z.string().min(1).max(100),
  sessionId: z.string().uuid(),
  limit: z.number().int().min(1).max(500).default(100),
});
export type HubSessionTranscriptMessage = z.infer<typeof hubSessionTranscriptSchema>;

export const agentSessionTranscriptSchema = z.object({
  type: z.literal('agent:session:transcript'),
  requestId: z.string().min(1).max(100),
  sessionId: z.string().uuid(),
  ok: z.boolean(),
  messages: z.array(transcriptMessageSchema).max(500).default([]),
  truncated: z.boolean().optional(),
  error: z.string().max(500).optional(),
});
export type AgentSessionTranscriptMessage = z.infer<typeof agentSessionTranscriptSchema>;

export const hubSessionRehostSchema = z.object({
  type: z.literal('hub:session:rehost'),
  requestId: z.string().min(1).max(100),
  sessionId: z.string().uuid(),
});
export type HubSessionRehostMessage = z.infer<typeof hubSessionRehostSchema>;

export const agentSessionRehostedSchema = z.object({
  type: z.literal('agent:session:rehosted'),
  requestId: z.string().min(1).max(100),
  sessionId: z.string().uuid(),
  ok: z.boolean(),
  error: z.string().max(500).optional(),
});
export type AgentSessionRehostedMessage = z.infer<typeof agentSessionRehostedSchema>;

export const hubSessionResizeSchema = z.object({
  type: z.literal('hub:session:resize'),
  sessionId: z.string(),
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
});
export type HubSessionResizeMessage = z.infer<typeof hubSessionResizeSchema>;

export const hubSessionFitSchema = z.object({
  type: z.literal('hub:session:fit'),
  sessionId: z.string(),
});
export type HubSessionFitMessage = z.infer<typeof hubSessionFitSchema>;

export const attentionUpsertedSchema = z.object({
  type: z.literal('attention:upserted'),
  item: attentionItemSchema,
});
export type AttentionUpsertedMessage = z.infer<typeof attentionUpsertedSchema>;

export const attentionResolvedSchema = z.object({
  type: z.literal('attention:resolved'),
  id: z.string().uuid(),
  resolution: attentionResolutionSchema.optional(),
});
export type AttentionResolvedMessage = z.infer<typeof attentionResolvedSchema>;

export const sessionResizeSchema = z.object({
  type: z.literal('session:resize'),
  sessionId: z.string(),
  cols: z.number().int().min(20).max(500),
  rows: z.number().int().min(5).max(200),
  claim: z.boolean().optional(),
});
export type SessionResizeMessage = z.infer<typeof sessionResizeSchema>;

export const sessionInputSchema = z.object({
  type: z.literal('session:input'),
  sessionId: z.string(),
  input: z.string().min(1).max(65536),
});
export type SessionInputMessage = z.infer<typeof sessionInputSchema>;

export const sessionViewerModeSchema = z.object({
  type: z.literal('session:viewer-mode'),
  sessionId: z.string(),
  readonly: z.boolean(),
});
export type SessionViewerModeMessage = z.infer<typeof sessionViewerModeSchema>;

export const sessionAckSchema = z.object({
  type: z.literal('session:ack'),
  sessionId: z.string(),
  bytes: z
    .number()
    .int()
    .min(0)
    .max(16 * 1024 * 1024),
});
export type SessionAckMessage = z.infer<typeof sessionAckSchema>;

export const hubSessionFlowSchema = z.object({
  type: z.literal('hub:session:flow'),
  sessionId: z.string(),
  paused: z.boolean(),
});
export type HubSessionFlowMessage = z.infer<typeof hubSessionFlowSchema>;

export const agentSessionFactsSchema = z.object({
  type: z.literal('agent:session:facts'),
  sessionId: z.string(),
  branch: z.string().nullable().optional(),
  headSha: z.string().nullable().optional(),
  diff: z
    .object({
      filesChanged: z.number().int().nonnegative(),
      insertions: z.number().int().nonnegative(),
      deletions: z.number().int().nonnegative(),
    })
    .optional(),
});
export type AgentSessionFactsMessage = z.infer<typeof agentSessionFactsSchema>;

export const agentToHubSchema = z.discriminatedUnion('type', [
  agentRegisterSchema,
  agentHeartbeatSchema,
  agentSessionStartedSchema,
  agentSessionOutputSchema,
  agentSessionEndedSchema,
  agentRecordingUploadSchema,
  agentQueueUpdatedSchema,
  // Approvals (handlers land in E002)
  agentApprovalRequestMsg,
  // Workforce / workspace lifecycle
  agentWorkspaceReadyMsg,
  agentWorkspaceErrorMsg,
  // Container orchestration (handlers land in E007)
  agentContainerCreatedMsg,
  agentContainerStartedMsg,
  agentContainerStdoutMsg,
  agentContainerExitedMsg,
  agentContainerStatsMsg,
  agentContainerErrorMsg,
  // Agent view (background) sessions
  agentBgSessionsSchema,
  agentBgStartedSchema,
  agentBgAttachedSchema,
  agentBgDetachedSchema,
  agentBgErrorSchema,
  agentBgRepliedSchema,
  agentDrivenStartedSchema,
  agentDrivenErrorSchema,
  agentSessionTranscriptSchema,
  agentSessionRehostedSchema,
  agentSessionFactsSchema,
  agentAuthStatusSchema,
]);
export type AgentToHubMessage = z.infer<typeof agentToHubSchema>;

// ═══════════════════════════════════════════════════════════════
// Hub → Agent messages
// ═══════════════════════════════════════════════════════════════

export const hubSessionStartSchema = z.object({
  type: z.literal('hub:session:start'),
  sessionId: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  flags: z.array(z.string()).default([]),
});

export const hubSessionResumeSchema = z.object({
  type: z.literal('hub:session:resume'),
  sessionId: z.string(),
  prompt: z.string(),
  claudeSessionId: z.string(),
  cwd: z.string(),
});

export const hubSessionKillSchema = z.object({
  type: z.literal('hub:session:kill'),
  sessionId: z.string(),
});

export const hubSessionInputSchema = z.object({
  type: z.literal('hub:session:input'),
  sessionId: z.string(),
  input: z.string().max(65536),
});

export const hubQueueAddSchema = z.object({
  type: z.literal('hub:queue:add'),
  task: queueTaskSchema,
});

export const hubQueueRemoveSchema = z.object({
  type: z.literal('hub:queue:remove'),
  taskId: z.string(),
});

export const hubQueueReorderSchema = z.object({
  type: z.literal('hub:queue:reorder'),
  order: z.array(z.string()),
});

export const hubToAgentSchema = z.discriminatedUnion('type', [
  hubSessionStartSchema,
  hubSessionResumeSchema,
  hubSessionKillSchema,
  hubSessionInputSchema,
  hubQueueAddSchema,
  hubQueueRemoveSchema,
  hubQueueReorderSchema,
  // Approvals
  hubApprovalDecisionMsg,
  // Workforce / workspace lifecycle
  hubWorkspaceProvisionMsg,
  hubWorkspaceCleanupMsg,
  // Container orchestration
  hubContainerCreateMsg,
  hubContainerStopMsg,
  hubContainerRemoveMsg,
  // Agent view (background) sessions
  hubBgStartSchema,
  hubBgAttachSchema,
  hubBgDetachSchema,
  hubBgStopSchema,
  hubBgReplySchema,
  hubDrivenStartSchema,
  hubSessionTranscriptSchema,
  hubSessionRehostSchema,
  hubSessionResizeSchema,
  hubSessionFitSchema,
  hubSessionFlowSchema,
]);
export type HubToAgentMessage = z.infer<typeof hubToAgentSchema>;

// ═══════════════════════════════════════════════════════════════
// Hub → Dashboard messages
// ═══════════════════════════════════════════════════════════════

export const sessionOutputSchema = z.object({
  type: z.literal('session:output'),
  sessionId: z.string(),
  chunks: z.array(outputChunkSchema),
});

export const sessionUpdatedSchema = z.object({
  type: z.literal('session:updated'),
  session: sessionRecordSchema,
});

export const machineUpdatedSchema = z.object({
  type: z.literal('machine:updated'),
  machine: machineRecordSchema,
});

export const queueUpdatedSchema = z.object({
  type: z.literal('queue:updated'),
  machineId: z.string(),
  queue: z.array(queueTaskSchema),
});

export const notificationSchema = z.object({
  type: z.literal('notification'),
  notification: notificationRecordSchema,
});

export const agentSpawnedSchema = z.object({
  type: z.literal('agent:spawned'),
  agent: spawnedAgentRecordSchema,
});

export const agentRemovedSchema = z.object({
  type: z.literal('agent:removed'),
  agentId: z.string(),
});

export const prUpdatedSchema = z.object({
  type: z.literal('pr:updated'),
  prNumber: z.number().optional(),
  headBranch: z.string().optional(),
  status: z.enum(['merged', 'closed']).optional(),
  ciStatus: z.enum(['passing', 'failing']).optional(),
  reviewStatus: z.string().optional(),
});
export type PrUpdatedMessage = z.infer<typeof prUpdatedSchema>;

export const driverStateMessageSchema = z.object({
  type: z.literal('driver:state'),
  state: driverStateSnapshotSchema,
});
export type DriverStateMessage = z.infer<typeof driverStateMessageSchema>;

export const driverProjectMessageSchema = z.object({
  type: z.literal('driver:project'),
  project: projectStateSnapshotSchema,
});
export type DriverProjectMessage = z.infer<typeof driverProjectMessageSchema>;

export const driverHeldMessageSchema = z.object({
  type: z.literal('driver:held'),
  item: heldItemSchema,
});
export type DriverHeldMessage = z.infer<typeof driverHeldMessageSchema>;

export const hubToDashboardSchema = z.discriminatedUnion('type', [
  sessionOutputSchema,
  sessionUpdatedSchema,
  machineUpdatedSchema,
  queueUpdatedSchema,
  notificationSchema,
  agentSpawnedSchema,
  agentRemovedSchema,
  prUpdatedSchema,
  // Approval lifecycle fan-out to dashboards
  approvalRequestedMsg,
  approvalResolvedMsg,
  approvalCountMsg,
  // Attention inbox
  attentionUpsertedSchema,
  attentionResolvedSchema,
  // Driver state
  driverStateMessageSchema,
  driverProjectMessageSchema,
  driverHeldMessageSchema,
]);
export type HubToDashboardMessage = z.infer<typeof hubToDashboardSchema>;

// ═══════════════════════════════════════════════════════════════
// Dashboard → Hub messages
// ═══════════════════════════════════════════════════════════════

export const resourceTypeSchema = z.enum(['session', 'machine', 'queue']);
export type ResourceType = z.infer<typeof resourceTypeSchema>;

export const subscribeSchema = z.object({
  type: z.literal('subscribe'),
  resource: resourceTypeSchema,
  id: z.string().optional(),
});

export const unsubscribeSchema = z.object({
  type: z.literal('unsubscribe'),
  resource: resourceTypeSchema,
  id: z.string().optional(),
});

export const dashboardToHubSchema = z.discriminatedUnion('type', [
  subscribeSchema,
  unsubscribeSchema,
  sessionResizeSchema,
  sessionInputSchema,
  sessionViewerModeSchema,
  sessionAckSchema,
]);
export type DashboardToHubMessage = z.infer<typeof dashboardToHubSchema>;
