import { describe, it, expect } from 'vitest';
import { ZodError } from 'zod';
import {
  agentToHubSchema,
  hubToAgentSchema,
  hubToDashboardSchema,
  dashboardToHubSchema,
  hubDrivenStartSchema,
} from '../protocol.js';

describe('Agent → Hub protocol', () => {
  it('parses agent:register', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:register',
      machineId: 'studio-pc',
      version: '0.1.0',
      maxSessions: 2,
      os: 'linux',
    });
    expect(msg.type).toBe('agent:register');
    if (msg.type === 'agent:register') {
      expect(msg.machineId).toBe('studio-pc');
    }
  });

  it('parses agent:heartbeat', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:heartbeat',
      machineId: 'studio-pc',
      activeSessions: 1,
      cpuPercent: 45.2,
      memPercent: 62.1,
    });
    expect(msg.type).toBe('agent:heartbeat');
  });

  it('parses agent:session:output with chunks', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:session:output',
      sessionId: 'sess-001',
      chunks: [
        { ts: 0, data: 'Hello world' },
        { ts: 105, data: 'Processing...' },
      ],
    });
    expect(msg.type).toBe('agent:session:output');
    if (msg.type === 'agent:session:output') {
      expect(msg.chunks).toHaveLength(2);
    }
  });

  it('parses agent:session:ended with null claudeSessionId', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:session:ended',
      sessionId: 'sess-001',
      exitCode: 0,
      claudeSessionId: null,
    });
    if (msg.type === 'agent:session:ended') {
      expect(msg.claudeSessionId).toBeNull();
    }
  });

  it('rejects unknown message type', () => {
    expect(() => agentToHubSchema.parse({ type: 'agent:unknown', data: 'test' })).toThrow(ZodError);
  });

  it('rejects message with missing required fields', () => {
    expect(() => agentToHubSchema.parse({ type: 'agent:register' })).toThrow(ZodError);
  });
});

describe('Hub → Agent protocol', () => {
  it('parses hub:session:start with default flags', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:session:start',
      sessionId: 'sess-001',
      prompt: 'Fix the bug',
      cwd: '/home/user/project',
    });
    if (msg.type === 'hub:session:start') {
      expect(msg.flags).toEqual([]); // default
    }
  });

  it('parses hub:session:input', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:session:input',
      sessionId: 'sess-001',
      input: 'yes\n',
    });
    expect(msg.type).toBe('hub:session:input');
  });

  it('parses hub:queue:reorder', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:queue:reorder',
      order: ['task-3', 'task-1', 'task-2'],
    });
    if (msg.type === 'hub:queue:reorder') {
      expect(msg.order).toHaveLength(3);
    }
  });
});

describe('Hub → Dashboard protocol', () => {
  it('parses session:output', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'session:output',
      sessionId: 'sess-001',
      chunks: [{ ts: 0, data: 'output' }],
    });
    expect(msg.type).toBe('session:output');
  });

  it('parses session:updated with full session record', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'session:updated',
      session: {
        id: 'sess-001',
        machine_id: 'studio-pc',
        prompt: 'Fix bug',
        cwd: '/project',
        status: 'running',
        created_at: 1710000000,
      },
    });
    expect(msg.type).toBe('session:updated');
  });

  it('parses machine:updated', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'machine:updated',
      machine: {
        id: 'studio-pc',
        last_seen: 1710000000,
        status: 'online',
      },
    });
    expect(msg.type).toBe('machine:updated');
  });
});

describe('Dashboard → Hub protocol', () => {
  it('parses subscribe', () => {
    const msg = dashboardToHubSchema.parse({
      type: 'subscribe',
      resource: 'session',
      id: 'sess-001',
    });
    expect(msg.type).toBe('subscribe');
    if (msg.type === 'subscribe') {
      expect(msg.resource).toBe('session');
    }
  });

  it('parses subscribe without id (all resources)', () => {
    const msg = dashboardToHubSchema.parse({
      type: 'subscribe',
      resource: 'machine',
    });
    if (msg.type === 'subscribe') {
      expect(msg.id).toBeUndefined();
    }
  });

  it('rejects invalid resource type', () => {
    expect(() =>
      dashboardToHubSchema.parse({
        type: 'subscribe',
        resource: 'invalid',
      }),
    ).toThrow(ZodError);
  });
});

