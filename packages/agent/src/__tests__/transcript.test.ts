import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readTranscript } from '../transcript.js';

const ID = 'babd7721-4829-4908-a473-477d40bfd81f';
let dir: string;

async function writeLines(lines: unknown[], id = ID): Promise<void> {
  const proj = path.join(dir, 'projects', '-some-project');
  await mkdir(proj, { recursive: true });
  await writeFile(path.join(proj, `${id}.jsonl`), lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
}

const user = (content: unknown, extra: Record<string, unknown> = {}) => ({
  type: 'user',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { role: 'user', content },
  ...extra,
});
const assistant = (content: unknown[], extra: Record<string, unknown> = {}) => ({
  type: 'assistant',
  timestamp: '2026-01-01T00:00:01.000Z',
  message: { role: 'assistant', content },
  ...extra,
});

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'chq-transcript-'));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('readTranscript', () => {
  it('maps user, assistant text and tool_use entries', async () => {
    await writeLines([
      user('hello'),
      user([{ type: 'text', text: 'part text' }]),
      assistant([
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'answer' },
        { type: 'tool_use', name: 'Bash', input: { command: 'ls -la', description: 'list' } },
        { type: 'tool_use', name: 'Odd', input: { other: 1 } },
      ]),
    ]);
    const { messages, truncated } = await readTranscript(ID, { claudeDir: dir });
    expect(truncated).toBe(false);
    expect(messages).toEqual([
      { role: 'user', text: 'hello', ts: Date.parse('2026-01-01T00:00:00.000Z') },
      { role: 'user', text: 'part text', ts: Date.parse('2026-01-01T00:00:00.000Z') },
      { role: 'assistant', text: 'answer', ts: Date.parse('2026-01-01T00:00:01.000Z') },
      { role: 'tool', toolName: 'Bash', text: 'ls -la', ts: Date.parse('2026-01-01T00:00:01.000Z') },
      { role: 'tool', toolName: 'Odd', text: '', ts: Date.parse('2026-01-01T00:00:01.000Z') },
    ]);
  });

  it('skips tool_result, meta, sidechain and angle-bracket user text', async () => {
    await writeLines([
      user([{ type: 'tool_result', content: 'big' }]),
      user('real', { isMeta: true }),
      user('side', { isSidechain: true }),
      assistant([{ type: 'text', text: 'side' }], { isSidechain: true }),
      user('<system-reminder>x</system-reminder>'),
      user('kept'),
    ]);
    const { messages } = await readTranscript(ID, { claudeDir: dir });
    expect(messages.map((m) => m.text)).toEqual(['kept']);
  });

  it('truncates long text and tool summaries and omits invalid ts', async () => {
    await writeLines([
      user('x'.repeat(9000), { timestamp: 'nope' }),
      assistant([{ type: 'tool_use', name: 'Bash', input: { command: 'y'.repeat(1000) } }]),
    ]);
    const { messages } = await readTranscript(ID, { claudeDir: dir });
    expect(messages[0]?.text.length).toBe(8000);
    expect(messages[0]).not.toHaveProperty('ts');
    expect(messages[1]?.text.length).toBe(300);
  });

  it('returns the last `limit` messages', async () => {
    await writeLines(Array.from({ length: 10 }, (_, i) => user(`m${i}`)));
    const { messages } = await readTranscript(ID, { claudeDir: dir, limit: 3 });
    expect(messages.map((m) => m.text)).toEqual(['m7', 'm8', 'm9']);
  });

  it('reads only the tail of a large file and flags truncated', async () => {
    await writeLines(Array.from({ length: 2000 }, (_, i) => user(`msg-${i}-${'p'.repeat(100)}`)));
    const { messages, truncated } = await readTranscript(ID, { claudeDir: dir, maxBytes: 4096, limit: 500 });
    expect(truncated).toBe(true);
    expect(messages.length).toBeGreaterThan(0);
    expect(messages.length).toBeLessThan(100);
    expect(messages.at(-1)?.text.startsWith('msg-1999-')).toBe(true);
    expect(messages.every((m) => m.text.startsWith('msg-'))).toBe(true);
  });

  it('skips malformed lines and unknown shapes', async () => {
    await writeLines(['{not json', '[]', 'null', { type: 'weird' }, { type: 'user', message: 5 }, user('ok')]);
    const { messages } = await readTranscript(ID, { claudeDir: dir });
    expect(messages.map((m) => m.text)).toEqual(['ok']);
  });

  it('rejects an invalid session id', async () => {
    await expect(readTranscript('../../etc/passwd', { claudeDir: dir })).rejects.toThrow();
  });

  it('throws when the transcript is missing', async () => {
    await mkdir(path.join(dir, 'projects', 'p'), { recursive: true });
    await expect(readTranscript(ID, { claudeDir: dir })).rejects.toThrow('transcript not found');
  });
});
