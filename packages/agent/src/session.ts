import * as pty from 'node-pty';
import type { OutputChunk } from '@chq/shared';
import { EventEmitter } from 'node:events';
import pino from 'pino';
import { Scrubber } from './scrubber.js';
import { childEnv } from './child-env.js';

const log = pino({ name: 'chq-agent-session' });

const MAX_INPUT_LENGTH = 65536;

/** A paused PTY auto-resumes after this long so a lost hub resume cannot freeze a session. */
const MAX_PAUSE_MS = 30_000;

// Strips OSC (\x1b]...\x07 or \x1b]...\x1b\), DCS (\x1bP...\x1b\), and
// APC (\x1b_...\x1b\) sequences. These are vectors for title injection and
// terminal state manipulation. Normal text, CSI sequences (arrow keys, etc.),
// and basic control characters are preserved.
const DANGEROUS_SEQUENCES = /\x1b[\]P_][^\x07\x1b]*(?:\x07|\x1b\\)/g;

function sanitizeInput(data: string): string {
  const truncated = data.length > MAX_INPUT_LENGTH ? data.slice(0, MAX_INPUT_LENGTH) : data;
  return truncated.replace(DANGEROUS_SEQUENCES, '');
}

export type SessionState = 'spawning' | 'running' | 'completed' | 'failed';

export interface PtySessionOptions {
  id: string;
  command: string;
  args: string[];
  cwd: string;
  env?: Record<string, string>;
  machineId: string;
  cols?: number;
  rows?: number;
}

export interface PtySessionEvents {
  output: (chunks: OutputChunk[]) => void;
  stateChange: (state: SessionState) => void;
  exit: (exitCode: number, signal?: number) => void;
}

const scrubber = new Scrubber();

export class PtySession extends EventEmitter {
  readonly id: string;
  private ptyProcess: pty.IPty | null = null;
  private _state: SessionState = 'spawning';
  private _exitCode: number | null = null;
  private _claudeSessionId: string | null = null;
  private readonly startTime: number;
  private outputBuffer: OutputChunk[] = [];
  private bufferTimer: ReturnType<typeof setInterval> | null = null;
  private killTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private _paused = false;
  private readonly options: PtySessionOptions;

  constructor(options: PtySessionOptions) {
    super();
    this.id = options.id;
    this.options = options;
    this.startTime = Date.now();
  }

  get state(): SessionState {
    return this._state;
  }

  get exitCode(): number | null {
    return this._exitCode;
  }

  get claudeSessionId(): string | null {
    return this._claudeSessionId;
  }

  get paused(): boolean {
    return this._paused;
  }

  get pid(): number | undefined {
    return this.ptyProcess?.pid;
  }

  spawn(): void {
    const { command, args, cwd, env, cols, rows } = this.options;

    this.ptyProcess = pty.spawn(command, args, {
      name: 'xterm-256color',
      cols: cols ?? 120,
      rows: rows ?? 30,
      cwd,
      env: childEnv(process.env, env),
    });

    this.setState('running');

    // Buffer output chunks
    this.ptyProcess.onData((data: string) => {
      const chunk: OutputChunk = {
        ts: Date.now() - this.startTime,
        data: scrubber.scrub(data),
      };
      this.outputBuffer.push(chunk);

      // Try to extract Claude session ID from output
      this.tryExtractSessionId(data);
    });

    // Flush buffer periodically
    this.bufferTimer = setInterval(() => this.flushOutput(), 100);

    this.ptyProcess.onExit(({ exitCode, signal }) => {
      this._exitCode = exitCode;
      this.flushOutput(); // Flush remaining buffer
      this.cleanup();
      this.setState(exitCode === 0 ? 'completed' : 'failed');
      this.emit('exit', exitCode, signal);
    });
  }

  write(data: string): void {
    if (this._state !== 'running' || !this.ptyProcess) {
      throw new Error(`Cannot write to session ${this.id} in state ${this._state}`);
    }
    const sanitized = sanitizeInput(data);
    if (sanitized.length > 0) {
      this.ptyProcess.write(sanitized);
    }
  }

  resize(cols: number, rows: number): void {
    this.ptyProcess?.resize(cols, rows);
  }

  /** Stop reading the PTY (backpressure). Idempotent; auto-resumes after 30 s. */
  pause(): void {
    if (this._paused || !this.ptyProcess || this._state !== 'running') return;
    this.ptyProcess.pause();
    this._paused = true;
    this.pauseTimer = setTimeout(() => {
      this.pauseTimer = null;
      if (!this._paused) return;
      log.warn({ sessionId: this.id }, 'PTY paused over 30s without resume; auto-resuming');
      this.resume();
    }, MAX_PAUSE_MS);
  }

  /** Resume PTY reads. Idempotent. */
  resume(): void {
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    if (!this._paused) return;
    this._paused = false;
    this.ptyProcess?.resume();
  }

  kill(): void {
    if (!this.ptyProcess) return;

    // Try SIGTERM first
    this.ptyProcess.kill();

    // Force kill after 5 seconds — store reference so cleanup() can cancel it
    this.killTimer = setTimeout(() => {
      if (this._state === 'running') {
        this.ptyProcess?.kill('SIGKILL');
      }
      this.killTimer = null;
    }, 5000);
  }

  private setState(state: SessionState): void {
    this._state = state;
    this.emit('stateChange', state);
  }

  private flushOutput(): void {
    if (this.outputBuffer.length === 0) return;
    const chunks = [...this.outputBuffer];
    this.outputBuffer = [];
    this.emit('output', chunks);
  }

  private cleanup(): void {
    if (this.bufferTimer) {
      clearInterval(this.bufferTimer);
      this.bufferTimer = null;
    }
    if (this.killTimer) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
    if (this.pauseTimer) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
  }

  private tryExtractSessionId(data: string): void {
    if (this._claudeSessionId) return;
    // Look for session ID in stream-json output
    const match = data.match(/"session_id"\s*:\s*"([^"]+)"/);
    if (match?.[1]) {
      this._claudeSessionId = match[1];
    }
  }

  dispose(): void {
    this.cleanup();
    if (this.ptyProcess && this._state === 'running') {
      this.ptyProcess.kill('SIGKILL');
    }
    this.ptyProcess = null;
    this.removeAllListeners();
  }
}
