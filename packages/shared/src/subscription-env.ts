/** Variables that would make `claude` authenticate with something other than the subscription login. */
export const PAID_AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_BEDROCK_BASE_URL',
  'ANTHROPIC_VERTEX_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CODE_USE_FOUNDRY',
  'AWS_BEARER_TOKEN_BEDROCK',
] as const;

/** Every variable with this prefix is treated as paid-auth too. */
export const PAID_AUTH_ENV_PREFIX = 'ANTHROPIC_';

/**
 * Whether an environment variable name could switch `claude` to paid auth.
 * Case-sensitive: matches the listed names or anything starting with `ANTHROPIC_`.
 * @param name - environment variable name
 * @returns true when it must never reach `claude`
 */
export function isPaidAuthEnvVar(name: string): boolean {
  return (
    (PAID_AUTH_ENV_VARS as readonly string[]).includes(name) ||
    name.startsWith(PAID_AUTH_ENV_PREFIX)
  );
}
