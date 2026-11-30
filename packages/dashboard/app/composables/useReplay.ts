import { ref, computed, onUnmounted } from 'vue';

interface ReplayChunk {
  ts: number;
  data: string;
}

export interface ReplayMarker {
  id: string;
  offsetMs: number;
  kind: string;
  label: string;
  toolName?: string;
}

interface SessionEventDto {
  id: string;
  event_type: string;
  offset_ms: number;
  label: string;
  tool_name?: string | null;
}

export function useReplay() {
  const chunks = ref<ReplayChunk[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const playing = ref(false);
  const currentTime = ref(0);
  const speed = ref(1);
  const duration = ref(0);
  const markers = ref<ReplayMarker[]>([]);
  const markersError = ref<string | null>(null);

  let rawMarkers: ReplayMarker[] = [];
  let playTimer: ReturnType<typeof setTimeout> | null = null;
  let chunkIndex = 0;
  let writeCallback: ((data: string) => void) | null = null;

  async function loadRecording(sessionId: string): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch(`/api/sessions/${sessionId}/recording`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      chunks.value = text
        .split('\n')
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line) as ReplayChunk)
        .filter((chunk) => Number.isFinite(chunk.ts) && typeof chunk.data === 'string');

      if (chunks.value.length > 0) {
        duration.value = chunks.value[chunks.value.length - 1]!.ts;
        applyMarkers();
      }
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to load recording';
    } finally {
      loading.value = false;
    }
  }

  // Offsets are clamped to [0, duration] once the duration is known.
  function applyMarkers(): void {
    const max = duration.value;
    markers.value = rawMarkers.map((m) => {
      const lower = Math.max(0, m.offsetMs);
      return { ...m, offsetMs: max > 0 ? Math.min(lower, max) : lower };
    });
  }

  async function loadMarkers(sessionId: string): Promise<void> {
    markersError.value = null;
    try {
      const res = await fetch(`/api/sessions/${sessionId}/events`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as unknown;
      if (!Array.isArray(body)) throw new Error('Unexpected events response');
      rawMarkers = (body as SessionEventDto[])
        .filter((e) => Number.isFinite(e.offset_ms))
        .map((e) => ({
          id: e.id,
          offsetMs: e.offset_ms,
          kind: e.event_type,
          label: e.label,
          ...(e.tool_name ? { toolName: e.tool_name } : {}),
        }))
        .sort((a, b) => a.offsetMs - b.offsetMs);
      applyMarkers();
    } catch (e) {
      rawMarkers = [];
      markers.value = [];
      markersError.value = e instanceof Error ? e.message : 'Failed to load markers';
    }
  }

  function nextEvent(): void {
    const target = markers.value.find((m) => m.offsetMs > currentTime.value + 1);
    if (target) seek(target.offsetMs);
  }

  function prevEvent(): void {
    for (let i = markers.value.length - 1; i >= 0; i--) {
      const m = markers.value[i]!;
      if (m.offsetMs < currentTime.value - 500) {
        seek(m.offsetMs);
        return;
      }
    }
  }

  function setWriteCallback(cb: (data: string) => void): void {
    writeCallback = cb;
  }

  function play(): void {
    if (chunks.value.length === 0) return;
    playing.value = true;
    scheduleNext();
  }

  function pause(): void {
    playing.value = false;
    if (playTimer) {
      clearTimeout(playTimer);
      playTimer = null;
    }
  }

  function seek(timeMs: number): void {
    pause();
    currentTime.value = timeMs;

    // Replay all chunks up to this time
    writeCallback?.('\x1bc'); // Clear terminal
    chunkIndex = 0;
    for (const chunk of chunks.value) {
      if (chunk.ts > timeMs) break;
      writeCallback?.(chunk.data);
      chunkIndex++;
    }
  }

  function setSpeed(newSpeed: number): void {
    speed.value = newSpeed;
    if (playing.value) {
      pause();
      play();
    }
  }

  // ME-19: batch all chunks that share the same timestamp (delta = 0) into a
  // single write call instead of scheduling each as a separate 0 ms timer.
  // This prevents an unbounded synchronous-feeling recursive setTimeout chain
  // on burst-heavy recordings.
  function scheduleNext(): void {
    if (!playing.value || chunkIndex >= chunks.value.length) {
      playing.value = false;
      return;
    }

    const startTs = chunks.value[chunkIndex]!.ts;
    let batch = '';

    while (chunkIndex < chunks.value.length) {
      const chunk = chunks.value[chunkIndex]!;
      const delta = chunk.ts - startTs;
      if (!Number.isFinite(delta) || delta < 0) {
        // Skip chunks with invalid timestamps to avoid tight loops
        chunkIndex++;
        continue;
      }
      if (delta > 0) {
        // Schedule the next batch after the relative delay
        playTimer = setTimeout(scheduleNext, delta / speed.value);
        break;
      }
      batch += chunk.data;
      currentTime.value = chunk.ts;
      chunkIndex++;
    }

    if (batch) writeCallback?.(batch);

    if (chunkIndex >= chunks.value.length) {
      playing.value = false;
    }
  }

  function dispose(): void {
    pause();
    chunks.value = [];
    chunkIndex = 0;
  }

  const progress = computed(() => (duration.value > 0 ? (currentTime.value / duration.value) * 100 : 0));

  // Index of the last marker at or before the playhead, -1 before the first.
  const currentMarkerIndex = computed(() => {
    let idx = -1;
    for (let i = 0; i < markers.value.length; i++) {
      if (markers.value[i]!.offsetMs <= currentTime.value + 1) idx = i;
      else break;
    }
    return idx;
  });

  // ME-18: dispose the replay engine when the owning component unmounts so
  // the setTimeout chain does not outlive the component.
  onUnmounted(() => dispose());

  return {
    chunks,
    loading,
    error,
    playing,
    currentTime,
    speed,
    duration,
    progress,
    markers,
    markersError,
    currentMarkerIndex,
    loadRecording,
    loadMarkers,
    nextEvent,
    prevEvent,
    setWriteCallback,
    play,
    pause,
    seek,
    setSpeed,
    dispose,
  };
}
