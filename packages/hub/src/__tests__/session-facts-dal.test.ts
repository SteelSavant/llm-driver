import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { sessionRecordSchema } from '@chq/shared';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import type Database from 'better-sqlite3';

let db: Database.Database;
let dal: ReturnType<typeof createDAL>;

function seed(id: string, status: string, endedAt?: number): void {
  dal.insertSession({ id, machineId: 'pc-1', prompt: 'p', cwd: '/a', status });
  if (endedAt !== undefined) dal.updateSession(id, { endedAt });
}

beforeEach(() => {
  db = initDatabase(':memory:');
  dal = createDAL(db);
  dal.upsertMachine({ id: 'pc-1', lastSeen: 1710000000, status: 'online', maxSessions: 2 });
});

afterEach(() => {
  db.close();
});

describe('session facts DAL', () => {
  it('migration adds the fact columns', () => {
    const cols = (db.prepare('PRAGMA table_info(sessions)').all() as { name: string }[]).map((c) => c.name);
    for (const c of [
      'branch',
      'head_sha',
      'diff_files',
      'diff_insertions',
      'diff_deletions',
      'outcome_summary',
      'reviewed_at',
    ]) {
      expect(cols).toContain(c);
    }
    expect(cols).not.toContain('pr_url');
  });

  it('writes facts and partial updates keep other fields', () => {
    seed('s1', 'completed', 100);
    dal.updateSessionFacts('s1', {
      branch: 'feat/x',
      headSha: 'abc123',
      diff: { filesChanged: 3, insertions: 10, deletions: 2 },
    });
    expect(dal.getSession('s1')).toMatchObject({
      branch: 'feat/x',
      head_sha: 'abc123',
      diff_files: 3,
      diff_insertions: 10,
      diff_deletions: 2,
    });

    dal.updateSessionFacts('s1', { branch: 'feat/y' });
    expect(dal.getSession('s1')).toMatchObject({
      branch: 'feat/y',
      head_sha: 'abc123',
      diff_files: 3,
      diff_insertions: 10,
      diff_deletions: 2,
    });
  });

  it('stores outcome summary', () => {
    seed('s1', 'completed', 100);
    dal.updateSessionOutcome('s1', 'Fixed the bug');
    expect(dal.getSession('s1')?.outcome_summary).toBe('Fixed the bug');
  });

  it('marks reviewed; false for unknown id', () => {
    seed('s1', 'completed', 100);
    expect(dal.markSessionReviewed('s1', 500)).toBe(true);
    expect(dal.getSession('s1')?.reviewed_at).toBe(500);
    expect(dal.markSessionReviewed('nope', 500)).toBe(false);
  });

  it('digest lists finished unreviewed sessions since ts, newest first', () => {
    seed('old', 'completed', 50);
    seed('a', 'completed', 100);
    seed('b', 'failed', 200);
    seed('c', 'cancelled', 150);
    seed('run', 'running', 300);
    seed('queued', 'queued');
    seed('rev', 'completed', 250);
    dal.markSessionReviewed('rev', 260);

    expect(dal.listFinishedUnreviewed(100).map((s) => s.id)).toEqual(['b', 'c', 'a']);
    expect(dal.listFinishedUnreviewed(100, 2).map((s) => s.id)).toEqual(['b', 'c']);
    expect(dal.listFinishedUnreviewed(1000)).toEqual([]);
  });

  it('mapper omits NULL facts and satisfies the schema', () => {
    seed('s1', 'completed', 100);
    const rec = dal.getSession('s1')!;
    for (const k of [
      'branch',
      'head_sha',
      'diff_files',
      'diff_insertions',
      'diff_deletions',
      'outcome_summary',
      'reviewed_at',
    ]) {
      expect(k in rec).toBe(false);
    }
    expect(sessionRecordSchema.safeParse(rec).success).toBe(true);
  });
});
