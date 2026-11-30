import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import type { SessionRecord } from '@chq/shared/browser';
import { useReviewStore } from '../review';

const KEY = 'chq.review.since';

function session(id: string): SessionRecord {
  return {
    id,
    machine_id: 'm1',
    prompt: id,
    cwd: '/w',
    status: 'completed',
    created_at: 100,
  } as SessionRecord;
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, String(v)),
  };
}

describe('review store', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.stubGlobal('localStorage', memoryStorage());
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    setActivePinia(createPinia());
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('defaults since to 7 days ago', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(1_000_000 * 1000));
    setActivePinia(createPinia());
    expect(useReviewStore().since).toBe(1_000_000 - 7 * 86400);
  });

  it('reads since back from localStorage', () => {
    localStorage.setItem(KEY, '12345');
    setActivePinia(createPinia());
    expect(useReviewStore().since).toBe(12345);
  });

  it('fetchDigest requests with since and fills sessions', async () => {
    localStorage.setItem(KEY, '777');
    setActivePinia(createPinia());
    const store = useReviewStore();
    fetchMock.mockResolvedValue(
      jsonRes(200, { since: 777, sessions: [session('a'), session('b')] }),
    );
    const p = store.fetchDigest();
    expect(store.loading).toBe(true);
    await p;
    expect(fetchMock.mock.calls[0]![0]).toMatch(/^\/api\/review\?since=777&limit=\d+$/);
    expect(store.loading).toBe(false);
    expect(store.error).toBeNull();
    expect(store.count).toBe(2);
  });

  it('fetchDigest sets error on failure', async () => {
    const store = useReviewStore();
    fetchMock.mockResolvedValue(jsonRes(500, { error: 'boom' }));
    await store.fetchDigest();
    expect(store.error).toBe('HTTP 500');
    expect(store.loading).toBe(false);
  });

  it('markReviewed removes optimistically and POSTs', async () => {
    const store = useReviewStore();
    store.sessions = [session('a'), session('b')];
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const p = store.markReviewed('a');
    expect(store.sessions.map((s) => s.id)).toEqual(['b']);
    resolve(jsonRes(200, { id: 'a', reviewed_at: 1 }));
    await p;
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/sessions/a/reviewed');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    expect(store.sessions.map((s) => s.id)).toEqual(['b']);
    expect(store.error).toBeNull();
  });

  it('markReviewed rolls back to original position on 500', async () => {
    const store = useReviewStore();
    store.sessions = [session('a'), session('b'), session('c')];
    fetchMock.mockResolvedValue(jsonRes(500, { error: 'x' }));
    await store.markReviewed('b');
    expect(store.sessions.map((s) => s.id)).toEqual(['a', 'b', 'c']);
    expect(store.error).toBe('HTTP 500');
  });

  it('markReviewed rolls back on network failure', async () => {
    const store = useReviewStore();
    store.sessions = [session('a')];
    fetchMock.mockRejectedValue(new Error('offline'));
    await store.markReviewed('a');
    expect(store.sessions.map((s) => s.id)).toEqual(['a']);
    expect(store.error).toBe('offline');
  });

  it('markReviewed keeps session removed without error on 404', async () => {
    const store = useReviewStore();
    store.sessions = [session('a'), session('b')];
    fetchMock.mockResolvedValue(jsonRes(404, { error: 'not found' }));
    await store.markReviewed('a');
    expect(store.sessions.map((s) => s.id)).toEqual(['b']);
    expect(store.error).toBeNull();
  });

  it('markReviewed POSTs for an id outside the list and returns true', async () => {
    const store = useReviewStore();
    store.sessions = [session('a')];
    fetchMock.mockResolvedValue(jsonRes(200, { id: 'z', reviewed_at: 1 }));
    expect(await store.markReviewed('z')).toBe(true);
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/sessions/z/reviewed');
    expect(fetchMock.mock.calls[0]![1]).toMatchObject({ method: 'POST' });
    expect(store.sessions.map((s) => s.id)).toEqual(['a']);
  });

  it('markReviewed for an id outside the list returns false and sets error on 500', async () => {
    const store = useReviewStore();
    store.sessions = [session('a')];
    fetchMock.mockResolvedValue(jsonRes(500, { error: 'x' }));
    expect(await store.markReviewed('z')).toBe(false);
    expect(store.sessions.map((s) => s.id)).toEqual(['a']);
    expect(store.error).toBe('HTTP 500');
  });

  it('markAllSeen sets since to now, persists, and clears the list', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(5_000_000 * 1000));
    setActivePinia(createPinia());
    const store = useReviewStore();
    store.sessions = [session('a')];
    store.markAllSeen();
    expect(store.since).toBe(5_000_000);
    expect(store.sessions).toEqual([]);
    expect(localStorage.getItem(KEY)).toBe('5000000');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fetchDigest does not advance since', async () => {
    const store = useReviewStore();
    const before = store.since;
    fetchMock.mockResolvedValue(jsonRes(200, { since: before, sessions: [] }));
    await store.fetchDigest();
    expect(store.since).toBe(before);
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});
