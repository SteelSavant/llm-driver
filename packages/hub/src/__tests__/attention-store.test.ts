import { beforeEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { createDAL } from '../dal.js';
import { createAttentionStore, type AttentionStore } from '../attention/store.js';

const S1 = 's-1';
const S2 = 's-2';

describe('AttentionStore', () => {
  let db: Database.Database;
  let store: AttentionStore;

  beforeEach(() => {
    db = initDatabase(':memory:');
    const dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 4 });
    for (const id of [S1, S2]) {
      db.prepare('INSERT INTO sessions (id, machine_id, prompt, cwd) VALUES (?, ?, ?, ?)').run(
        id,
        'm1',
        'p',
        '/tmp',
      );
    }
    store = createAttentionStore(db);
  });

  const base = {
    sessionId: S1,
    machineId: 'm1',
    state: 'awaiting_reply' as const,
    reason: 'stop_question' as const,
    summary: 'Which option?',
  };

  it('inserts a new open item matching AttentionItem', () => {
    const { item, created } = store.upsert({ ...base, lastAssistantMessage: 'hi', now: 100 });
    expect(created).toBe(true);
    expect(item).toMatchObject({
      sessionId: S1,
      state: 'awaiting_reply',
      reason: 'stop_question',
      lastAssistantMessage: 'hi',
      autoContinueCount: 0,
      createdAt: 100,
    });
    expect(item.resolvedAt).toBeUndefined();
    expect(store.listOpen()).toHaveLength(1);
  });

  it('upserts one open item per (session, reason)', () => {
    const a = store.upsert({ ...base, now: 100 });
    store.incrementAutoContinue(a.item.id);
    const b = store.upsert({ ...base, summary: 'Updated', now: 200 });
    expect(b.created).toBe(false);
    expect(b.item.id).toBe(a.item.id);
    expect(b.item.summary).toBe('Updated');
    expect(b.item.createdAt).toBe(100);
    expect(b.item.autoContinueCount).toBe(1);
    expect(store.listOpen()).toHaveLength(1);
  });

  it('allows different reasons and sessions concurrently', () => {
    store.upsert(base);
    store.upsert({ ...base, reason: 'stop_done', state: 'idle_done' });
    store.upsert({ ...base, sessionId: S2 });
    expect(store.listOpen()).toHaveLength(3);
    expect(store.listOpenBySession(S1)).toHaveLength(2);
  });

  it('resolve closes the item and a later upsert creates a fresh one', () => {
    const a = store.upsert({ ...base, now: 100 });
    const r = store.resolve(a.item.id, 'replied', 150);
    expect(r).toMatchObject({ resolvedAt: 150, resolution: 'replied' });
    expect(store.resolve(a.item.id, 'dismissed', 160)).toBeUndefined();
    expect(store.listOpen()).toHaveLength(0);
    const b = store.upsert({ ...base, now: 200 });
    expect(b.created).toBe(true);
    expect(b.item.id).not.toBe(a.item.id);
  });

  it('resolveAllForSession resolves only that session', () => {
    store.upsert(base);
    store.upsert({ ...base, reason: 'stop_done' });
    store.upsert({ ...base, sessionId: S2 });
    const resolved = store.resolveAllForSession(S1, 'ended', 300);
    expect(resolved).toHaveLength(2);
    expect(resolved.every((i) => i.resolution === 'ended')).toBe(true);
    expect(store.listOpen().map((i) => i.sessionId)).toEqual([S2]);
  });

  it('round-trips nullable waitingFor, notificationType, error', () => {
    const { item } = store.upsert({
      ...base,
      reason: 'waiting_for',
      waitingFor: 'bg task',
      notificationType: 'idle_prompt',
      error: 'boom',
    });
    expect(item).toMatchObject({ waitingFor: 'bg task', notificationType: 'idle_prompt', error: 'boom' });
  });

  it('sets session attention_state and last_activity_at', () => {
    store.setSessionAttentionState(S1, 'awaiting_reply');
    store.touchSessionActivity(S1, 777);
    const row = db
      .prepare('SELECT attention_state, last_activity_at FROM sessions WHERE id = ?')
      .get(S1) as { attention_state: string | null; last_activity_at: number };
    expect(row).toEqual({ attention_state: 'awaiting_reply', last_activity_at: 777 });
    store.setSessionAttentionState(S1, null);
    const cleared = db.prepare('SELECT attention_state FROM sessions WHERE id = ?').get(S1) as {
      attention_state: string | null;
    };
    expect(cleared.attention_state).toBeNull();
  });
});
