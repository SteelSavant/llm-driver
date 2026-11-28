import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BgReplier, buildSubmitInput, type ReplyPool } from '../bg-reply.js';
import type { AttachOptions } from '../attach-pool.js';

const ID = 'babd7721-4829-4908-a473-477d40bfd81f';

/** In-memory ReplyPool double (an external boundary: the real one spawns a PTY). */
class FakePool extends EventEmitter implements ReplyPool {
  attached = new Set<string>();
  log: string[] = [];
  failAttach = false;
  has(id: string): boolean {
    return this.attached.has(id);
  }
  attach(id: string, _opts: AttachOptions): void {
    if (this.failAttach) throw new Error('attach failed');
    this.attached.add(id);
    this.log.push('attach');
  }
  write(id: string, input: string): boolean {
    if (!this.attached.has(id)) return false;
    this.log.push(`write:${JSON.stringify(input)}`);
    return true;
  }
  detach(id: string): boolean {
    if (!this.attached.delete(id)) return false;
    this.log.push('detach');
    this.emit('detached', id);
    return true;
  }
}

let pool: FakePool;
let fallback: ReturnType<typeof vi.fn<(id: string, text: string) => Promise<{ forkedSessionId?: string }>>>;
let replier: BgReplier;

beforeEach(() => {
  vi.useFakeTimers();
  pool = new FakePool();
  fallback = vi.fn(async () => ({ forkedSessionId: 'fork-id' }));
  replier = new BgReplier({
    pool,
    attachOpts: () => ({ claudeBinary: 'claude' }),
    fallback,
  });
});
afterEach(() => {
  replier.dispose();
  vi.useRealTimers();
});

describe('buildSubmitInput', () => {
  it('appends CR for single-line text', () => {
    expect(buildSubmitInput('hello')).toBe('hello\r');
  });
  it('wraps multi-line text in bracketed paste and strips embedded terminators', () => {
    expect(buildSubmitInput('a\r\nb')).toBe('\x1b[200~a\nb\x1b[201~\r');
    expect(buildSubmitInput('a\nb\x1b[201~c')).toBe('\x1b[200~a\nbc\x1b[201~\r');
  });
  it('strips nested paste markers until none survive', () => {
    expect(buildSubmitInput('a\nb\x1b[2\x1b[201~01~c')).toBe('\x1b[200~a\nbc\x1b[201~\r');
    expect(buildSubmitInput('a\nb\x1b[20\x1b[200~0~c')).toBe('\x1b[200~a\nbc\x1b[201~\r');
  });
});

describe('BgReplier', () => {
  it('writes straight to an already-attached session without forking or detaching', async () => {
    pool.attached.add(ID);
    expect(await replier.reply(ID, 'hi')).toEqual({});
    expect(pool.log).toEqual(['write:"hi\\r"']);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pool.has(ID)).toBe(true);
    expect(fallback).not.toHaveBeenCalled();
  });

  it('attaches, waits for output then quiet, writes, and detaches after the quiet period', async () => {
    const p = replier.reply(ID, 'hi');
    pool.emit('output', ID);
    await vi.advanceTimersByTimeAsync(1000);
    expect(pool.log).toEqual(['attach']);
    pool.emit('output', ID); // resets the quiet timer
    await vi.advanceTimersByTimeAsync(1000);
    expect(pool.log).toEqual(['attach']);
    await vi.advanceTimersByTimeAsync(500);
    expect(await p).toEqual({});
    expect(pool.log).toEqual(['attach', 'write:"hi\\r"']);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(pool.log).toEqual(['attach', 'write:"hi\\r"', 'detach']);
  });

  it('does not auto-detach once the dashboard takes the attach over', async () => {
    const p = replier.reply(ID, 'hi');
    pool.emit('output', ID);
    await vi.advanceTimersByTimeAsync(1500);
    await p;
    replier.release(ID);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(pool.has(ID)).toBe(true);
  });

  it('forks only when attach throws', async () => {
    pool.failAttach = true;
    expect(await replier.reply(ID, 'hi')).toEqual({ forkedSessionId: 'fork-id' });
    expect(fallback).toHaveBeenCalledWith(ID, 'hi');
  });

  it('detaches and forks when the attach PTY never produces output', async () => {
    const p = replier.reply(ID, 'hi');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(await p).toEqual({ forkedSessionId: 'fork-id' });
    expect(pool.log).toEqual(['attach', 'detach']);
  });

  it('forks when the attach PTY exits while waiting', async () => {
    const p = replier.reply(ID, 'hi');
    pool.detach(ID);
    expect(await p).toEqual({ forkedSessionId: 'fork-id' });
    expect(pool.log).not.toContainEqual(expect.stringContaining('write'));
  });

  it('sends multi-line text as bracketed paste', async () => {
    pool.attached.add(ID);
    await replier.reply(ID, 'a\nb');
    expect(pool.log).toEqual([`write:${JSON.stringify('\x1b[200~a\nb\x1b[201~\r')}`]);
  });
});
