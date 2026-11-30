import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { useReplay } from '../useReplay';

vi.mock('vue', async (orig) => ({
  ...(await orig<typeof import('vue')>()),
  onUnmounted: vi.fn(),
}));

const EVENTS = [
  { id: 'e1', event_type: 'tool_use', created_at: 1, offset_ms: 1000, label: 'Read', tool_name: 'Read' },
  { id: 'e2', event_type: 'prompt', created_at: 2, offset_ms: 3000, label: 'Ask' },
  { id: 'e3', event_type: 'stop', created_at: 3, offset_ms: 9000, label: 'Done' },
];
const RECORDING = [
  { ts: 0, data: 'a' },
  { ts: 5000, data: 'b' },
].map((c) => JSON.stringify(c)).join('\n');

function stubFetch(eventsStatus: number, events: unknown = EVENTS): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/events')) {
        return { ok: eventsStatus === 200, status: eventsStatus, json: async () => events };
      }
      return { ok: true, status: 200, text: async () => RECORDING };
    }),
  );
}

describe('useReplay markers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('loads and maps markers', async () => {
    stubFetch(200);
    const r = useReplay();
    await r.loadMarkers('s1');
    expect(r.markersError.value).toBeNull();
    expect(r.markers.value[0]).toEqual({ id: 'e1', offsetMs: 1000, kind: 'tool_use', label: 'Read', toolName: 'Read' });
    expect(r.markers.value[1]).toEqual({ id: 'e2', offsetMs: 3000, kind: 'prompt', label: 'Ask' });
  });

  it.each([404, 500])('sets markersError on %i without breaking the recording', async (status) => {
    stubFetch(status);
    const r = useReplay();
    await r.loadMarkers('s1');
    await r.loadRecording('s1');
    expect(r.markersError.value).toBe(`HTTP ${status}`);
    expect(r.markers.value).toEqual([]);
    expect(r.error.value).toBeNull();
    expect(r.chunks.value).toHaveLength(2);
  });

  it('clamps offsets beyond duration once the recording loads', async () => {
    stubFetch(200);
    const r = useReplay();
    await r.loadMarkers('s1');
    expect(r.markers.value[2]!.offsetMs).toBe(9000);
    await r.loadRecording('s1');
    expect(r.duration.value).toBe(5000);
    expect(r.markers.value.map((m) => m.offsetMs)).toEqual([1000, 3000, 5000]);
  });

  it('steps next/prev with edges and the 500 ms rule', async () => {
    stubFetch(200);
    const r = useReplay();
    await r.loadRecording('s1');
    await r.loadMarkers('s1');
    r.seek(0);
    r.nextEvent();
    expect(r.currentTime.value).toBe(1000);
    expect(r.currentMarkerIndex.value).toBe(0);
    r.nextEvent();
    expect(r.currentTime.value).toBe(3000);
    r.nextEvent();
    expect(r.currentTime.value).toBe(5000);
    r.nextEvent(); // at the end: no-op
    expect(r.currentTime.value).toBe(5000);

    r.prevEvent();
    expect(r.currentTime.value).toBe(3000);
    r.seek(3200); // within 500 ms of marker: skips it
    r.prevEvent();
    expect(r.currentTime.value).toBe(1000);
    r.prevEvent();
    expect(r.currentTime.value).toBe(1000); // nothing before: no-op
    r.seek(0);
    r.prevEvent();
    expect(r.currentTime.value).toBe(0);
  });
});
