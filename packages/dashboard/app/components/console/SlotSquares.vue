<script setup lang="ts">
import { computed } from 'vue';

interface Props {
  used: number;
  total: number;
  label?: string;
}

const props = defineProps<Props>();

const MAX_SHOWN = 16;

const squares = computed(() => {
  const shown = Math.min(props.total, MAX_SHOWN);
  const out: Array<'used' | 'free'> = [];
  for (let i = 0; i < shown; i++) out.push(i < props.used ? 'used' : 'free');
  return out;
});

const hidden = computed(() => Math.max(0, props.total - MAX_SHOWN));
const over = computed(() => Math.max(0, props.used - props.total));

const text = computed(() => {
  const base = `${props.used} of ${props.total} slots in use`;
  return props.label ? `${props.label}: ${base}` : base;
});
</script>

<template>
  <span class="slots" role="img" :aria-label="text">
    <span class="slots__sr">{{ text }}</span>
    <span class="slots__squares" aria-hidden="true">
      <span
        v-for="(state, i) in squares"
        :key="i"
        class="slots__square"
        :data-state="state"
      />
      <span v-if="hidden > 0" class="slots__more">+{{ hidden }}</span>
      <span v-for="n in over" :key="`over-${n}`" class="slots__square" data-state="over" />
    </span>
  </span>
</template>

<style scoped>
.slots {
  display: inline-flex;
  align-items: center;
}
.slots__squares {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}
.slots__square {
  box-sizing: border-box;
  width: 10px;
  height: 10px;
  border: 1px solid rgb(var(--v-border-color));
}
.slots__square[data-state='used'] {
  background: rgb(var(--v-theme-primary));
  border-color: rgb(var(--v-theme-primary));
}
.slots__square[data-state='over'] {
  background: rgb(var(--v-theme-error));
  border-color: rgb(var(--v-theme-error));
}
.slots__more {
  font-size: 12px;
  color: rgb(var(--v-theme-text-mid));
}
.slots__sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}
</style>
