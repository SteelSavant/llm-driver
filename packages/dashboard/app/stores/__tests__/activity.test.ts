import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useActivityStore, type Lane } from '../activity';

function lane(id: string, machineId = 'm1'): Lane {
  return {
    sessionId: id,
    machineId,
    label: id,
    segments: [{ from: 1, to: 2, state: 'running' }],
  };
}

function jsonRes(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

describe('activity store', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    setActivePinia(createPinia());
    fetchMock = vi.fn(async () => jsonRes(200, { from: 10, to: 70, lanes: [lane('s1')] }));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('builds the URL from minutes and machineId', async () => {
    const store = useActivityStore();
    await store.fetchLanes();
    await store.fetchLanes({ minutes: 15, machineId: 'm 2' });
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/activity/lanes?minutes=60');
    expect(fetchMock.mock.calls[1]![0]).toBe('/api/activity/lanes?minutes=15&machineId=m+2');
  });

  it('stores the response under the key and keeps keys independent', async () => {
    const store = useActivityStore();
    fetchMock.mockResolvedValueOnce(jsonRes(200, { from: 1, to: 2, lanes: [lane('a')] }));
    fetchMock.mockResolvedValueOnce(jsonRes(200, { from: 3, to: 4, lanes: [lane('b', 'm2')] }));
    await store.fetchLanes();
    await store.fetchLanes({ machineId: 'm2' });
    expect(store.lanesFor('all').lanes.map((l) => l.sessionId)).toEqual(['a']);
    expect(store.lanesFor('m2').lanes.map((l) => l.sessionId)).toEqual(['b']);
    expect(store.lanesFor('m2').from).toBe(3);
    expect(store.lanesFor('all').fetchedAt).not.toBeNull();
    expect(store.lanesFor('other').lanes).toEqual([]);
  });

  it('tracks loading and error per key', async () => {
    const store = useActivityStore();
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>((r) => (resolve = r)));
    const p = store.fetchLanes();
    expect(store.lanesFor('all').loading).toBe(true);
    resolve(jsonRes(200, { from: 1, to: 2, lanes: [] }));
    await p;
    expect(store.lanesFor('all').loading).toBe(false);

    fetchMock.mockResolvedValueOnce(jsonRes(400, { error: 'bad minutes' }));
    await store.fetchLanes({ machineId: 'm2' });
    expect(store.lanesFor('m2').error).toBe('HTTP 400');
    expect(store.lanesFor('m2').loading).toBe(false);
    expect(store.lanesFor('all').error).toBeNull();
  });

  it('refresh refetches only fetched keys with their options', async () => {
    const store = useActivityStore();
    store.refresh();
    expect(fetchMock).not.toHaveBeenCalled();
    await store.fetchLanes();
    await store.fetchLanes({ machineId: 'm2', minutes: 30 });
    fetchMock.mockClear();
    vi.advanceTimersByTime(6000);
    store.refresh();
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls).toEqual([
      '/api/activity/lanes?minutes=60',
      '/api/activity/lanes?minutes=30&machineId=m2',
    ]);
  });

  it('debounces refresh to once per 5s with a trailing call', async () => {
    const store = useActivityStore();
    await store.fetchLanes();
    vi.advanceTimersByTime(6000);
    fetchMock.mockClear();
    store.refresh();
    store.refresh();
    store.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(4999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(10000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('auto refresh starts, repeats, and stops', async () => {
    const store = useActivityStore();
    await store.fetchLanes();
    vi.advanceTimersByTime(6000);
    fetchMock.mockClear();
    store.startAutoRefresh(30000);
    vi.advanceTimersByTime(30000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(30000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    store.stopAutoRefresh();
    vi.advanceTimersByTime(120000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('$dispose clears the auto refresh interval', async () => {
    const store = useActivityStore();
    await store.fetchLanes();
    vi.advanceTimersByTime(6000);
    fetchMock.mockClear();
    store.startAutoRefresh(30000);
    store.$dispose();
    vi.advanceTimersByTime(120000);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
