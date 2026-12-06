import { describe, it, expect } from 'vitest';
import { agentToHubSchema, machineRecordSchema } from '../index.js';
import { authStatusSchema } from '../subscription-auth.js';

const msg = {
  type: 'agent:auth:status',
  machineId: 'm1',
  authStatus: 'subscription',
  authUnsafe: false,
  checkedAt: 1_700_000_000,
};

describe('agent:auth:status protocol message', () => {
  it('parses via agentToHubSchema', () => {
    expect(agentToHubSchema.parse(msg)).toEqual(msg);
  });

  it('rejects an unknown authStatus', () => {
    expect(() => agentToHubSchema.parse({ ...msg, authStatus: 'paid' })).toThrow();
  });

  it('lists the five statuses', () => {
    expect(authStatusSchema.options).toEqual([
      'subscription',
      'api_key',
      'cloud_provider',
      'logged_out',
      'unknown',
    ]);
  });
});

describe('machineRecordSchema auth fields', () => {
  it('accepts a record without auth fields and one with them', () => {
    const base = { id: 'm1', last_seen: 1, status: 'online' };
    expect(machineRecordSchema.parse(base).auth_status).toBeUndefined();
    const full = machineRecordSchema.parse({
      ...base,
      auth_status: 'api_key',
      auth_unsafe: true,
      auth_checked_at: 5,
    });
    expect(full.auth_status).toBe('api_key');
  });
});
