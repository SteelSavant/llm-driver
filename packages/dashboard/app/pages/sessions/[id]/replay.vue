<script setup lang="ts">
import { ref, onMounted, onUnmounted, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useTerminal } from '../../../composables/useTerminal';
import { useReplay } from '../../../composables/useReplay';
import { useSessionsStore } from '../../../stores/sessions';
import type { StatusTone } from '../../../components/console/StatusWord.vue';

definePageMeta({ layout: 'default' });

const route = useRoute();
const router = useRouter();
const sessionsStore = useSessionsStore();
const sessionId = computed(() => route.params.id as string);
const session = computed(() => sessionsStore.sessionById.get(sessionId.value));
const containerRef = ref<HTMLElement | null>(null);
const { write } = useTerminal(containerRef);
const replay = useReplay();

const speedOptions = [0.5, 1, 2, 4, 8];

const reviewedNow = ref(false);
const reviewError = ref<string | null>(null);
const reviewing = ref(false);
const isReviewed = computed(() => reviewedNow.value || session.value?.reviewed_at !== undefined);

const tone = computed<StatusTone>(() => {
  const status = session.value?.status;
  if (status === 'completed') return 'accent';
  if (status === 'failed') return 'fault';
  return 'mid';
});

async function loadAll(): Promise<void> {
  await Promise.all([replay.loadRecording(sessionId.value), replay.loadMarkers(sessionId.value)]);
}

onMounted(async () => {
  if (!session.value) void sessionsStore.fetchSessions();
  replay.setWriteCallback(write);
  await loadAll();
});

onUnmounted(() => replay.dispose());

async function markReviewed(): Promise<void> {
  reviewing.value = true;
  reviewError.value = null;
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId.value)}/reviewed`, {
      method: 'POST',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    reviewedNow.value = true;
  } catch (e) {
    reviewError.value = e instanceof Error ? e.message : 'Failed to mark reviewed';
  } finally {
    reviewing.value = false;
  }
}

function onScrub(event: Event): void {
  const pct = Number((event.target as HTMLInputElement).value);
  replay.seek((pct / 100) * replay.duration.value);
}

function formatTime(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, '0')}`;
}
</script>

<template>
  <div class="replay">
    <header class="replay__head">
      <button type="button" class="replay__btn" @click="router.back()">Back</button>
      <h1 class="replay__title">Replay</h1>
      <span v-if="session" class="replay__prompt">{{ session.prompt }}</span>
    </header>

    <p v-if="!session && !sessionsStore.loading" class="replay__note" role="status">
      Session not found.
    </p>

    <div v-if="replay.error.value" class="replay__error" role="alert">
      <span>{{ replay.error.value }}</span>
      <button type="button" class="replay__btn" @click="loadAll()">Retry</button>
    </div>
    <p v-if="replay.markersError.value" class="replay__note" role="status">
      Event markers unavailable: {{ replay.markersError.value }}
    </p>

    <div class="replay__body">
      <section class="replay__player">
        <!-- Terminal — HI-04: container must mount unconditionally so
             useTerminal can attach to the ref on first mount. The loading
             label is overlaid via v-show so the DOM node persists across state. -->
        <div class="replay__terminal">
          <div ref="containerRef" class="replay__xterm" />
          <div v-show="replay.loading.value" class="replay__loading" role="status">
            Loading recording…
          </div>
        </div>

        <div class="replay__controls">
          <button
            type="button"
            class="replay__btn"
            @click="replay.playing.value ? replay.pause() : replay.play()"
          >
            {{ replay.playing.value ? 'Pause' : 'Play' }}
          </button>
          <button type="button" class="replay__btn" @click="replay.prevEvent()">Prev event</button>
          <button type="button" class="replay__btn" @click="replay.nextEvent()">Next event</button>
          <span class="replay__time">
            {{ formatTime(replay.currentTime.value) }} / {{ formatTime(replay.duration.value) }}
          </span>
        </div>

        <div class="replay__scrub">
          <ConsoleReplayMarkers
            :markers="replay.markers.value"
            :duration-ms="replay.duration.value"
            :current-index="replay.currentMarkerIndex.value"
            @seek="replay.seek($event)"
          />
          <input
            type="range"
            class="replay__range"
            min="0"
            max="100"
            step="0.1"
            aria-label="Scrub"
            :value="replay.progress.value"
            @input="onScrub"
          />
        </div>

        <div class="replay__speeds" role="group" aria-label="Speed">
          <button
            v-for="s in speedOptions"
            :key="s"
            type="button"
            class="replay__btn"
            :aria-pressed="replay.speed.value === s"
            :class="{ 'replay__btn--on': replay.speed.value === s }"
            @click="replay.setSpeed(s)"
          >
            {{ s }}x
          </button>
        </div>
      </section>

      <aside v-if="session" class="replay__side">
        <ConsoleStatusWord :label="session.status" :tone="tone" />
        <ConsoleFactsPanel :session="session" />
        <button
          type="button"
          class="replay__btn"
          :disabled="isReviewed || reviewing"
          @click="markReviewed()"
        >
          {{ isReviewed ? 'Reviewed' : 'Mark reviewed' }}
        </button>
        <p v-if="reviewError" class="replay__note" role="alert">{{ reviewError }}</p>
      </aside>
    </div>
  </div>
</template>

<style scoped>
.replay {
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.replay__head {
  display: flex;
  align-items: center;
  gap: 16px;
}
.replay__title {
  margin: 0;
  font-size: 22px;
  font-weight: 300;
}
.replay__prompt,
.replay__note {
  color: rgb(var(--v-theme-text-mid));
  font-size: 13px;
  margin: 0;
}
.replay__error {
  display: flex;
  align-items: center;
  gap: 16px;
  color: rgb(var(--v-theme-error));
  border: 1px solid rgb(var(--v-theme-error));
  padding: 8px 16px;
}
.replay__body {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 24px;
}
@media (min-width: 960px) {
  .replay__body {
    grid-template-columns: minmax(0, 1fr) 320px;
    align-items: start;
  }
}
.replay__player,
.replay__side {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}
.replay__terminal {
  position: relative;
  height: 450px;
  border: 1px solid rgb(var(--v-border-color));
}
.replay__xterm {
  width: 100%;
  height: 100%;
}
.replay__loading {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-text-mid));
}
.replay__controls,
.replay__speeds {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.replay__time {
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.replay__scrub {
  display: flex;
  flex-direction: column;
}
.replay__range {
  width: 100%;
  min-height: 44px;
  accent-color: rgb(var(--v-theme-primary));
}
.replay__btn {
  min-height: 44px;
  min-width: 44px;
  padding: 0 16px;
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgb(var(--v-border-color));
  cursor: pointer;
  font: inherit;
}
.replay__btn:disabled {
  color: rgb(var(--v-theme-text-mid));
  cursor: default;
}
.replay__btn--on {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
</style>
