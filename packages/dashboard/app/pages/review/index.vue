<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import type { SessionRecord } from '@chq/shared/browser';
import { useReviewStore } from '../../stores/review';

definePageMeta({ layout: 'default' });

const store = useReviewStore();
const started = ref(false);
const confirmingAll = ref(false);
const expandedId = ref<string | null>(null);
const now = ref(Math.floor(Date.now() / 1000));
let tick: ReturnType<typeof setInterval> | null = null;

onMounted(async () => {
  tick = setInterval(() => {
    now.value = Math.floor(Date.now() / 1000);
  }, 30_000);
  await store.fetchDigest();
  started.value = true;
});

onUnmounted(() => {
  if (tick) clearInterval(tick);
});

function relative(ts: number): string {
  const diff = Math.max(0, now.value - ts);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86_400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86_400)}d ago`;
}

const sinceText = computed(() => relative(store.since));
const loadingState = computed(() => !started.value || (store.loading && store.sessions.length === 0));

const rows = computed(() =>
  [...store.sessions].sort(
    (a, b) => (b.ended_at ?? b.created_at) - (a.ended_at ?? a.created_at),
  ),
);

function titleOf(s: SessionRecord): string {
  return s.display_name ?? (s.prompt.slice(0, 80) || s.id);
}

function toneOf(s: SessionRecord): 'accent' | 'fault' | 'mid' {
  if (s.status === 'completed') return 'accent';
  if (s.status === 'failed') return 'fault';
  return 'mid';
}

function toggle(id: string): void {
  expandedId.value = expandedId.value === id ? null : id;
}

function seeAll(): void {
  store.markAllSeen();
  confirmingAll.value = false;
}
</script>

<template>
  <div class="review">
    <header class="review__header">
      <h1 class="review__title">Review</h1>
      <span class="review__total">{{ store.count }} since {{ sinceText }}</span>
    </header>

    <ConsoleRowList
      :loading="loadingState"
      :error="store.error ? `Failed to load review: ${store.error}` : null"
      :empty="rows.length === 0"
      :empty-text="`Nothing to review since ${sinceText}.`"
      @retry="store.fetchDigest()"
    >
      <li v-for="s in rows" :key="s.id" class="review__row">
        <button
          type="button"
          class="review__summary"
          :aria-expanded="expandedId === s.id"
          @click="toggle(s.id)"
        >
          <ConsoleStatusWord :label="s.status" :tone="toneOf(s)" />
          <span class="review__label">{{ titleOf(s) }}</span>
          <span class="review__sub">
            {{ s.machine_id }}<template v-if="s.ended_at"> / {{ relative(s.ended_at) }}</template>
          </span>
        </button>
        <div v-if="expandedId === s.id" class="review__facts">
          <ConsoleFactsPanel :session="s" />
        </div>
        <div class="review__actions">
          <NuxtLink :to="`/sessions/${s.id}/replay`" class="review__btn">Open replay</NuxtLink>
          <button type="button" class="review__btn" @click="store.markReviewed(s.id)">
            Mark reviewed
          </button>
        </div>
      </li>
    </ConsoleRowList>

    <div v-if="started && !store.error && rows.length > 0" class="review__bar">
      <ConsoleConfirmStrip
        v-if="confirmingAll"
        :message="`Mark all ${store.count} as seen? They will be hidden until new sessions finish.`"
        cancel-label="Cancel"
        confirm-label="Mark all seen"
        @cancel="confirmingAll = false"
        @confirm="seeAll"
      />
      <ConsoleActionBar v-else primary-label="Mark all seen" @primary="confirmingAll = true" />
    </div>
  </div>
</template>

<style scoped>
.review {
  display: flex;
  flex-direction: column;
  gap: 24px;
  width: 100%;
  max-width: 720px;
  min-width: 0;
  margin: 0 auto;
  overflow-x: hidden;
}
.review__header {
  display: flex;
  align-items: baseline;
  gap: 12px;
}
.review__title {
  flex-grow: 1;
  margin: 0;
  font-size: 24px;
  font-weight: 500;
  line-height: 1.2;
}
.review__total {
  font-size: 13px;
  opacity: 0.7;
}
.review__row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 0;
}
.review__summary {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  width: 100%;
  min-height: 44px;
  padding: 0;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-align: left;
  cursor: pointer;
}
.review__label {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.review__sub {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  opacity: 0.7;
}
.review__facts {
  padding: 8px 0;
}
.review__actions {
  display: flex;
  gap: 8px;
}
.review__btn {
  display: inline-flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-height: 44px;
  padding: 0 14px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-decoration: none;
  cursor: pointer;
}
.review__bar {
  position: sticky;
  bottom: calc(56px + env(safe-area-inset-bottom));
  z-index: 1;
}
@media (min-width: 960px) {
  .review__bar {
    bottom: 0;
  }
}
</style>
