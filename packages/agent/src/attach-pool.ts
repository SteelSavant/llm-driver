import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { OutputChunk } from '@chq/shared';
import { PtySession } from './session.js';
import { cliSessionRef } from './agent-view.js';

export type DetachReason = 'requested' | 'exited' | 'error';

export interface AttachOptions {
  claudeBinary: string;
  cwd?: string;
  cols?: number;
  rows?: number;
  /** Run this instead of `claude attach <ref>` (e.g. a tmux client). Detach kills only this process. */
  override?: { command: string; args: string[] };
}

/** realpath of `p`; when it does not exist, realpath of the nearest existing ancestor plus the remainder. */
function realResolve(p: string): string {
  const resolved = path.resolve(p);
  try {
    return fs.realpathSync(resolved);
  } catch {
    const parent = path.dirname(resolved);
    if (parent === resolved) return resolved;
    return path.join(realResolve(parent), path.basename(resolved));
  }
}

/**
 * True when `cwd` equals `root` or is inside it, after resolving symlinks
 * (nonexistent paths resolve via their nearest existing ancestor).
 * @param root - allowed project root
 * @param cwd - requested working directory
 */
export function isWithinRoot(root: string, cwd: string): boolean {
  const r = realResolve(root);
  const c = realResolve(cwd);
  return c === r || c.startsWith(r.endsWith(path.sep) ? r : r + path.sep);
}

/**
 * Pool of PTYs running `claude attach <sessionId>`. Detaching kills only the
 * attach PTY; the background Claude session keeps running under `claude daemon`.
 * Events: 'output'(sessionId, chunks), 'attached'(sessionId), 'detached'(sessionId, reason).
 */
export class AttachPool extends EventEmitter {
  private readonly sessions = new Map<string, PtySession>();

  constructor(
    private readonly machineId: string,
    private readonly maxAttaches = 4,
  ) {
    super();
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** pid of the attach PTY's child process, undefined when not attached. */
  pid(sessionId: string): number | undefined {
    return this.sessions.get(sessionId)?.pid;
  }

  get size(): number {
    return this.sessions.size;
  }

  /**
   * Attach to a session. No-op if already attached.
   * @throws Error when the concurrency cap is reached or the PTY fails to spawn
   */
  attach(sessionId: string, opts: AttachOptions): void {
    if (this.sessions.has(sessionId)) return;
    if (this.sessions.size >= this.maxAttaches) {
      throw new Error(`Attach limit reached (${this.maxAttaches})`);
    }

    const session = new PtySession({
      id: sessionId,
      command: opts.override?.command ?? opts.claudeBinary,
      args: opts.override?.args ?? ['attach', cliSessionRef(sessionId)],
      cwd: opts.cwd ?? process.cwd(),
      machineId: this.machineId,
      cols: opts.cols,
      rows: opts.rows,
    });

    session.on('output', (chunks: OutputChunk[]) => {
      if (this.sessions.get(sessionId) === session) this.emit('output', sessionId, chunks);
    });
    session.on('exit', (exitCode: number) => {
      // Already detached on request: the 'detached' event was emitted then.
      if (this.sessions.get(sessionId) !== session) return;
      this.sessions.delete(sessionId);
      this.emit('detached', sessionId, exitCode === 0 ? 'exited' : 'error');
    });

    session.spawn();
    this.sessions.set(sessionId, session);
    this.emit('attached', sessionId);
  }

  /**
   * Forward input to an attached PTY.
   * @returns false when the session is not attached or the write failed
   */
  write(sessionId: string, input: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    try {
      session.write(input);
      return true;
    } catch {
      return false;
    }
  }

  resize(sessionId: string, cols: number, rows: number): void {
    this.sessions.get(sessionId)?.resize(cols, rows);
  }

  /** Pause or resume PTY reads. @returns false if not attached. */
  setPaused(sessionId: string, paused: boolean): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    if (paused) session.pause();
    else session.resume();
    return true;
  }

  /** Kill the attach PTY only. @returns false if not attached. */
  detach(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);
    session.kill();
    this.emit('detached', sessionId, 'requested' satisfies DetachReason);
    return true;
  }

  disposeAll(): void {
    for (const [id, session] of this.sessions) {
      this.sessions.delete(id);
      session.dispose();
    }
  }
}
