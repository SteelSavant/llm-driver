import { z } from 'zod';

// Hook payload for PreToolUse, sent by Claude Code before a tool call.
export const preToolUseHookSchema = z
  .object({
    session_id: z.string().uuid(),
    tool_name: z.string(),
    tool_input: z.unknown(),
  })
  .passthrough();
export type PreToolUseHookPayload = z.infer<typeof preToolUseHookSchema>;

// Claude Code's AskUserQuestion tool input.
export const askUserQuestionOptionSchema = z
  .object({
    label: z.string().min(1),
    description: z.string().optional(),
  })
  .passthrough();
export const askUserQuestionSchema = z
  .object({
    question: z.string().min(1),
    header: z.string().optional(),
    options: z.array(askUserQuestionOptionSchema),
    multiSelect: z.boolean().optional(),
  })
  .passthrough();
export const askUserQuestionInputSchema = z
  .object({
    questions: z.array(askUserQuestionSchema).min(1),
  })
  .passthrough();
export type AskUserQuestion = z.infer<typeof askUserQuestionSchema>;
export type AskUserQuestionInput = z.infer<typeof askUserQuestionInputSchema>;
