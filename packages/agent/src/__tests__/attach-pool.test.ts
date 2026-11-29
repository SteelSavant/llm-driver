import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { OutputChunk } from '@chq/shared';

interface FakePty {
  args: string[];
  written: string[];
  killed: boolean;
  paused: boolean;
  pauseCalls: number;
  emitData: (d: string) => void;
  emitExit: (code: number) => void;
}

const spawned: FakePty[] = [];

vi.mock('node-pty', () => ({
  spawn: (_cmd: string, args: string[]) => {
    let onData: (d: string) => void = () => undefined;
    let onExit: (e: { exitCode: number; signal?: number }) => void = () => undefined;
    const fake: FakePty = {
      args,
      written: [],
      killed: false,
      paused: false,
      pauseCalls: 0,
      emitData: (d) => onData(d),
      emitExit: (code) => onExit({ exitCode: code }),
    };
    spawned.push(fake);
    return {
      pid: 1234,
      onData: (cb: (d: string) => void) => { onData = cb; },
      onExit: (cb: (e: { exitCode: number; signal?: number }) => void) => { onExit = cb; },
      write: (d: string) => { fake.written.push(d); },
      resize: () => undefined,
      kill: () => { fake.killed = true; },
      pause: () => { fake.paused = true; fake.pauseCalls++; },
      resume: () => { fake.paused = false; },
    };
  },
}));

import { AttachPool, isWithinRoot } from '../attach-pool.js';

const ID = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const opts = { claudeBinary: 'claude' };

describe('AttachPool', () => {
  beforeEach(() => {
    spawned.length = 0;
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('spawns `claude attach <id>` and emits attached', () => {
    const pool = new AttachPool('m1');
    const attached = vi.fn();
    pool.on('attached', attached);
    pool.attach(ID, opts);
    // claude attach matches the 8-char short id, not the full UUID.
    expect(spawned[0]!.args).toEqual(['attach', ID.slice(0, 8)]);
    expect(attached).toHaveBeenCalledWith(ID);
    pool.disposeAll();
  });

  it('emits scrubbed output chunks', () => {
    const pool = new AttachPool('m1');
    const out = vi.fn();
    pool.on('output', out);
    pool.attach(ID, opts);
    spawned[0]!.emitData('key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 end');
    vi.advanceTimersByTime(150);
    expect(out).toHaveBeenCalledTimes(1);
    const [id, chunks] = out.mock.calls[0] as [string, OutputChunk[]];
    expect(id).toBe(ID);
    expect(chunks[0]!.data).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    pool.disposeAll();
  });

  it('forwards write only when attached', () => {
    const pool = new AttachPool('m1');
    expect(pool.write(ID, 'x')).toBe(false);
    pool.attach(ID, opts);
    expect(pool.write(ID, 'hello\r')).toBe(true);
    expect(spawned[0]!.written).toEqual(['hello\r']);
    pool.disposeAll();
  });

  it('detach kills PTY and emits requested once', () => {
    const pool = new AttachPool('m1');
    const detached = vi.fn();
    pool.on('detached', detached);
    pool.attach(ID, opts);
    expect(pool.detach(ID)).toBe(true);
    expect(spawned[0]!.killed).toBe(true);
    spawned[0]!.emitExit(0);
    expect(detached).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledWith(ID, 'requested');
    expect(pool.has(ID)).toBe(false);
    expect(pool.detach(ID)).toBe(false);
  });

  it('natural exit -> exited, non-zero -> error', () => {
    const pool = new AttachPool('m1');
    const detached = vi.fn();
    pool.on('detached', detached);
    pool.attach(ID, opts);
    pool.attach(ID2, opts);
    spawned[0]!.emitExit(0);
    spawned[1]!.emitExit(1);
    expect(detached).toHaveBeenCalledWith(ID, 'exited');
    expect(detached).toHaveBeenCalledWith(ID2, 'error');
    expect(pool.size).toBe(0);
  });

  it('attach twice is a no-op', () => {
    const pool = new AttachPool('m1');
    const attached = vi.fn();
    pool.on('attached', attached);
    pool.attach(ID, opts);
    pool.attach(ID, opts);
    expect(spawned).toHaveLength(1);
    expect(attached).toHaveBeenCalledTimes(1);
    pool.disposeAll();
  });

  it('setPaused pauses and resumes the PTY, idempotently', () => {
    const pool = new AttachPool('m1');
    expect(pool.setPaused(ID, true)).toBe(false);
    pool.attach(ID, opts);
    expect(pool.setPaused(ID, true)).toBe(true);
    pool.setPaused(ID, true);
    expect(spawned[0]!.paused).toBe(true);
    expect(spawned[0]!.pauseCalls).toBe(1);
    pool.setPaused(ID, false);
    expect(spawned[0]!.paused).toBe(false);
    pool.disposeAll();
  });

  it('auto-resumes a PTY paused longer than 30s', () => {
    const pool = new AttachPool('m1');
    pool.attach(ID, opts);
    pool.setPaused(ID, true);
    vi.advanceTimersByTime(29_000);
    expect(spawned[0]!.paused).toBe(true);
    vi.advanceTimersByTime(2_000);
    expect(spawned[0]!.paused).toBe(false);
    pool.disposeAll();
  });

  it('writes a 64 KiB paste un-truncated and truncates beyond the cap', () => {
    const pool = new AttachPool('m1');
    pool.attach(ID, opts);
    pool.write(ID, 'a'.repeat(65536));
    pool.write(ID, 'b'.repeat(65537));
    expect(spawned[0]!.written[0]).toHaveLength(65536);
    expect(spawned[0]!.written[1]).toBe('b'.repeat(65536));
    pool.disposeAll();
  });

  it('enforces concurrency cap', () => {
    const pool = new AttachPool('m1', 1);
    pool.attach(ID, opts);
    expect(() => pool.attach(ID2, opts)).toThrow(/limit/);
    pool.disposeAll();
  });
});

describe('isWithinRoot', () => {
  it('accepts root and children', () => {
    expect(isWithinRoot('/work', '/work')).toBe(true);
    expect(isWithinRoot('/work/', '/work/a/b')).toBe(true);
  });
  it('rejects siblings, prefixes and traversal', () => {
    expect(isWithinRoot('/work', '/workshop')).toBe(false);
    expect(isWithinRoot('/work', '/work/../etc')).toBe(false);
    expect(isWithinRoot('/work', '/etc')).toBe(false);
  });

  describe('symlinks', () => {
    let tmp: string;
    let root: string;
    let outside: string;
    beforeEach(() => {
      tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'chq-root-')));
      root = path.join(tmp, 'root');
      outside = path.join(tmp, 'outside');
      fs.mkdirSync(root);
      fs.mkdirSync(outside);
    });
    afterEach(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });

    it('rejects a symlink inside root pointing outside', () => {
      fs.symlinkSync(outside, path.join(root, 'link'));
      expect(isWithinRoot(root, path.join(root, 'link'))).toBe(false);
      expect(isWithinRoot(root, path.join(root, 'link', 'sub'))).toBe(false);
    });
    it('accepts a symlink inside root pointing inside', () => {
      fs.mkdirSync(path.join(root, 'real'));
      fs.symlinkSync(path.join(root, 'real'), path.join(root, 'ok'));
      expect(isWithinRoot(root, path.join(root, 'ok'))).toBe(true);
    });
    it('resolves nonexistent paths via the existing parent', () => {
      expect(isWithinRoot(root, path.join(root, 'new', 'deeper'))).toBe(true);
      expect(isWithinRoot(root, path.join(outside, 'new'))).toBe(false);
    });
  });
});
