<script setup lang="ts">
interface Props {
  primaryLabel: string;
  secondaryLabel?: string;
  primaryDisabled?: boolean;
  secondaryTone?: 'default' | 'fault';
  busy?: boolean;
}

withDefaults(defineProps<Props>(), {
  secondaryLabel: undefined,
  primaryDisabled: false,
  secondaryTone: 'default',
  busy: false,
});

const emit = defineEmits<{
  primary: [];
  secondary: [];
}>();
</script>

<template>
  <div class="action-bar">
    <slot />
    <div class="action-bar__buttons">
      <button
        v-if="secondaryLabel"
        type="button"
        class="action-bar__btn"
        :data-tone="secondaryTone"
        :disabled="busy"
        @click="emit('secondary')"
      >
        {{ secondaryLabel }}
      </button>
      <button
        type="button"
        class="action-bar__btn action-bar__btn--primary"
        :disabled="busy || primaryDisabled"
        :aria-busy="busy"
        @click="emit('primary')"
      >
        {{ primaryLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.action-bar {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 8px 16px;
  border-top: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.action-bar__buttons {
  display: flex;
  gap: 8px;
}
.action-bar__btn {
  flex: 1;
  height: 52px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  cursor: pointer;
}
.action-bar__btn[data-tone='fault'] {
  border-color: rgb(var(--v-theme-error));
  color: rgb(var(--v-theme-error));
}
.action-bar__btn--primary {
  border-color: rgb(var(--v-theme-primary));
  background: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-on-primary, var(--v-theme-background)));
}
.action-bar__btn:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
.action-bar__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
