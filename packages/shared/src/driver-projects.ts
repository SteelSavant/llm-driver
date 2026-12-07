import { z } from 'zod';

/** Project id: a lowercase slug. */
export const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
/** `--include` / `--exclude` values: a single token, so no free text reaches a launch prompt. */
export const STEERING_VALUE_PATTERN = /^[A-Za-z0-9_-]+$/;

export const steeringFlagSchema = z.enum(['--include', '--exclude', '--by']);
export const steeringBySchema = z.enum(['number', 'fewest', 'most']);

export const steeringFilterSchema = z.discriminatedUnion('flag', [
  z
    .object({
      flag: z.literal('--include'),
      value: z.string().regex(STEERING_VALUE_PATTERN),
    })
    .strict(),
  z
    .object({
      flag: z.literal('--exclude'),
      value: z.string().regex(STEERING_VALUE_PATTERN),
    })
    .strict(),
  z.object({ flag: z.literal('--by'), value: steeringBySchema }).strict(),
]);
export type SteeringFilter = z.infer<typeof steeringFilterSchema>;

export const projectConfigSchema = z
  .object({
    id: z.string().regex(PROJECT_ID_PATTERN),
    machine: z.string().min(1),
    path: z.string().refine((p) => p.startsWith('/'), { message: 'path must be absolute' }),
    priority: z.number().int(),
    enabled: z.boolean().default(true),
    requires: z.array(z.string().min(1)).default([]),
    steering: z.array(steeringFilterSchema).default([]),
  })
  .strict();
export type ProjectConfig = z.infer<typeof projectConfigSchema>;

export const projectsFileSchema = z
  .object({
    projects: z.array(projectConfigSchema).default([]),
  })
  .strict();

export const projectPatchSchema = z
  .object({
    priority: z.number().int().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .refine((p) => p.priority !== undefined || p.enabled !== undefined, {
    message: 'patch must set priority or enabled',
  });
export type ProjectPatch = z.infer<typeof projectPatchSchema>;
