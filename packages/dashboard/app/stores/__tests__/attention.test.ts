import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useAttentionStore, type AttentionEntry } from '../attention';

function entry(id: string, state: AttentionEntry['state'], createdAt: number, source = 'hub'): AttentionEntry {
  return {
    id,
    sessionId: `s-${id}`,
    machineId: 'm1',
    state,
    reason: 'stop_question',
    summary: id,
    autoContinueCount: 0,
    createdAt,
    session: {
      name: null,
      prompt: null,
      cwd: null,
      machineId: 'm1',
      kind: null,
      isBackground: false,
      status: null,
      source,
      lastActivityAt: null,
    },
    approval: null,
  } as AttentionEntry;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('attention store queue', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    setActivePinia(createPinia());
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function seed(): ReturnType<typeof useAttentionStore> {
    const store = useAttentionStore();
    store.items = [
      entry('q2', 'awaiting_reply', 20),
      entry('a1', 'awaiting_approval', 10),
      entry('f3', 'errored', 30),
      entry('d4', 'idle_done', 5),
    ];
    return store;
  }

  it('counts per filter and orders the queue oldest first', () => {
    const store = seed();
    expect(store.counts).toEqual({ all: 3, questions: 1, approvals: 1, faults: 1 });
    expect(store.queue.map((i) => i.id)).toEqual(['a1', 'q2', 'f3']);
    store.filter = 'faults';
    expect(store.queue.map((i) => i.id)).toEqual(['f3']);
  });

  it('focuses the oldest and lists the rest as upNext', () => {
    const store = seed();
    expect(store.focused?.id).toBe('a1');
    expect(store.upNext.map((i) => i.id)).toEqual(['q2', 'f3']);
  });

  it('bringToFront focuses that item; resolving it focuses the next', () => {
    const store = seed();
    store.bringToFront('f3');
    expect(store.focused?.id).toBe('f3');
    store.handleResolved('f3');
    expect(store.focused?.id).toBe('a1');
  });

  it('skip moves the focused item to the back', () => {
    const store = seed();
    store.skip();
    expect(store.queue.map((i) => i.id)).toEqual(['q2', 'f3', 'a1']);
    expect(store.focused?.id).toBe('q2');
  });

  it('focused is null when the queue is empty', () => {
    const store = useAttentionStore();
    expect(store.focused).toBeNull();
    expect(store.upNext).toEqual([]);
  });
});

describe('attention store kill and nudge', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    setActivePinia(createPinia());
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('kill deletes hub sessions', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await useAttentionStore().kill(entry('x', 'errored', 1, 'hub'));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s-x', { method: 'DELETE' });
  });

  it('kill stops agent_view sessions', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, 202));
    await useAttentionStore().kill(entry('x', 'errored', 1, 'agent_view'));
    expect(fetchMock).toHaveBeenCalledWith('/api/sessions/s-x/stop', { method: 'POST' });
  });

  it('nudge posts a carriage return', async () => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    await useAttentionStore().nudge(entry('x', 'stalled', 1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/sessions/s-x/input');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body as string)).toEqual({ input: '\r' });
  });

  it('records HTTP and network failures in actionErrors without throwing', async () => {
    const store = useAttentionStore();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'nope' }, 500));
    await expect(store.kill(entry('x', 'errored', 1))).resolves.toBeUndefined();
    expect(store.actionErrors['x']).toBe('nope');
    fetchMock.mockRejectedValueOnce(new Error('offline'));
    await expect(store.nudge(entry('y', 'stalled', 1))).resolves.toBeUndefined();
    expect(store.actionErrors['y']).toBe('offline');
  });
});
