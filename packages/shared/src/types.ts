import { z } from 'zod';
import { authStatusSchema } from './subscription-auth.js';

// -- Session Status --
export const sessionStatusSchema = z.enum([
  'queued',
  'blocked',
  'running',
  'completed',
  'failed',
  'cancelled',
]);
export type SessionStatus = z.infer<typeof sessionStatusSchema>;

// -- Session Record --
export const sessionRecordSchema = z.object({
  id: z.string(),
  machine_id: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  flags: z.array(z.string()).optional(),
  status: sessionStatusSchema,
  pid: z.number().optional(),
  exit_code: z.number().optional(),
  claude_session_id: z.string().optional(),
  parent_session_id: z.string().optional(),
  started_at: z.number().optional(),
  ended_at: z.number().optional(),
  last_activity_at: z.number().optional(),
  recording_path: z.string().optional(),
  recording_size_bytes: z.number().optional(),
  recording_chunk_count: z.number().optional(),
  // CAP-010: session tags for filtering + policy matching
  tags: z.array(z.string()).optional(),
  // Agent-view (claude --bg) sessions ingested from agents
  source: z.enum(['hub', 'agent_view']).optional(),
  kind: z.string().optional(),
  display_name: z.string().optional(),
  agent_status: z.string().optional(),
  attachable: z.boolean().optional(),
  // Attention engine state (sessions.attention_state); omitted when NULL
  attention_state: z.string().optional(),
  // Session facts (agent:session:facts): branch, diff stats, outcome, PR link, review time
  branch: z.string().optional(),
  head_sha: z.string().optional(),
  diff_files: z.number().int().optional(),
  diff_insertions: z.number().int().optional(),
  diff_deletions: z.number().int().optional(),
  outcome_summary: z.string().optional(),
  pr_url: z.string().optional(),
  reviewed_at: z.number().optional(),
  created_at: z.number(),
});
export type SessionRecord = z.infer<typeof sessionRecordSchema>;

// -- Machine Status --
export const machineStatusSchema = z.enum(['online', 'offline']);
export type MachineStatus = z.infer<typeof machineStatusSchema>;

// -- Machine Record --
export const machineRecordSchema = z.object({
  id: z.string(),
  display_name: z.string().optional(),
  last_seen: z.number(),
  status: machineStatusSchema,
  max_sessions: z.number().default(2),
  meta: z
    .object({
      version: z.string(),
      os: z.string(),
      arch: z.string(),
    })
    .optional(),
  auth_status: authStatusSchema.optional(), // absent until the agent reports
  auth_unsafe: z.boolean().optional(),
  auth_checked_at: z.number().optional(), // epoch seconds
});
export type MachineRecord = z.infer<typeof machineRecordSchema>;

// -- Queue Task --
export const queueTaskSchema = z.object({
  id: z.string(),
  machine_id: z.string(),
  prompt: z.string(),
  cwd: z.string(),
  flags: z.array(z.string()).optional(),
  priority: z.number().default(100),
  position: z.number(),
  created_at: z.number(),
});
export type QueueTask = z.infer<typeof queueTaskSchema>;

// -- Notification Record --
export const notificationRecordSchema = z.object({
  id: z.string(),
  session_id: z.string().optional(),
  type: z.string(),
  channel: z.string(),
  payload: z.string(),
  sent_at: z.number(),
  delivered: z.boolean().default(false),
});
export type NotificationRecord = z.infer<typeof notificationRecordSchema>;

// -- Spawned Agent Status --
export const spawnedAgentStatusSchema = z.enum([
  'creating',
  'starting',
  'running',
  'stopping',
  'stopped',
  'error',
  'removed',
]);
export type SpawnedAgentStatus = z.infer<typeof spawnedAgentStatusSchema>;

// -- Spawned Agent Record --
export const spawnedAgentRecordSchema = z.object({
  id: z.string(),
  container_id: z.string().optional(),
  repo_id: z.string().optional(),
  repo_url: z.string(),
  branch: z.string().default('main'),
  worktree_path: z.string().optional(),
  status: spawnedAgentStatusSchema,
  error_message: z.string().optional(),
  created_at: z.number(),
  started_at: z.number().optional(),
  stopped_at: z.number().optional(),
});
export type SpawnedAgentRecord = z.infer<typeof spawnedAgentRecordSchema>;
