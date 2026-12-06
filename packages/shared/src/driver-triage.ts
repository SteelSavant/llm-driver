import { z } from 'zod';
import { askUserQuestionInputSchema } from './driver-hooks.js';

export const TRIAGE_CATEGORIES = [
  'next_track_offer',
  'followup_ticketing',
  'dirty_tree',
  'missing_prereq_fix',
  'design_question',
  'other',
] as const;
export const triageCategorySchema = z.enum(TRIAGE_CATEGORIES);
export type TriageCategory = z.infer<typeof triageCategorySchema>;

export const triageSourceSchema = z.enum(['rule', 'advisor', 'default']);
export type TriageSource = z.infer<typeof triageSourceSchema>;

export const triageAdvisorErrorSchema = z.enum([
  'absent',
  'unavailable',
  'timeout',
  'disconnected',
  'invalid_output',
]);
export type TriageAdvisorError = z.infer<typeof triageAdvisorErrorSchema>;

export const triageActionSchema = z.enum(['end_track', 'answer_not_now', 'hold']);
export type TriageAction = z.infer<typeof triageActionSchema>;

// One fixture file. The fixture export in DRV-014 emits this same shape.
export const triageFixtureSchema = z
  .object({
    description: z.string().min(1),
    input: askUserQuestionInputSchema,
    expected: z
      .object({
        category: triageCategorySchema,
        // null means no rule matches (the default or advisor path).
        ruleId: z.string().min(1).nullable(),
      })
      .strict(),
  })
  .strict();
export type TriageFixture = z.infer<typeof triageFixtureSchema>;
