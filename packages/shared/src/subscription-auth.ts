import { z } from 'zod';

/** What `claude auth status` says about the login on a Machine. Only `subscription` may launch driven sessions. */
export const authStatusSchema = z.enum([
  'subscription',
  'api_key',
  'cloud_provider',
  'logged_out',
  'unknown',
]);
export type AuthStatus = z.infer<typeof authStatusSchema>;

/** Agent to hub: the result of an auth preflight, sent after each check and on reconnect. */
export const agentAuthStatusSchema = z.object({
  type: z.literal('agent:auth:status'),
  machineId: z.string(),
  authStatus: authStatusSchema,
  authUnsafe: z.boolean(),
  checkedAt: z.number().int(), // epoch seconds
});
export type AgentAuthStatusMessage = z.infer<typeof agentAuthStatusSchema>;
