import { z } from 'zod';
import { PROJECT_ID_PATTERN } from './driver-projects.js';

/** All timestamps in this file are integer epoch seconds. */

export const driverStopReasonSchema = z.enum(['weekly_limit', 'overage', 'manual']);
export type DriverStopReason = z.infer<typeof driverStopReasonSchema>;

export const driverStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('RUNNING') }).strict(),
  z.object({ state: z.literal('WAITING_RESET'), resumeAt: z.number().int() }).strict(),
  z.object({ state: z.literal('STOPPED'), reason: driverStopReasonSchema }).strict(),
]);
export type DriverState = z.infer<typeof driverStateSchema>;

export const driverStateSnapshotSchema = z
  .object({ driver: driverStateSchema, updatedAt: z.number().int() })
  .strict();
export type DriverStateSnapshot = z.infer<typeof driverStateSnapshotSchema>;

export const projectStateSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('IDLE') }).strict(),
  z.object({ state: z.literal('ACTIVE'), sessionId: z.string().min(1) }).strict(),
  z.object({ state: z.literal('HELD'), sessionId: z.string().min(1).nullable() }).strict(),
  z.object({ state: z.literal('EXHAUSTED') }).strict(),
]);
export type ProjectState = z.infer<typeof projectStateSchema>;

export const projectStateSnapshotSchema = z
  .object({
    projectId: z.string().regex(PROJECT_ID_PATTERN),
    project: projectStateSchema,
    updatedAt: z.number().int(),
  })
  .strict();
export type ProjectStateSnapshot = z.infer<typeof projectStateSnapshotSchema>;

export const holdReasonSchema = z.enum([
  'question',
  'danger',
  'review',
  'blocked',
  'preflight',
  'permission',
  'stalled',
]);
export type HoldReason = z.infer<typeof holdReasonSchema>;

export const holdResolutionSchema = z.enum(['answered', 'approved', 'released', 'discarded']);
export type HoldResolution = z.infer<typeof holdResolutionSchema>;

export const heldItemSchema = z
  .object({
    id: z.string().min(1),
    projectId: z.string().regex(PROJECT_ID_PATTERN),
    sessionId: z.string().min(1).nullable(),
    reason: holdReasonSchema,
    detail: z.record(z.string(), z.unknown()),
    createdAt: z.number().int(),
    resolvedAt: z.number().int().nullable(),
    resolution: holdResolutionSchema.nullable(),
  })
  .strict();
export type HeldItem = z.infer<typeof heldItemSchema>;

export const driverSessionSchema = z
  .object({
    /** claudeHQ session id. */
    sessionId: z.string().min(1),
    claudeSessionId: z.string().min(1).nullable(),
    projectId: z.string().regex(PROJECT_ID_PATTERN),
    machineId: z.string().min(1),
    startedAt: z.number().int(),
    endedAt: z.number().int().nullable(),
    outcome: z.string().min(1).nullable(),
  })
  .strict();
export type DriverSession = z.infer<typeof driverSessionSchema>;
