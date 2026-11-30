import { ref, computed } from 'vue';
import { defineStore } from 'pinia';
import type { SessionRecord } from '@chq/shared/browser';

const SINCE_KEY = 'chq.review.since';
const SEVEN_DAYS_S = 7 * 24 * 60 * 60;
const DIGEST_LIMIT = 50;

function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readSince(): number {
  const raw = storage()?.getItem(SINCE_KEY);
  const parsed = raw === null || raw === undefined ? NaN : Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : nowSeconds() - SEVEN_DAYS_S;
}

function persistSince(value: number): void {
  try {
    storage()?.setItem(SINCE_KEY, String(value));
  } catch {
    /* storage unavailable or full: since stays in memory only */
  }
}

export const useReviewStore = defineStore('review', () => {
  const sessions = ref<SessionRecord[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  const since = ref<number>(readSince());

  const count = computed(() => sessions.value.length);

  async function fetchDigest(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch(`/api/review?since=${since.value}&limit=${DIGEST_LIMIT}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { since: number; sessions: SessionRecord[] };
      sessions.value = data.sessions;
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch review digest';
    } finally {
      loading.value = false;
    }
  }

  /** POSTs the reviewed mark. Returns true on success (404 counts as done). */
  async function markReviewed(id: string): Promise<boolean> {
    const idx = sessions.value.findIndex((s) => s.id === id);
    const removed = idx >= 0 ? sessions.value[idx]! : null;
    if (idx >= 0) sessions.value.splice(idx, 1);
    error.value = null;
    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/reviewed`, {
        method: 'POST',
      });
      // 404: already gone, stays removed
      if (!res.ok && res.status !== 404) throw new Error(`HTTP ${res.status}`);
      return true;
    } catch (e) {
      if (removed) sessions.value.splice(Math.min(idx, sessions.value.length), 0, removed);
      error.value = e instanceof Error ? e.message : 'Failed to mark session reviewed';
      return false;
    }
  }

  /** Advance the "since last visit" marker to now and clear the list. */
  function markAllSeen(): void {
    since.value = nowSeconds();
    persistSince(since.value);
    sessions.value = [];
  }

  return { sessions, loading, error, since, count, fetchDigest, markReviewed, markAllSeen };
});
