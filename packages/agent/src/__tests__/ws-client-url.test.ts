import { describe, it, expect } from 'vitest';
import { resolveAgentWsUrl } from '../ws-client.js';

describe('resolveAgentWsUrl', () => {
  it('appends /ws/agent to a bare hub origin', () => {
    expect(resolveAgentWsUrl('ws://10.10.50.220:7700')).toBe('ws://10.10.50.220:7700/ws/agent');
    expect(resolveAgentWsUrl('wss://claudehq.example.ts.net/')).toBe('wss://claudehq.example.ts.net/ws/agent');
  });

  it('keeps an explicit path', () => {
    expect(resolveAgentWsUrl('ws://hub:7700/ws/agent')).toBe('ws://hub:7700/ws/agent');
  });
});
