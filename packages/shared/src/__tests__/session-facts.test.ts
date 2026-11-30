import { describe, it, expect } from 'vitest';
import { agentSessionFactsSchema, agentToHubSchema } from '../protocol.js';
import { sessionRecordSchema } from '../types.js';

describe('agent:session:facts', () => {
  it('parses with all fields', () => {
    const m = {
      type: 'agent:session:facts',
      sessionId: 's1',
      branch: 'feat/x',
      headSha: 'abc123',
      diff: { filesChanged: 3, insertions: 10, deletions: 2 },
    };
    expect(agentSessionFactsSchema.parse(m)).toEqual(m);
  });

  it('parses with only sessionId', () => {
    expect(agentSessionFactsSchema.safeParse({ type: 'agent:session:facts', sessionId: 's1' }).success).toBe(true);
  });

  it('parses with null branch', () => {
    const r = agentSessionFactsSchema.safeParse({ type: 'agent:session:facts', sessionId: 's1', branch: null, headSha: null });
    expect(r.success).toBe(true);
  });

  it('rejects negative diff counts', () => {
    for (const k of ['filesChanged', 'insertions', 'deletions']) {
      const diff = { filesChanged: 1, insertions: 1, deletions: 1, [k]: -1 };
      expect(agentSessionFactsSchema.safeParse({ type: 'agent:session:facts', sessionId: 's1', diff }).success).toBe(false);
    }
  });

  it('is accepted by agentToHubSchema', () => {
    expect(agentToHubSchema.safeParse({ type: 'agent:session:facts', sessionId: 's1', branch: 'main' }).success).toBe(true);
  });
});

describe('sessionRecordSchema session facts', () => {
  const base = { id: 's1', machine_id: 'm1', prompt: 'p', cwd: '/w', status: 'completed', created_at: 1 };

  it('accepts a record with the new fields', () => {
    const r = sessionRecordSchema.safeParse({
      ...base,
      branch: 'feat/x',
      head_sha: 'abc',
      diff_files: 3,
      diff_insertions: 10,
      diff_deletions: 2,
      outcome_summary: 'done',
      pr_url: 'https://example.com/pr/1',
      reviewed_at: 1700000000,
    });
    expect(r.success).toBe(true);
  });

  it('accepts a record without them', () => {
    expect(sessionRecordSchema.safeParse(base).success).toBe(true);
  });
});