// ─────────────────────────────────────────────────────────────
// HI-01: approval + workforce schemas must be members of the
// top-level discriminated unions (sprint-012 / story 012-001)
// ─────────────────────────────────────────────────────────────

describe('Agent → Hub protocol — approvals and workforce (HI-01)', () => {
  it('parses agent:approval:request via agentToHubSchema', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:approval:request',
      approvalId: 'ap-1',
      sessionId: 'sess-1',
      requestType: 'permission',
      toolName: 'Bash',
      toolInput: 'ls -la',
      source: 'hook',
    });
    expect(msg.type).toBe('agent:approval:request');
  });

  it('parses agent:workspace:ready via agentToHubSchema', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:workspace:ready',
      workspaceId: 'ws-1',
      path: '/tmp/ws-1',
      branch: 'main',
      diskUsageBytes: 1024,
    });
    expect(msg.type).toBe('agent:workspace:ready');
  });

  it('parses agent:container:created via agentToHubSchema', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:container:created',
      jobId: 'job-1',
      containerId: 'ctr-abcdef',
    });
    expect(msg.type).toBe('agent:container:created');
  });

  it('parses agent:container:exited with commitHash null', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:container:exited',
      jobId: 'job-1',
      containerId: 'ctr-abcdef',
      exitCode: 0,
      commitHash: null,
      filesChanged: 3,
      branch: 'feature/x',
    });
    expect(msg.type).toBe('agent:container:exited');
    if (msg.type === 'agent:container:exited') {
      expect(msg.commitHash).toBeNull();
    }
  });
});

describe('Hub → Agent protocol — approvals and workforce (HI-01)', () => {
  it('parses hub:approval:decision via hubToAgentSchema', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:approval:decision',
      approvalId: 'ap-1',
      sessionId: 'sess-1',
      decision: 'approve',
      responseText: 'ok',
    });
    expect(msg.type).toBe('hub:approval:decision');
  });

  it('parses hub:workspace:provision via hubToAgentSchema', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:workspace:provision',
      workspaceId: 'ws-1',
      repoUrl: 'git@github.com:a/b.git',
      branch: 'main',
      setupCommands: ['pnpm i'],
      clonePath: '/tmp/ws-1',
    });
    expect(msg.type).toBe('hub:workspace:provision');
  });

  it('parses hub:container:create via hubToAgentSchema', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:container:create',
      jobId: 'job-1',
      repoId: 'repo-1',
      repoUrl: 'git@github.com:a/b.git',
      branch: 'main',
      prompt: 'Fix the bug',
    });
    expect(msg.type).toBe('hub:container:create');
  });
});

describe('Hub → Dashboard protocol — approvals (HI-01)', () => {
  it('parses approval:requested via hubToDashboardSchema', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'approval:requested',
      approval: {
        id: 'ap-1',
        session_id: 'sess-1',
        machine_id: 'studio-pc',
        request_type: 'permission',
        source: 'hook',
        risk_level: 'medium',
        status: 'pending',
        timeout_seconds: 300,
        timeout_action: 'deny',
        timeout_at: 1710000300,
        created_at: 1710000000,
      },
    });
    expect(msg.type).toBe('approval:requested');
  });

  it('parses approval:resolved via hubToDashboardSchema', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'approval:resolved',
      approvalId: 'ap-1',
      status: 'approved',
      resolvedBy: 'user-1',
    });
    expect(msg.type).toBe('approval:resolved');
  });

  it('parses approval:count via hubToDashboardSchema', () => {
    const msg = hubToDashboardSchema.parse({
      type: 'approval:count',
      pending: 3,
    });
    expect(msg.type).toBe('approval:count');
  });
});

