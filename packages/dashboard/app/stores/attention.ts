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
  source: string | null;
  lastActivityAt: number | null;
}

/** Newest pending approval of an awaiting_approval item's session. */
export interface AttentionApproval {
  id: string;
  toolName: string | null;
  toolInput: string | null;
  riskLevel: string;
  heldReason: string | null;
}

export type AttentionEntry = AttentionItem & {
  session: AttentionSessionContext;
  approval: AttentionApproval | null;
};

export type AttentionFilter = 'all' | 'questions' | 'approvals' | 'faults';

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

  const filter = ref<AttentionFilter>('all');
  /** Item brought to front by the user; ignored once it leaves the queue. */
  const frontId = ref<string | null>(null);
  /** Skipped item ids, oldest skip first; they sort after unskipped items. */
  const skippedIds = ref<string[]>([]);

  const counts = computed<Record<AttentionFilter, number>>(() => {
    const q = needsReply.value.length;
    const a = approvals.value.length;
    const f = problems.value.length;
    return { all: q + a + f, questions: q, approvals: a, faults: f };
  });

  const queue = computed<AttentionEntry[]>(() => {
    const actionable =
      filter.value === 'questions'
        ? needsReply.value
        : filter.value === 'approvals'
          ? approvals.value
          : filter.value === 'faults'
            ? problems.value
            : [...needsReply.value, ...approvals.value, ...problems.value];
    const rank = (id: string): number => skippedIds.value.indexOf(id);
    return [...actionable].sort((x, y) => {
      const rx = rank(x.id);
      const ry = rank(y.id);
      if (rx !== ry) return rx === -1 ? -1 : ry === -1 ? 1 : rx - ry;
      return x.createdAt - y.createdAt;
    });
  });

  const focused = computed<AttentionEntry | null>(
    () => queue.value.find((i) => i.id === frontId.value) ?? queue.value[0] ?? null,
  );

  const upNext = computed<AttentionEntry[]>(() => queue.value.filter((i) => i.id !== focused.value?.id));

  function bringToFront(id: string): void {
    skippedIds.value = skippedIds.value.filter((s) => s !== id);
    frontId.value = id;
  }

  function skip(): void {
    const current = focused.value;
    if (!current) return;
    skippedIds.value = [...skippedIds.value.filter((s) => s !== current.id), current.id];
    if (frontId.value === current.id) frontId.value = null;
  }

  function setActionError(id: string, message: string): void {
    actionErrors.value = { ...actionErrors.value, [id]: message };
  }

  async function sessionAction(item: AttentionEntry, url: string, init: RequestInit, failure: string): Promise<void> {
    actionErrors.value = Object.fromEntries(Object.entries(actionErrors.value).filter(([key]) => key !== item.id));
    try {
      const res = await fetch(url, init);
      if (!res.ok) setActionError(item.id, await readErrorBody(res));
    } catch (e) {
      setActionError(item.id, e instanceof Error ? e.message : failure);
    }
  }

  /** agent_view sessions are stopped; hub-owned sessions are deleted. */
  async function kill(item: AttentionEntry): Promise<void> {
    const id = encodeURIComponent(item.sessionId);
    if (item.session.source === 'agent_view') {
      await sessionAction(item, `/api/sessions/${id}/stop`, { method: 'POST' }, 'Failed to stop session');
    } else {
      await sessionAction(item, `/api/sessions/${id}`, { method: 'DELETE' }, 'Failed to kill session');
    }
  }

  /** Send a carriage return to wake the session. */
  async function nudge(item: AttentionEntry): Promise<void> {
    await sessionAction(
      item,
      `/api/sessions/${encodeURIComponent(item.sessionId)}/input`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: '\r' }),
      },
      'Failed to nudge session',
    );
  }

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
    filter,
    counts,
    queue,
    focused,
    upNext,
    bringToFront,
    skip,
    kill,
    nudge,
    fetchItems,
    handleUpserted,
    handleResolved,
    reply,
    resolve,
  };
});
