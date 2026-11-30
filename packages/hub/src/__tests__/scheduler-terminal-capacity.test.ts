import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import { initDatabase } from '../db.js';
import { selectMachine } from '../scheduler.js';
import { snapshotMachines } from '../scheduler/placement.js';

let db: Database.Database;

beforeEach(() => {
  db = initDatabase(':memory:');
  db.prepare(
    `INSERT INTO machines (id, last_seen, status, max_sessions, meta)
     VALUES ('m1', ?, 'online', 1, ?)`,
  ).run(Math.floor(Date.now() / 1000), JSON.stringify({ cpuPercent: 20, memPercent: 20 }));
});

afterEach(() => {
  db.close();
});

function addRunning(id: string, kind: string | null): void {
  db.prepare(
    `INSERT INTO sessions (id, machine_id, prompt, cwd, status, created_at, kind)
     VALUES (?, 'm1', 'p', '/tmp', 'running', ?, ?)`,
  ).run(id, Math.floor(Date.now() / 1000), kind);
}

describe('terminal sessions and machine capacity', () => {
  it('running terminal session leaves the slot free in scheduler and placement', () => {
    addRunning('t1', 'terminal');
    expect(selectMachine(db)?.freeSlots).toBe(1);
    expect(snapshotMachines(db)[0]?.activeSessions).toBe(0);
  });

  it.each([
    ['NULL kind', null],
    ['normal kind', 'claude'],
  ])('running %s session fills the slot', (_label, kind) => {
    addRunning('s1', kind);
    expect(selectMachine(db)).toBeNull();
    expect(snapshotMachines(db)[0]?.activeSessions).toBe(1);
  });
});
