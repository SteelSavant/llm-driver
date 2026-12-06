export interface AgentContainerEnvOptions {
  machineId: string;
  hubUrl: string;
  agentToken?: string;
}

/**
 * Environment for a spawned agent container. Never reads `process.env` and never
 * includes API keys or provider variables: `claude` in a container uses the
 * subscription login only.
 * @param o - machine id, hub URL and optional agent token
 * @returns `NAME=value` entries for the container
 */
export function buildAgentContainerEnv(o: AgentContainerEnvOptions): string[] {
  const env = [
    `CHQ_AGENT_MACHINE_ID=${o.machineId}`,
    `CHQ_AGENT_HUB_URL=${o.hubUrl}`,
    'CHQ_AGENT_DEFAULT_CWD=/workspace',
  ];
  if (o.agentToken) env.push(`CHQ_AGENT_TOKEN=${o.agentToken}`);
  return env;
}
