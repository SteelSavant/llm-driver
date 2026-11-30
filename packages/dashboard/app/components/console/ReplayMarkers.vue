<script setup lang="ts">
import { computed } from 'vue';

export interface ReplayMarkerItem {
  id: number | string;
  offsetMs: number;
  kind: string;
  label: string;
}

interface Props {
  markers: ReplayMarkerItem[];
  durationMs: number;
  currentIndex?: number;
}

const props = withDefaults(defineProps<Props>(), { currentIndex: -1 });
const emit = defineEmits<{ (e: 'seek', offsetMs: number): void }>();

type Family = 'tool' | 'prompt' | 'stop' | 'failure' | 'other';

function familyOf(kind: string): Family {
  const k = kind.toLowerCase();
  if (k.includes('fail') || k.includes('error')) return 'failure';
  if (k.includes('stop')) return 'stop';
  if (k.includes('tool')) return 'tool';
  if (k.includes('prompt')) return 'prompt';
  return 'other';
}

function clock(ms: number): string {
  const s = Math.floor(Math.max(0, ms) / 1000);
  return `${Math.floor(s / 60)}:${(s % 60).toString().padStart(2, '0')}`;
}

const items = computed(() =>
  props.markers.map((m, i) => ({
    id: m.id,
    offsetMs: m.offsetMs,
    family: familyOf(m.kind),
    left: Math.min(100, Math.max(0, (m.offsetMs / props.durationMs) * 100)),
    aria: `${m.label} at ${clock(m.offsetMs)}`,
    current: i === props.currentIndex,
  })),
);
</script>

<template>
  <!-- Markers are dense, so each hit area is only 24px wide. The 44px
       path is the Previous/Next event buttons next to the scrub bar. -->
  <div v-if="durationMs > 0" class="markers" data-testid="markers">
    <button
      v-for="m in items"
      :key="m.id"
      type="button"
      class="markers__mark"
      :class="{ 'markers__mark--current': m.current }"
      :data-kind="m.family"
      :data-current="m.current ? 'true' : undefined"
      :style="{ left: `${m.left}%` }"
      :aria-label="m.aria"
      :title="m.aria"
      @click="emit('seek', m.offsetMs)"
    >
      <span class="markers__tick" aria-hidden="true" />
    </button>
  </div>
</template>

<style scoped>
.markers {
  position: relative;
  width: 100%;
  height: 24px;
}
.markers__mark {
  position: absolute;
  top: 0;
  width: 24px;
  height: 24px;
  margin-left: -12px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: pointer;
  display: flex;
  justify-content: center;
  --tone: rgb(var(--v-theme-text-mid));
}
.markers__mark[data-kind='tool'] {
  --tone: rgb(var(--v-theme-info));
}
.markers__mark[data-kind='prompt'] {
  --tone: rgb(var(--v-theme-primary));
}
.markers__mark[data-kind='stop'] {
  --tone: rgb(var(--v-theme-warning));
}
.markers__mark[data-kind='failure'] {
  --tone: rgb(var(--v-theme-error));
}
.markers__tick {
  width: 2px;
  height: 12px;
  align-self: center;
  background: var(--tone);
}
.markers__mark--current .markers__tick {
  width: 4px;
  height: 20px;
}
.markers__mark:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
}
</style>
