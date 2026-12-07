import { z } from 'zod';

/** One row of `track_plan.py [--ready] [filters] tracks --json`. Extra fields are stripped (not strict): the planner may add fields. */
export const plannerTrackSummarySchema = z.object({
  key: z.string().min(1),
  name: z.string(),
  passes: z.boolean(),
  next: z.string().min(1).nullable(),
});
export type PlannerTrackSummary = z.infer<typeof plannerTrackSummarySchema>;

export const plannerTracksSchema = z.array(plannerTrackSummarySchema);