describe('Agent view (bg) protocol', () => {
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  const session = { sessionId: uuid, kind: 'bg', status: 'running', cwd: '/w', startedAt: 1 };

  it('parses agent:bgsessions', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:bgsessions',
      machineId: 'm',
      sessions: [session],
      at: 1,
    });
    expect(msg.type).toBe('agent:bgsessions');
  });
  it('rejects >200 sessions and non-uuid sessionId', () => {
    const base = { type: 'agent:bgsessions', machineId: 'm', at: 1 };
    expect(() => agentToHubSchema.parse({ ...base, sessions: Array(201).fill(session) })).toThrow(
      ZodError,
    );
    expect(() =>
      agentToHubSchema.parse({ ...base, sessions: [{ ...session, sessionId: 'x' }] }),
    ).toThrow(ZodError);
  });
  it('parses agent:bg:started/attached/detached/error', () => {
    expect(
      agentToHubSchema.parse({
        type: 'agent:bg:started',
        requestId: 'r',
        machineId: 'm',
        cwd: '/w',
      }).type,
    ).toBe('agent:bg:started');
    expect(agentToHubSchema.parse({ type: 'agent:bg:attached', sessionId: uuid }).type).toBe(
      'agent:bg:attached',
    );
    expect(
      agentToHubSchema.parse({ type: 'agent:bg:detached', sessionId: uuid, reason: 'exited' }).type,
    ).toBe('agent:bg:detached');
    expect(
      agentToHubSchema.parse({ type: 'agent:bg:error', op: 'stop', message: 'boom' }).type,
    ).toBe('agent:bg:error');
  });
  it('rejects bad detach reason, bad op, long message', () => {
    expect(() =>
      agentToHubSchema.parse({ type: 'agent:bg:detached', sessionId: uuid, reason: 'nope' }),
    ).toThrow(ZodError);
    expect(() =>
      agentToHubSchema.parse({ type: 'agent:bg:error', op: 'kill', message: 'x' }),
    ).toThrow(ZodError);
    expect(() =>
      agentToHubSchema.parse({ type: 'agent:bg:error', op: 'start', message: 'x'.repeat(501) }),
    ).toThrow(ZodError);
  });
  it('parses hub:bg:* messages', () => {
    expect(
      hubToAgentSchema.parse({ type: 'hub:bg:start', requestId: 'r', prompt: 'hi', cwd: '/w' })
        .type,
    ).toBe('hub:bg:start');
    expect(
      hubToAgentSchema.parse({ type: 'hub:bg:attach', sessionId: uuid, cols: 80, rows: 24 }).type,
    ).toBe('hub:bg:attach');
    expect(hubToAgentSchema.parse({ type: 'hub:bg:detach', sessionId: uuid }).type).toBe(
      'hub:bg:detach',
    );
    expect(hubToAgentSchema.parse({ type: 'hub:bg:stop', sessionId: uuid }).type).toBe(
      'hub:bg:stop',
    );
  });
  it('rejects invalid hub:bg:* messages', () => {
    expect(() =>
      hubToAgentSchema.parse({
        type: 'hub:bg:start',
        requestId: 'r',
        prompt: 'hi',
        cwd: 'rel/dir',
      }),
    ).toThrow(ZodError);
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:bg:start', requestId: 'r', prompt: '', cwd: '/w' }),
    ).toThrow(ZodError);
    expect(() => hubToAgentSchema.parse({ type: 'hub:bg:attach', sessionId: 'nope' })).toThrow(
      ZodError,
    );
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:bg:attach', sessionId: uuid, cols: 10 }),
    ).toThrow(ZodError);
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:bg:attach', sessionId: uuid, rows: 201 }),
    ).toThrow(ZodError);
    expect(() => hubToAgentSchema.parse({ type: 'hub:bg:stop', sessionId: 'nope' })).toThrow(
      ZodError,
    );
  });
});

