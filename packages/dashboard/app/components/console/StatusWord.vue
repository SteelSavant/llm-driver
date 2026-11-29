<script setup lang="ts">
import { computed } from 'vue';

export type StatusTone = 'accent' | 'amber' | 'ice' | 'fault' | 'mid';

interface Props {
  label: string;
  tone?: StatusTone;
}

const props = withDefaults(defineProps<Props>(), { tone: 'mid' });

const toneVar = computed<string>(() => {
  switch (props.tone) {
    case 'accent':
      return 'var(--v-theme-primary)';
    case 'amber':
      return 'var(--v-theme-warning)';
    case 'ice':
      return 'var(--v-theme-info)';
    case 'fault':
      return 'var(--v-theme-error)';
    default:
      return 'var(--v-theme-text-mid)';
  }
});
</script>

<template>
  <span class="status-word" :data-tone="tone" :style="{ '--tone': toneVar }">
    <span class="status-word__square" aria-hidden="true" />
    <span class="status-word__label">{{ label }}</span>
  </span>
</template>

<style scoped>
.status-word {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: rgb(var(--tone));
}
.status-word__square {
  width: 8px;
  height: 8px;
  flex: none;
  background: rgb(var(--tone));
}
.status-word__label {
  font-size: 13px;
  font-weight: 500;
}
</style>
