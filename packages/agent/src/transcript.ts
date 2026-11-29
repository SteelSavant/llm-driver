import { open, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AgentToHubMessage } from '@chq/shared';

/** Derived from the protocol: @chq/shared's index does not re-export TranscriptMessage. */
export type TranscriptMessage = Extract<AgentToHubMessage, { type: 'agent:session:transcript' }>['messages'][number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 8000;
const MAX_TOOL_SUMMARY = 300;
const SUMMARY_FIELDS = ['command', 'file_path', 'pattern', 'description', 'url', 'prompt'] as const;

export interface ReadTranscriptOptions {
  claudeDir?: string;
  limit?: number;
  maxBytes?: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function findTranscriptFile(claudeDir: string, sessionId: string): Promise<string | null> {
  const projectsDir = path.join(claudeDir, 'projects');
  let entries: string[];
  try {
    entries = await readdir(projectsDir);
  } catch {
    return null;
  }
  for (const entry of entries) {
    if (entry === '.' || entry === '..') continue;
    const candidate = path.join(projectsDir, entry, `${sessionId}.jsonl`);
    try {
      if ((await stat(candidate)).isFile()) return candidate;
    } catch {
      // not in this project directory
    }
  }
  return null;
}

function summarizeToolInput(input: unknown): string {
  if (!isRecord(input)) return '';
  for (const field of SUMMARY_FIELDS) {
    const v = input[field];
    if (typeof v === 'string' && v.length > 0) return v.replace(/\s+/g, ' ').slice(0, MAX_TOOL_SUMMARY);
  }
  return '';
}

function mapEntry(entry: unknown): TranscriptMessage[] {
  if (!isRecord(entry) || entry.isMeta === true || entry.isSidechain === true) return [];
  const message = entry.message;
  if (!isRecord(message)) return [];
  const parsedTs = typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) : NaN;
  const ts = Number.isFinite(parsedTs) ? parsedTs : undefined;
  const base = ts === undefined ? {} : { ts };
  const content = message.content;
  const out: TranscriptMessage[] = [];

  if (entry.type === 'user') {
    const texts: string[] = [];
    if (typeof content === 'string') texts.push(content);
    else if (Array.isArray(content)) {
      for (const part of content) {
        if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') texts.push(part.text);
      }
    }
    for (const text of texts) {
      if (text.length === 0 || text.startsWith('<')) continue;
      out.push({ role: 'user', text: text.slice(0, MAX_TEXT), ...base });
    }
  } else if (entry.type === 'assistant' && Array.isArray(content)) {
    for (const part of content) {
      if (!isRecord(part)) continue;
      if (part.type === 'text' && typeof part.text === 'string' && part.text.length > 0) {
        out.push({ role: 'assistant', text: part.text.slice(0, MAX_TEXT), ...base });
      } else if (part.type === 'tool_use' && typeof part.name === 'string') {
        out.push({
          role: 'tool',
          toolName: part.name.slice(0, 200),
          text: summarizeToolInput(part.input),
          ...base,
        });
      }
    }
  }
  return out;
}

/**
 * Reads the tail of a Claude Code session transcript and maps it to chat messages.
 * @param sessionId - session UUID
 * @param opts - claudeDir (default ~/.claude), limit (default 100, max 500), maxBytes (default 2 MiB)
 * @returns the last `limit` messages and whether the file was larger than maxBytes
 * @throws Error on an invalid id or when no transcript file exists
 */
export async function readTranscript(
  sessionId: string,
  opts: ReadTranscriptOptions = {},
): Promise<{ messages: TranscriptMessage[]; truncated: boolean }> {
  if (!UUID_RE.test(sessionId)) throw new Error('invalid session id');
  const claudeDir = opts.claudeDir ?? path.join(os.homedir(), '.claude');
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 100), 1), 500);
  const maxBytes = Math.max(Math.floor(opts.maxBytes ?? DEFAULT_MAX_BYTES), 1);

  const file = await findTranscriptFile(claudeDir, sessionId);
  if (!file) throw new Error('transcript not found');

  const handle = await open(file, 'r');
  let raw: string;
  let truncated = false;
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - maxBytes);
    truncated = start > 0;
    const buf = Buffer.alloc(size - start);
    let filled = 0;
    while (filled < buf.length) {
      const { bytesRead } = await handle.read(buf, filled, buf.length - filled, start + filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    raw = buf.subarray(0, filled).toString('utf8');
  } finally {
    await handle.close();
  }

  const lines = raw.split('\n');
  if (truncated) lines.shift();
  const messages: TranscriptMessage[] = [];
  for (const line of lines) {
    if (line.trim().length === 0) continue;
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    messages.push(...mapEntry(entry));
  }
  return { messages: messages.slice(-limit), truncated };
}
