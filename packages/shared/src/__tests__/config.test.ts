import { describe, it, expect } from 'vitest';
import { agentConfigSchema, hubConfigSchema, loadConfig } from '../config.js';

describe('HubConfig schema', () => {
  it('applies defaults for all optional fields', () => {
    const config = hubConfigSchema.parse({});
    expect(config.port).toBe(7700);
    expect(config.host).toBe('127.0.0.1');
    expect(config.logLevel).toBe('info');
    expect(config.databasePath).toBe('./data/db/chq.db');
    expect(config.recordingsPath).toBe('./data/recordings');
  });

  it('overrides defaults with provided values', () => {
    const config = hubConfigSchema.parse({ port: 8080, logLevel: 'debug' });
    expect(config.port).toBe(8080);
    expect(config.logLevel).toBe('debug');
  });

  it('rejects invalid log level', () => {
    expect(() => hubConfigSchema.parse({ logLevel: 'verbose' })).toThrow();
  });
});

describe('AgentConfig schema', () => {
  it('requires machineId and hubUrl', () => {
    expect(() => agentConfigSchema.parse({})).toThrow();
    expect(() => agentConfigSchema.parse({ machineId: 'pc' })).toThrow();
  });

  it('parses valid config with defaults', () => {
    const config = agentConfigSchema.parse({
      machineId: 'studio-pc',
      hubUrl: 'ws://100.64.0.1:7700',
    });
    expect(config.maxConcurrentSessions).toBe(2);
    expect(config.claudeBinary).toBe('claude');
    expect(config.defaultFlags).toEqual([]);
  });

  it('rejects invalid hubUrl', () => {
    expect(() =>
      agentConfigSchema.parse({ machineId: 'pc', hubUrl: 'not-a-url' }),
    ).toThrow();
  });

  it('rejects maxConcurrentSessions out of range', () => {
    expect(() =>
      agentConfigSchema.parse({
        machineId: 'pc',
        hubUrl: 'ws://host:7700',
        maxConcurrentSessions: 0,
      }),
    ).toThrow();
  });
});

describe('AgentConfig exposeDefaultTmuxSocket', () => {
  const base = { machineId: 'pc', hubUrl: 'ws://localhost:7700' };

  it('defaults to false', () => {
    expect(agentConfigSchema.parse(base).exposeDefaultTmuxSocket).toBe(false);
  });

  it('is true when set in the config object', () => {
    expect(agentConfigSchema.parse({ ...base, exposeDefaultTmuxSocket: true }).exposeDefaultTmuxSocket).toBe(true);
  });

  it('maps CHQ_AGENT_EXPOSE_DEFAULT_TMUX_SOCKET=true via loadConfig', () => {
    const prev = { ...process.env };
    try {
      process.env.CHQ_AGENT_MACHINE_ID = 'pc';
      process.env.CHQ_AGENT_HUB_URL = 'ws://localhost:7700';
      process.env.CHQ_AGENT_EXPOSE_DEFAULT_TMUX_SOCKET = 'true';
      expect(loadConfig(agentConfigSchema, undefined, 'CHQ_AGENT_').exposeDefaultTmuxSocket).toBe(true);
      process.env.CHQ_AGENT_EXPOSE_DEFAULT_TMUX_SOCKET = 'false';
      expect(loadConfig(agentConfigSchema, undefined, 'CHQ_AGENT_').exposeDefaultTmuxSocket).toBe(false);
    } finally {
      for (const k of Object.keys(process.env)) if (!(k in prev)) delete process.env[k];
      Object.assign(process.env, prev);
    }
  });
});
