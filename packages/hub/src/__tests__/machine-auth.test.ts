import { EventEmitter } from 'node:events';
import Fastify, { type FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebSocket } from 'ws';
import { initDatabase } from '../db.js';
import { createDAL, type DAL } from '../dal.js';
import { AgentHandler } from '../ws/agent-handler.js';

class FakeSocket extends EventEmitter {
  send(): void {}
  ping(): void {}
  terminate(): void {}
}

const emit = (socket: FakeSocket, msg: Record<string, unknown>): void => {
  socket.emit('message', Buffer.from(JSON.stringify(msg)));
};

const register = (socket: FakeSocket, extra: Record<string, unknown> = {}): void =>
  emit(socket, {
    type: 'agent:register',
    machineId: 'm1',
    version: '1',
    maxSessions: 2,
    os: 'linux',
    ...extra,
  });

const authStatus = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  type: 'agent:auth:status',
  machineId: 'm1',
  authStatus: 'subscription',
  authUnsafe: false,
  checkedAt: 1000,
  ...extra,
});

describe('DAL machine auth', () => {
  let db: Database.Database;
  let dal: DAL;

  beforeEach(() => {
    db = initDatabase(':memory:');
    dal = createDAL(db);
    dal.upsertMachine({ id: 'm1', lastSeen: 1, status: 'online', maxSessions: 2 });
  });

  it('omits the auth fields until the agent reports', () => {
    const m = dal.getMachine('m1');
    expect(m?.auth_status).toBeUndefined();
    expect(m?.auth_unsafe).toBeUndefined();
    expect(m?.auth_checked_at).toBeUndefined();
  });

  it('round-trips updateMachineAuth', () => {
    dal.updateMachineAuth('m1', { status: 'api_key', unsafe: true, checkedAt: 42 });
    const m = dal.getMachine('m1');
    expect(m).toMatchObject({ auth_status: 'api_key', auth_unsafe: true, auth_checked_at: 42 });
    dal.updateMachineAuth('m1', { status: 'subscription', unsafe: false, checkedAt: 43 });
    expect(dal.getMachine('m1')).toMatchObject({
      auth_status: 'subscription',
      auth_unsafe: false,
      auth_checked_at: 43,
    });
  });

  it('setMachineAuthUnsafe stores only the flag', () => {
    dal.setMachineAuthUnsafe('m1', true);
    const m = dal.getMachine('m1');
    expect(m?.auth_unsafe).toBe(true);
    expect(m?.auth_status).toBeUndefined();
  });

  it('reads an unrecognised stored status as unknown', () => {
    db.prepare('UPDATE machines SET auth_status = ? WHERE id = ?').run('bogus', 'm1');
    expect(dal.getMachine('m1')?.auth_status).toBe('unknown');
  });
});

describe('AgentHandler agent:auth:status', () => {
  let app: FastifyInstance;
  let handler: AgentHandler;
  let dal: DAL;
  let errors: unknown[][];
  let socket: FakeSocket;

  beforeEach(() => {
    vi.useFakeTimers();
    app = Fastify();
    errors = [];
    vi.spyOn(app.log, 'error').mockImplementation(((...args: unknown[]) => {
      errors.push(args);
    }) as never);
    const db = initDatabase(':memory:');
    dal = createDAL(db);
    handler = new AgentHandler(app, dal, db, '/tmp/chq-rec-test');
    socket = new FakeSocket();
    handler.handleConnection(socket as unknown as WebSocket);
  });

  afterEach(async () => {
    handler.dispose();
    vi.useRealTimers();
    await app.close();
  });

  it('stores the status on the machine record', () => {
    register(socket);
    emit(socket, authStatus());
    expect(dal.getMachine('m1')).toMatchObject({
      auth_status: 'subscription',
      auth_unsafe: false,
      auth_checked_at: 1000,
    });
  });

  it('overwrites with a later message', () => {
    register(socket);
    emit(socket, authStatus());
    emit(socket, authStatus({ authStatus: 'logged_out', authUnsafe: true, checkedAt: 2000 }));
    expect(dal.getMachine('m1')).toMatchObject({
      auth_status: 'logged_out',
      auth_unsafe: true,
      auth_checked_at: 2000,
    });
  });

  it('broadcasts machine:updated with the stored status', () => {
    register(socket);
    const dash = vi.spyOn(
      handler as never as { broadcastToDashboard: () => void },
      'broadcastToDashboard',
    );
    emit(socket, authStatus({ authStatus: 'api_key' }));
    const call = dash.mock.calls.at(-1) as unknown[];
    expect(call[0]).toMatchObject({
      type: 'machine:updated',
      machine: { id: 'm1', auth_status: 'api_key' },
    });
  });

  it.each([
    [{ authStatus: 'api_key' }, true],
    [{ authUnsafe: true }, true],
    [{}, false],
  ])('logs an error for %j: %s', (extra, expected) => {
    register(socket);
    emit(socket, authStatus(extra));
    expect(errors.some((c) => /auth/i.test(String(c[1])))).toBe(expected);
  });

  it('stores authUnsafe from register', () => {
    register(socket, { authUnsafe: true });
    expect(dal.getMachine('m1')?.auth_unsafe).toBe(true);
  });

  it('does not touch auth_unsafe when register omits authUnsafe', () => {
    register(socket);
    expect(dal.getMachine('m1')?.auth_unsafe).toBeUndefined();
  });
});
