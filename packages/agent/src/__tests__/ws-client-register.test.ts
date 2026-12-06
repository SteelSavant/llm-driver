import { describe, it, expect } from 'vitest';
import { buildRegisterMessage } from '../ws-client.js';

const base = { machineId: 'm1', version: '0.1.0', maxSessions: 2, os: 'linux-x64' };

describe('buildRegisterMessage', () => {
  it('carries authUnsafe: true when the getter returns true', () => {
    expect(buildRegisterMessage({ ...base, authUnsafe: () => true })).toEqual({
      type: 'agent:register',
      ...base,
      authUnsafe: true,
    });
  });

  it('carries authUnsafe: false when the getter returns false', () => {
    expect(buildRegisterMessage({ ...base, authUnsafe: () => false }).authUnsafe).toBe(false);
  });

  it('re-reads the getter on every call, so reconnects see the current value', () => {
    let unsafe = false;
    const opts = { ...base, authUnsafe: () => unsafe };
    expect(buildRegisterMessage(opts).authUnsafe).toBe(false);
    unsafe = true;
    expect(buildRegisterMessage(opts).authUnsafe).toBe(true);
  });

  it('omits authUnsafe when no getter is given', () => {
    expect('authUnsafe' in buildRegisterMessage(base)).toBe(false);
  });
});
