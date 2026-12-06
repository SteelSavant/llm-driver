import { describe, it, expect } from 'vitest';
import { PAID_AUTH_ENV_VARS, isPaidAuthEnvVar } from '../subscription-env.js';
import { agentRegisterSchema } from '../protocol.js';

describe('isPaidAuthEnvVar', () => {
  it.each([...PAID_AUTH_ENV_VARS])('flags listed variable %s', (name) => {
    expect(isPaidAuthEnvVar(name)).toBe(true);
  });

  it.each(['ANTHROPIC_MODEL', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_'])(
    'flags ANTHROPIC_ prefix %s',
    (name) => {
      expect(isPaidAuthEnvVar(name)).toBe(true);
    },
  );

  it.each(['CLAUDE_CODE_OAUTH_TOKEN', 'MY_ANTHROPIC_X', 'anthropic_api_key', 'PATH'])(
    'allows %s',
    (name) => {
      expect(isPaidAuthEnvVar(name)).toBe(false);
    },
  );
});

describe('agentRegisterSchema authUnsafe', () => {
  const base = {
    type: 'agent:register',
    machineId: 'm',
    version: '1',
    maxSessions: 1,
    os: 'linux',
  };

  it('parses without authUnsafe', () => {
    expect(agentRegisterSchema.parse(base).authUnsafe).toBeUndefined();
  });

  it('parses with authUnsafe', () => {
    expect(agentRegisterSchema.parse({ ...base, authUnsafe: true }).authUnsafe).toBe(true);
  });

  it('rejects a non-boolean authUnsafe', () => {
    expect(() => agentRegisterSchema.parse({ ...base, authUnsafe: 'yes' })).toThrow();
  });
});
