import { ref, onScopeDispose } from 'vue';
import { defineStore } from 'pinia';

export type LaneState = 'running' | 'waiting' | 'done' | 'failed';

export interface LaneSegment {
  from: number;
  to: number;
  state: LaneState;
}

export interface Lane {
  sessionId: string;
  machineId: string;
  label: string;
  kind?: string;
  segments: LaneSegment[];
}

export interface LanesEntry {
  from: number;
  to: number;
  lanes: Lane[];
  loading: boolean;
  error: string | null;
  fetchedAt: number | null;
}

export interface FetchLanesOpts {
  minutes?: number;
  machineId?: string;
}

const DEFAULT_MINUTES = 60;
const REFRESH_DEBOUNCE_MS = 5000;

function emptyEntry(): LanesEntry {
  return { from: 0, to: 0, lanes: [], loading: false, error: null, fetchedAt: null };
}

export const useActivityStore = defineStore('activity', () => {
  const entries = ref<Record<string, LanesEntry>>({});
  // Options used per key, so refresh() refetches with the same window.
  const lastOpts = new Map<string, FetchLanesOpts>();
  let lastRefreshAt = -Infinity;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;
  let autoTimer: ReturnType<typeof setInterval> | null = null;

  /** Entry for 'all' or a machineId; an empty, idle entry when never fetched. */
  function lanesFor(key: string): LanesEntry {
    return entries.value[key] ?? emptyEntry();
  }

  async function fetchLanes(opts: FetchLanesOpts = {}): Promise<void> {
    const key = opts.machineId ?? 'all';
    const minutes = opts.minutes ?? DEFAULT_MINUTES;
    lastOpts.set(key, { ...opts, minutes });
    const entry = entries.value[key] ?? (entries.value[key] = emptyEntry());
    entry.loading = true;
    entry.error = null;
    const params = new URLSearchParams({ minutes: String(minutes) });
    if (opts.machineId) params.set('machineId', opts.machineId);
    try {
      const res = await fetch(`/api/activity/lanes?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { from: number; to: number; lanes: Lane[] };
      entry.from = data.from;
      entry.to = data.to;
      entry.lanes = data.lanes;
      entry.fetchedAt = Date.now();
    } catch (e) {
      entry.error = e instanceof Error ? e.message : 'Failed to fetch activity lanes';
    } finally {
      entry.loading = false;
    }
  }

  function runRefresh(): void {
    lastRefreshAt = Date.now();
    for (const opts of lastOpts.values()) void fetchLanes(opts);
  }

  /** Refetch every key fetched so far; at most once per 5s (a trailing call covers bursts). */
  function refresh(): void {
    if (lastOpts.size === 0 || refreshTimer) return;
    const wait = lastRefreshAt + REFRESH_DEBOUNCE_MS - Date.now();
    if (wait <= 0) {
      runRefresh();
      return;
    }
    refreshTimer = setTimeout(() => {
      refreshTimer = null;
      runRefresh();
    }, wait);
  }

  function startAutoRefresh(intervalMs = 30000): void {
    stopAutoRefresh();
    autoTimer = setInterval(refresh, intervalMs);
  }

  function stopAutoRefresh(): void {
    if (autoTimer) clearInterval(autoTimer);
    autoTimer = null;
  }

  onScopeDispose(() => {
    stopAutoRefresh();
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
  });

  return { entries, lanesFor, fetchLanes, refresh, startAutoRefresh, stopAutoRefresh };
});
