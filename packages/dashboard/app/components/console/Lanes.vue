<script setup lang="ts">
import { computed } from 'vue';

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

interface Props {
  from: number;
  to: number;
  lanes: Lane[];
  now?: number;
}

const props = defineProps<Props>();
const emit = defineEmits<{ (e: 'select', sessionId: string): void }>();

const span = computed<number>(() => Math.max(props.to - props.from, 1));
const minutes = computed<number>(() => Math.round((props.to - props.from) / 60));
const nowPct = computed<number | null>(() =>
  props.now !== undefined && props.now >= props.from && props.now <= props.to
    ? pct(props.now)
    : null,
);
const axis = computed<Array<{ text: string; left: number }>>(() => {
  const total = minutes.value;
  return [0, 1, 2, 3].map((i) => {
    const frac = i / 3;
    const ago = Math.round(total * (1 - frac));
    return { text: ago === 0 ? 'now' : `−${ago}m`, left: frac * 100 };
  });
});

function pct(t: number): number {
  const clamped = Math.min(Math.max(t, props.from), props.to);
  return ((clamped - props.from) / span.value) * 100;
}

function isMarker(seg: LaneSegment): boolean {
  return seg.to <= seg.from;
}

function segStyle(seg: LaneSegment): Record<string, string> {
  const left = pct(seg.from);
  return isMarker(seg)
    ? { left: `${left}%` }
    : { left: `${left}%`, width: `${pct(seg.to) - left}%` };
}

function segText(seg: LaneSegment): string {
  if (isMarker(seg)) return seg.state;
  const mins = Math.max(Math.round((seg.to - seg.from) / 60), 1);
  return `${seg.state} ${mins}m`;
}
</script>

<template>
  <div class="lanes">
    <p v-if="lanes.length === 0" class="lanes__empty">
      No activity in the last {{ minutes }} minutes.
    </p>
    <template v-else>
      <button
        v-for="lane in lanes"
        :key="lane.sessionId"
        type="button"
        class="lanes__row"
        :data-session="lane.sessionId"
        @click="emit('select', lane.sessionId)"
      >
        <span class="lanes__label">{{ lane.label }}</span>
        <span class="lanes__track">
          <span
            v-for="(seg, i) in lane.segments"
            :key="i"
            class="lanes__seg"
            :class="[`lanes__seg--${seg.state}`, { 'lanes__seg--marker': isMarker(seg) }]"
            :style="segStyle(seg)"
            :title="segText(seg)"
            :aria-label="segText(seg)"
            role="img"
          ></span>
          <span v-if="nowPct !== null" class="lanes__now" :style="{ left: `${nowPct}%` }"></span>
        </span>
      </button>
      <div class="lanes__axis">
        <span class="lanes__label"></span>
        <span class="lanes__axis-track">
          <span
            v-for="tick in axis"
            :key="tick.text"
            class="lanes__tick"
            :style="{ left: `${tick.left}%` }"
            >{{ tick.text }}</span
          >
        </span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.lanes {
  display: flex;
  flex-direction: column;
}
.lanes__empty {
  margin: 0;
  color: rgb(var(--v-theme-text-mid));
}
.lanes__row {
  display: flex;
  align-items: center;
  gap: 12px;
  width: 100%;
  min-height: 44px;
  padding: 0;
  background: none;
  border: 0;
  border-bottom: 1px solid rgb(var(--v-border-color));
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.lanes__label {
  flex: 0 0 140px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 13px;
}
.lanes__track,
.lanes__axis-track {
  position: relative;
  flex: 1;
  height: 16px;
}
.lanes__seg {
  position: absolute;
  top: 3px;
  height: 10px;
}
.lanes__seg--running {
  background: rgb(var(--v-theme-primary));
}
.lanes__seg--waiting {
  background: rgb(var(--v-theme-warning));
}
.lanes__seg--done {
  background: rgb(var(--v-theme-text-mid));
}
.lanes__seg--failed {
  background: rgb(var(--v-theme-error));
}
.lanes__seg--marker {
  top: 0;
  width: 2px;
  height: 16px;
}
.lanes__now {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1px;
  background: rgb(var(--v-theme-line-strong));
}
.lanes__axis {
  display: flex;
  gap: 12px;
  margin-top: 4px;
}
.lanes__tick {
  position: absolute;
  transform: translateX(-50%);
  font-size: 11px;
  color: rgb(var(--v-theme-text-mid));
}
</style>
