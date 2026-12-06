import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPaidAuthEnvVar } from '@chq/shared';
import { buildAgentContainerEnv } from '../container-env.js';

const names = (env: string[]): string[] => env.map((e) => e.slice(0, e.indexOf('=')));

describe('buildAgentContainerEnv', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('contains no paid-auth variable even when the hub has ANTHROPIC_API_KEY set', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-secret');
    const env = buildAgentContainerEnv({
      machineId: 'm1',
      hubUrl: 'ws://hub:7700/ws/agent',
      agentToken: 't',
    });
    expect(names(env).filter(isPaidAuthEnvVar)).toEqual([]);
    expect(env.join('\n')).not.toContain('sk-ant-secret');
  });

  it('sets machine id, hub url and default cwd', () => {
    expect(buildAgentContainerEnv({ machineId: 'm1', hubUrl: 'ws://hub:7700/ws/agent' })).toEqual([
      'CHQ_AGENT_MACHINE_ID=m1',
      'CHQ_AGENT_HUB_URL=ws://hub:7700/ws/agent',
      'CHQ_AGENT_DEFAULT_CWD=/workspace',
    ]);
  });

  it('includes the agent token only when given and non-empty', () => {
    const o = { machineId: 'm1', hubUrl: 'u' };
    expect(buildAgentContainerEnv({ ...o, agentToken: 'tok' })).toContain('CHQ_AGENT_TOKEN=tok');
    expect(names(buildAgentContainerEnv({ ...o, agentToken: '' }))).not.toContain(
      'CHQ_AGENT_TOKEN',
    );
    expect(names(buildAgentContainerEnv(o))).not.toContain('CHQ_AGENT_TOKEN');
  });
});
