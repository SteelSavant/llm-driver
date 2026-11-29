<script setup lang="ts">
import type { StatusTone } from './StatusWord.vue';

export interface ReadoutItem {
  label: string;
  value: string;
  tone?: StatusTone;
}

interface Props {
  items: ReadoutItem[];
}

defineProps<Props>();

function toneColor(tone: StatusTone | undefined): string {
  switch (tone) {
    case 'accent':
      return 'rgb(var(--v-theme-primary))';
    case 'amber':
      return 'rgb(var(--v-theme-warning))';
    case 'ice':
      return 'rgb(var(--v-theme-info))';
    case 'fault':
      return 'rgb(var(--v-theme-error))';
    default:
      return 'rgb(var(--v-theme-on-surface))';
  }
}
</script>

<template>
  <dl class="readout">
    <div v-for="item in items" :key="item.label" class="readout__item">
      <dt class="readout__label">{{ item.label }}</dt>
      <dd class="readout__value" :style="{ color: toneColor(item.tone) }">{{ item.value }}</dd>
    </div>
  </dl>
</template>

<style scoped>
.readout {
  display: flex;
  flex-wrap: wrap;
  gap: 16px 32px;
  margin: 0;
}
.readout__item {
  display: flex;
  flex-direction: column-reverse;
}
.readout__label {
  font-size: 12px;
  color: rgb(var(--v-theme-text-mid));
}
.readout__value {
  margin: 0;
  font-size: 22px;
  font-weight: 300;
}
</style>
