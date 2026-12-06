import { isPaidAuthEnvVar } from '@chq/shared';

/** Agent-only secrets that must never reach a child process. */
export const AGENT_ONLY_ENV = ['CHQ_AGENT_TOKEN'] as const;

/**
 * Builds the environment for a child process: copies `base`, drops agent-only
 * secrets, paid-auth variables (API keys, alternative providers) and undefined values, then merges `extra` (which cannot reintroduce them).
 * CHQ_HOOK_TOKEN and CHQ_MACHINE_ID are kept: Claude Code hooks interpolate them.
 * @param base - source environment
 * @param extra - overrides merged last
 * @returns a string-only environment
 */
export function childEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra?: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const source of [base, extra ?? {}]) {
    for (const [key, value] of Object.entries(source)) {
      if (value === undefined) continue;
      if ((AGENT_ONLY_ENV as readonly string[]).includes(key)) continue;
      if (isPaidAuthEnvVar(key)) continue;
      out[key] = value;
    }
  }
  return out;
}
