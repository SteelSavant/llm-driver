import { ref, computed } from 'vue';
import { defineStore } from 'pinia';
import type { SessionRecord, HubToDashboardMessage, TranscriptMessage } from '@chq/shared/browser';

export const useSessionsStore = defineStore('sessions', () => {
  const sessions = ref<SessionRecord[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);

  // CAP-010: tag filter state
  const selectedTags = ref<string[]>([]);

  const activeSessions = computed(() => sessions.value.filter((s) => s.status === 'running'));

  const sessionById = computed(() => {
    const map = new Map<string, SessionRecord>();
    for (const s of sessions.value) {
      map.set(s.id, s);
    }
    return map;
  });

  // Unique tags across all loaded sessions, alphabetically sorted.
  const allTags = computed(() => {
    const set = new Set<string>();
    for (const s of sessions.value) {
      for (const tag of s.tags ?? []) set.add(tag);
    }
    return [...set].sort();
  });

  // Sessions narrowed by any currently selected tag (OR match).
  // Empty selection means "no filter" → return everything.
  const filteredSessions = computed(() => {
    if (selectedTags.value.length === 0) return sessions.value;
    const sel = new Set(selectedTags.value);
    return sessions.value.filter((s) => (s.tags ?? []).some((t) => sel.has(t)));
  });

  const WAITING_STATES = new Set(['awaiting_reply', 'awaiting_approval', 'errored', 'stalled']);
  const FINISHED_STATUSES = new Set(['completed', 'failed', 'cancelled']);

  function newestFirst(list: SessionRecord[]): SessionRecord[] {
    return [...list].sort(
      (a, b) =>
        (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0) || b.created_at - a.created_at,
    );
  }

  function isWaiting(s: SessionRecord): boolean {
    return (
      s.status === 'running' &&
      s.attention_state !== undefined &&
      WAITING_STATES.has(s.attention_state)
    );
  }

  const waitingSessions = computed(() => newestFirst(sessions.value.filter(isWaiting)));
  const runningSessions = computed(() =>
    newestFirst(sessions.value.filter((s) => s.status === 'running' && !isWaiting(s))),
  );
  const finishedSessions = computed(() =>
    newestFirst(sessions.value.filter((s) => FINISHED_STATUSES.has(s.status))),
  );
  const groupCounts = computed(() => ({
    all: sessions.value.length,
    waiting: waitingSessions.value.length,
    running: runningSessions.value.length,
    finished: finishedSessions.value.length,
  }));

  const REFETCH_DEBOUNCE_MS = 400;
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;

  /** Attention changes may not broadcast session:updated: debounce a full refetch. */
  function refetchSoon(): void {
    if (refetchTimer) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      void fetchSessions();
    }, REFETCH_DEBOUNCE_MS);
  }

  function toggleTag(tag: string): void {
    const idx = selectedTags.value.indexOf(tag);
    if (idx >= 0) selectedTags.value.splice(idx, 1);
    else selectedTags.value.push(tag);
  }

  function clearTagFilter(): void {
    selectedTags.value = [];
  }

  async function fetchSessions(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch('/api/sessions');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      sessions.value = (await res.json()) as SessionRecord[];
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch sessions';
    } finally {
      loading.value = false;
    }
  }

  function handleWsMessage(msg: HubToDashboardMessage): void {
    // ME-23: extract into a local const so TypeScript narrows correctly even
    // if the compiler cannot prove msg.session is stable across the block.
    if (msg.type === 'session:updated') {
      const session = msg.session;
      const idx = sessions.value.findIndex((s) => s.id === session.id);
      if (idx >= 0) {
        sessions.value[idx] = session;
      } else {
        sessions.value.unshift(session);
      }
    }
  }

  interface BgSessionResult {
    status: 201 | 202;
    requestId: string;
    sessionId?: string;
    name?: string;
    pending?: boolean;
  }

  async function postAction(url: string, body?: unknown): Promise<Response> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    });
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        /* non-JSON error body */
      }
      throw new Error(msg);
    }
    return res;
  }

  async function startBgSession(
    machineId: string,
    opts: { prompt: string; cwd: string },
  ): Promise<BgSessionResult> {
    const res = await postAction(
      `/api/machines/${encodeURIComponent(machineId)}/bg-sessions`,
      opts,
    );
    const data = (await res.json()) as Omit<BgSessionResult, 'status'>;
    return { ...data, status: res.status === 201 ? 201 : 202 };
  }

  async function attachSession(
    id: string,
    size?: { cols: number; rows: number },
    mode?: 'control' | 'readonly',
  ): Promise<{ sharedSize: boolean | null; mode: 'control' | 'readonly' }> {
    const res = await postAction(`/api/sessions/${encodeURIComponent(id)}/attach`, {
      ...(size ?? {}),
      ...(mode ? { mode } : {}),
    });
    if (res.status === 202) return { sharedSize: null, mode: mode ?? 'control' };
    const data = (await res.json()) as { sharedSize?: boolean; mode?: 'control' | 'readonly' };
    return { sharedSize: data.sharedSize ?? false, mode: data.mode ?? mode ?? 'control' };
  }

  async function fitSession(id: string): Promise<void> {
    await postAction(`/api/sessions/${encodeURIComponent(id)}/fit`);
  }

  async function detachSession(id: string): Promise<void> {
    await postAction(`/api/sessions/${encodeURIComponent(id)}/detach`);
  }

  async function stopBgSession(id: string): Promise<void> {
    await postAction(`/api/sessions/${encodeURIComponent(id)}/stop`);
  }

  async function fetchTranscript(
    id: string,
    limit = 100,
  ): Promise<{ messages: TranscriptMessage[]; truncated: boolean }> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/transcript?limit=${limit}`);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const data = (await res.json()) as { error?: string };
        if (data.error) msg = data.error;
      } catch {
        /* non-JSON error body */
      }
      throw new Error(msg);
    }
    return (await res.json()) as { messages: TranscriptMessage[]; truncated: boolean };
  }

  async function continueSession(id: string, text: string): Promise<{ forkedSessionId?: string }> {
    const res = await postAction(`/api/sessions/${encodeURIComponent(id)}/continue`, { text });
    return (await res.json()) as { forkedSessionId?: string };
  }

  async function rehostSession(
    id: string,
    opts?: { interrupt?: boolean },
  ): Promise<{ kind: 'ok' } | { kind: 'working' }> {
    const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/rehost`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts?.interrupt ? { interrupt: true } : {}),
    });
    if (res.ok) return { kind: 'ok' };
    let msg = `HTTP ${res.status}`;
    let code: string | undefined;
    try {
      const data = (await res.json()) as { error?: string; code?: string };
      if (data.error) msg = data.error;
      code = data.code;
    } catch {
      /* non-JSON error body */
    }
    if (res.status === 409 && code === 'session_working') return { kind: 'working' };
    throw new Error(msg);
  }

  return {
    rehostSession,
    fetchTranscript,
    continueSession,
    sessions,
    loading,
    error,
    activeSessions,
    sessionById,
    selectedTags,
    allTags,
    filteredSessions,
    waitingSessions,
    runningSessions,
    finishedSessions,
    groupCounts,
    refetchSoon,
    toggleTag,
    clearTagFilter,
    fetchSessions,
    handleWsMessage,
    startBgSession,
    attachSession,
    fitSession,
    detachSession,
    stopBgSession,
  };
});
