<script setup lang="ts">
interface Props {
  loading?: boolean;
  error?: string | null;
  empty?: boolean;
  emptyText?: string;
}

withDefaults(defineProps<Props>(), {
  loading: false,
  error: null,
  empty: false,
  emptyText: 'Nothing here yet.',
});

const emit = defineEmits<{
  retry: [];
}>();
</script>

<template>
  <p v-if="loading" class="row-list__state" aria-busy="true" role="status">Loading</p>
  <div v-else-if="error" class="row-list__state row-list__state--error" role="alert">
    <p class="row-list__message">{{ error }}</p>
    <button type="button" class="row-list__retry" @click="emit('retry')">Retry</button>
  </div>
  <p v-else-if="empty" class="row-list__state">{{ emptyText }}</p>
  <ul v-else class="row-list" role="list">
    <slot />
  </ul>
</template>

<style scoped>
.row-list {
  margin: 0;
  padding: 0;
  list-style: none;
}
.row-list :slotted(li) {
  min-height: 56px;
  border-bottom: 1px solid var(--v-border-color, currentColor);
}
.row-list :slotted(li:last-child) {
  border-bottom: 0;
}
.row-list__state {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 56px;
  margin: 0;
  padding: 0 16px;
  color: rgb(var(--v-theme-on-surface));
  opacity: 0.8;
}
.row-list__state--error {
  color: rgb(var(--v-theme-error));
  opacity: 1;
}
.row-list__message {
  margin: 0;
}
.row-list__retry {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  cursor: pointer;
}
.row-list__retry:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
</style>
