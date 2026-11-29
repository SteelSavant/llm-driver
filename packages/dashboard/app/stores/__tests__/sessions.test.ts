import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import type { SessionRecord } from '@chq/shared/browser';
import { useSessionsStore } from '../sessions';
import { formatElapsed } from '../../utils/elapsed';

function session(id: string, status: SessionRecord['status'], extra: Partial<SessionRecord> = {}): SessionRecord {
  return { id, machine_id: 'm1', prompt: id, cwd: '/w', status, created_at: 100, ...extra } as SessionRecord;
}

describe('sessions store groups', () => {
  beforeEach(() => setActivePinia(createPinia()));

  it('splits sessions into waiting, running and finished, newest first', () => {
    const store = useSessionsStore();
    store.sessions = [
      session('r-old', 'running', { last_activity_at: 10 }),
      session('r-new', 'running', { last_activity_at: 50 }),
      session('w', 'running', { attention_state: 'awaiting_reply', last_activity_at: 30 }),
      session('f1', 'completed', { last_activity_at: 5 }),
      session('f2', 'failed', { last_activity_at: 6 }),
      session('f3', 'cancelled', { last_activity_at: 4 }),
      session('q', 'queued'),
      session('b', 'blocked'),
    ];
    expect(store.waitingSessions.map((s) => s.id)).toEqual(['w']);
    expect(store.runningSessions.map((s) => s.id)).toEqual(['r-new', 'r-old']);
    expect(store.finishedSessions.map((s) => s.id)).toEqual(['f2', 'f1', 'f3']);
    expect(store.groupCounts).toEqual({ all: 8, waiting: 1, running: 2, finished: 3 });
  });

  it('puts a running session that is also waiting only under waiting', () => {
    const store = useSessionsStore();
    store.sessions = [
      session('a', 'running', { attention_state: 'stalled' }),
      session('b', 'running', { attention_state: 'errored' }),
      session('c', 'running', { attention_state: 'awaiting_approval' }),
      session('d', 'running', { attention_state: 'working' }),
    ];
    expect(store.waitingSessions).toHaveLength(3);
    expect(store.runningSessions.map((s) => s.id)).toEqual(['d']);
  });

  it('falls back to created_at when last_activity_at ties', () => {
    const store = useSessionsStore();
    store.sessions = [
      session('old', 'running', { created_at: 1 }),
      session('new', 'running', { created_at: 2 }),
    ];
    expect(store.runningSessions.map((s) => s.id)).toEqual(['new', 'old']);
  });
});

describe('refetchSoon', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('debounces calls into one fetch after 400ms', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify([session('x', 'running')]), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const store = useSessionsStore();
    store.refetchSoon();
    await vi.advanceTimersByTimeAsync(300);
    store.refetchSoon();
    await vi.advanceTimersByTimeAsync(399);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(store.sessions.map((s) => s.id)).toEqual(['x']);
  });
});

describe('formatElapsed', () => {
  it('returns empty when startedAt is missing', () => {
    expect(formatElapsed(undefined, undefined, 1000)).toBe('');
  });
  it('formats seconds, minutes, hours and days', () => {
    expect(formatElapsed(1000, undefined, 1042)).toBe('42s');
    expect(formatElapsed(1000, 1000 + 9 * 60 + 20)).toBe('9m');
    expect(formatElapsed(0, 3600 + 4 * 60)).toBe('1h 04m');
    expect(formatElapsed(0, 2 * 86400 + 3 * 3600 + 120)).toBe('2d 3h');
  });
  it('uses now when endedAt is absent', () => {
    expect(formatElapsed(0, undefined, 540)).toBe('9m');
  });
});

describe('transcript and continue', () => {
  beforeEach(() => setActivePinia(createPinia()));
  afterEach(() => vi.unstubAllGlobals());

  it('fetchTranscript returns messages and requests the limit', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ messages: [{ role: 'user', text: 'hi' }], truncated: true }), {
          status: 200,
        }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await useSessionsStore().fetchTranscript('s1', 50);
    expect(res).toEqual({ messages: [{ role: 'user', text: 'hi' }], truncated: true });
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s1/transcript?limit=50');
  });

  it('fetchTranscript surfaces the server error text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'no transcript' }), { status: 404 })));
    await expect(useSessionsStore().fetchTranscript('s1')).rejects.toThrow('no transcript');
  });

  it('continueSession posts text and returns forkedSessionId', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ ok: true, forkedSessionId: 'f1' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await useSessionsStore().continueSession('s1', 'go on');
    expect(res.forkedSessionId).toBe('f1');
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/sessions/s1/continue');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({ text: 'go on' });
  });

  it('continueSession surfaces the server error text', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'agent offline' }), { status: 409 })));
    await expect(useSessionsStore().continueSession('s1', 'x')).rejects.toThrow('agent offline');
  });

  it('rehostSession returns ok and sends an empty body without interrupt', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await useSessionsStore().rehostSession('s1');
    expect(res).toEqual({ kind: 'ok' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/sessions/s1/rehost');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(init?.body as string)).toEqual({});
  });

  it('rehostSession returns working on a 409 session_working', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ error: 'busy', code: 'session_working' }), { status: 409 })),
    );
    expect(await useSessionsStore().rehostSession('s1')).toEqual({ kind: 'working' });
  });

  it('rehostSession surfaces other error messages, including a 409 without the working code', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'agent offline' }), { status: 409 })));
    await expect(useSessionsStore().rehostSession('s1')).rejects.toThrow('agent offline');
  });

  it('rehostSession sends interrupt:true in the body', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await useSessionsStore().rehostSession('s1', { interrupt: true });
    expect(JSON.parse(fetchMock.mock.calls[0]![1]?.body as string)).toEqual({ interrupt: true });
  });
});

describe('attach and fit', () => {
  beforeEach(() => setActivePinia(createPinia()));
  afterEach(() => vi.unstubAllGlobals());

  it('attachSession forwards mode and size and returns sharedSize on 200', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) =>
        new Response(JSON.stringify({ status: 'attached', sharedSize: true, mode: 'readonly' }), { status: 200 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const res = await useSessionsStore().attachSession('s1', { cols: 80, rows: 24 }, 'readonly');
    expect(res).toEqual({ sharedSize: true, mode: 'readonly' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/sessions/s1/attach');
    expect(JSON.parse(init?.body as string)).toEqual({ cols: 80, rows: 24, mode: 'readonly' });
  });

  it('attachSession returns sharedSize null on 202', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'attaching' }), { status: 202 })));
    expect(await useSessionsStore().attachSession('s1')).toEqual({ sharedSize: null, mode: 'control' });
  });

  it('fitSession posts to the fit route on 202', async () => {
    const fetchMock = vi.fn(
      async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ status: 'fitting' }), { status: 202 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    await expect(useSessionsStore().fitSession('s1')).resolves.toBeUndefined();
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/sessions/s1/fit');
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
  });

  it('fitSession surfaces the 409 error message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'read-only attach' }), { status: 409 })));
    await expect(useSessionsStore().fitSession('s1')).rejects.toThrow('read-only attach');
  });
});
