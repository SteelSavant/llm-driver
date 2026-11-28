import { ref, computed, onScopeDispose } from 'vue';
import { defineStore } from 'pinia';
import type { AttentionItem } from '@chq/shared/browser';

/** Session context the hub joins onto each GET /api/attention entry. */
export interface AttentionSessionContext {
  name: string | null;
  prompt: string | null;
  cwd: string | null;
  machineId: string;
  kind: string | null;
  isBackground: boolean;
  status: string | null;
}

export type AttentionEntry = AttentionItem & { session: AttentionSessionContext };

/** Hub confirms a reply within 60s; wait slightly longer before refetching. */
const REPLY_WAIT_MS = 65_000;
const REFETCH_DEBOUNCE_MS = 400;

export const useAttentionStore = defineStore('attention', () => {
  const items = ref<AttentionEntry[]>([]);
  const loading = ref(false);
  const error = ref<string | null>(null);
  /** Item ids with a reply sent and not yet confirmed via attention:resolved. */
  const pendingReplies = ref<Record<string, true>>({});
  /** Per-item action error (reply/resolve failures). */
  const actionErrors = ref<Record<string, string>>({});

  const openCount = computed(() => items.value.length);
  const needsReply = computed(() => items.value.filter((i) => i.state === 'awaiting_reply'));
  const approvals = computed(() => items.value.filter((i) => i.state === 'awaiting_approval'));
  const problems = computed(() =>
    items.value.filter((i) => i.state === 'errored' || i.state === 'stalled'),
  );
  const done = computed(() =>
    items.value.filter(
      (i) => !['awaiting_reply', 'awaiting_approval', 'errored', 'stalled'].includes(i.state),
    ),
  );

  const replyTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let refetchTimer: ReturnType<typeof setTimeout> | null = null;

  function clearPending(id: string): void {
    const t = replyTimers.get(id);
    if (t) clearTimeout(t);
    replyTimers.delete(id);
    if (pendingReplies.value[id]) {
      pendingReplies.value = Object.fromEntries(Object.entries(pendingReplies.value).filter(([key]) => key !== id));
    }
  }

  async function fetchItems(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch('/api/attention?state=open&limit=200');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { items: AttentionEntry[] };
      items.value = body.items;
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch inbox';
    } finally {
      loading.value = false;
    }
  }

  /** attention:upserted may lack session context: debounce a full refetch. */
  function handleUpserted(): void {
    if (refetchTimer) clearTimeout(refetchTimer);
    refetchTimer = setTimeout(() => {
      refetchTimer = null;
      void fetchItems();
    }, REFETCH_DEBOUNCE_MS);
  }

  /** attention:resolved: drop the card and clear its pending state. */
  function handleResolved(id: string): void {
    items.value = items.value.filter((i) => i.id !== id);
    clearPending(id);
    actionErrors.value = Object.fromEntries(Object.entries(actionErrors.value).filter(([key]) => key !== id));
  }

  function readableError(status: number, fallback: string): string {
    if (status === 409)
      return 'Cannot send now: the machine is offline, a reply is already pending, or the item is resolved.';
    if (status === 422)
      return 'Replies are only supported for background sessions. Reply in the terminal.';
    if (status === 404) return 'This item no longer exists.';
    return fallback;
  }

  async function readErrorBody(res: Response): Promise<string> {
    try {
      const body = (await res.json()) as { error?: string };
      return body.error ?? `HTTP ${res.status}`;
    } catch {
      return `HTTP ${res.status}`;
    }
  }

  async function reply(id: string, text: string): Promise<boolean> {
    actionErrors.value = Object.fromEntries(Object.entries(actionErrors.value).filter(([key]) => key !== id));
    try {
      const res = await fetch(`/api/attention/${encodeURIComponent(id)}/reply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.status !== 202) {
        actionErrors.value = {
          ...actionErrors.value,
          [id]: readableError(res.status, await readErrorBody(res)),
        };
        return false;
      }
      pendingReplies.value = { ...pendingReplies.value, [id]: true };
      replyTimers.set(
        id,
        setTimeout(() => {
          // No attention:resolved arrived: refetch so the item's `error` shows.
          clearPending(id);
          void fetchItems();
        }, REPLY_WAIT_MS),
      );
      return true;
    } catch (e) {
      actionErrors.value = {
        ...actionErrors.value,
        [id]: e instanceof Error ? e.message : 'Failed to send reply',
      };
      return false;
    }
  }

  async function resolve(id: string): Promise<void> {
    try {
      const res = await fetch(`/api/attention/${encodeURIComponent(id)}/resolve`, {
        method: 'POST',
      });
      if (res.ok || res.status === 409 || res.status === 404) {
        handleResolved(id);
        return;
      }
      actionErrors.value = { ...actionErrors.value, [id]: await readErrorBody(res) };
    } catch (e) {
      actionErrors.value = {
        ...actionErrors.value,
        [id]: e instanceof Error ? e.message : 'Failed to resolve',
      };
    }
  }

  // The store owns no sockets; this only releases timers when the store scope ends.
  onScopeDispose(() => {
    if (refetchTimer) clearTimeout(refetchTimer);
    for (const t of replyTimers.values()) clearTimeout(t);
    replyTimers.clear();
  });

  return {
    items,
    loading,
    error,
    pendingReplies,
    actionErrors,
    openCount,
    needsReply,
    approvals,
    problems,
    done,
    fetchItems,
    handleUpserted,
    handleResolved,
    reply,
    resolve,
  };
});