describe('session transcript protocol (SA-1)', () => {
  const sid = '123e4567-e89b-42d3-a456-426614174000';
  it('parses hub:session:transcript with default limit', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:session:transcript',
      requestId: 'r1',
      sessionId: sid,
    });
    expect(msg.type).toBe('hub:session:transcript');
    if (msg.type === 'hub:session:transcript') expect(msg.limit).toBe(100);
  });
  it('parses agent:session:transcript', () => {
    const msg = agentToHubSchema.parse({
      type: 'agent:session:transcript',
      requestId: 'r1',
      sessionId: sid,
      ok: true,
      messages: [
        { role: 'user', text: 'hi', ts: 1700000000000 },
        { role: 'tool', text: 'x', toolName: 'Bash' },
      ],
    });
    expect(msg.type).toBe('agent:session:transcript');
  });
  it('rejects 501 messages and a non-uuid sessionId', () => {
    const messages = Array.from({ length: 501 }, () => ({ role: 'user' as const, text: 'x' }));
    expect(() =>
      agentToHubSchema.parse({
        type: 'agent:session:transcript',
        requestId: 'r',
        sessionId: sid,
        ok: true,
        messages,
      }),
    ).toThrow(ZodError);
    expect(() =>
      agentToHubSchema.parse({
        type: 'agent:session:transcript',
        requestId: 'r',
        sessionId: 'nope',
        ok: true,
      }),
    ).toThrow(ZodError);
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:session:transcript', requestId: 'r', sessionId: 'nope' }),
    ).toThrow(ZodError);
  });
});

describe('session rehost protocol (TP-2)', () => {
  const sid = '123e4567-e89b-42d3-a456-426614174000';
  it('parses hub:session:rehost', () => {
    const msg = hubToAgentSchema.parse({
      type: 'hub:session:rehost',
      requestId: 'r1',
      sessionId: sid,
    });
    expect(msg.type).toBe('hub:session:rehost');
  });
  it('parses agent:session:rehosted with and without error', () => {
    expect(
      agentToHubSchema.parse({
        type: 'agent:session:rehosted',
        requestId: 'r1',
        sessionId: sid,
        ok: true,
      }).type,
    ).toBe('agent:session:rehosted');
    expect(
      agentToHubSchema.parse({
        type: 'agent:session:rehosted',
        requestId: 'r1',
        sessionId: sid,
        ok: false,
        error: 'nope',
      }).type,
    ).toBe('agent:session:rehosted');
  });
  it('rejects bad ids, empty requestId and long errors', () => {
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:session:rehost', requestId: 'r', sessionId: 'nope' }),
    ).toThrow(ZodError);
    expect(() =>
      hubToAgentSchema.parse({ type: 'hub:session:rehost', requestId: '', sessionId: sid }),
    ).toThrow(ZodError);
    expect(() =>
      agentToHubSchema.parse({
        type: 'agent:session:rehosted',
        requestId: 'r',
        sessionId: sid,
        ok: false,
        error: 'x'.repeat(501),
      }),
    ).toThrow(ZodError);
    expect(() =>
      agentToHubSchema.parse({
        type: 'agent:session:rehosted',
        requestId: 'r',
        sessionId: 'nope',
        ok: true,
      }),
    ).toThrow(ZodError);
  });
});

describe('hubDrivenStartSchema', () => {
  const valid = {
    type: 'hub:driven:start',
    requestId: '44444444-4444-4444-8444-444444444444',
    prompt: 'run the track',
    cwd: '/home/dev/projects/demo',
  };

  it('accepts a valid message', () => {
    expect(hubDrivenStartSchema.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['a relative cwd', { cwd: 'rel/dir' }],
    ['a cwd with ..', { cwd: '/home/../etc' }],
    ['an empty prompt', { prompt: '' }],
    ['a 65537-char prompt', { prompt: 'x'.repeat(65537) }],
  ])('rejects %s', (_name, over) => {
    expect(hubDrivenStartSchema.safeParse({ ...valid, ...over }).success).toBe(false);
  });
});
