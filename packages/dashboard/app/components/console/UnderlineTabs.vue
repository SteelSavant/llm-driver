<script setup lang="ts">
import { ref } from 'vue';

interface TabItem {
  key: string;
  label: string;
  count?: number;
}

interface Props {
  modelValue: string;
  items: TabItem[];
  label: string;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  'update:modelValue': [value: string];
}>();

const tabRefs = ref<HTMLButtonElement[]>([]);

function select(index: number): void {
  const item = props.items[index];
  if (!item) return;
  emit('update:modelValue', item.key);
  tabRefs.value[index]?.focus();
}

function onKeydown(event: KeyboardEvent, index: number): void {
  const last = props.items.length - 1;
  let next: number;
  if (event.key === 'ArrowRight') next = index === last ? 0 : index + 1;
  else if (event.key === 'ArrowLeft') next = index === 0 ? last : index - 1;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = last;
  else return;
  event.preventDefault();
  select(next);
}

function isActive(key: string): boolean {
  return key === props.modelValue;
}
</script>

<template>
  <div class="underline-tabs" role="tablist" :aria-label="label">
    <button
      v-for="(item, index) in items"
      :key="item.key"
      :ref="
        (el) => {
          if (el) tabRefs[index] = el as HTMLButtonElement;
        }
      "
      type="button"
      role="tab"
      class="underline-tabs__tab"
      :class="{ 'underline-tabs__tab--active': isActive(item.key) }"
      :aria-selected="isActive(item.key)"
      :tabindex="isActive(item.key) ? 0 : -1"
      @click="select(index)"
      @keydown="onKeydown($event, index)"
    >
      <span>{{ item.label }}</span>
      <span v-if="item.count !== undefined" class="underline-tabs__count">{{ item.count }}</span>
    </button>
  </div>
</template>

<style scoped>
.underline-tabs {
  display: flex;
  overflow-x: auto;
  border-bottom: 1px solid var(--v-border-color, currentColor);
  scrollbar-width: none;
}
.underline-tabs::-webkit-scrollbar {
  display: none;
}
.underline-tabs__tab {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  min-width: 44px;
  padding: 0 16px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  opacity: 0.7;
  cursor: pointer;
  white-space: nowrap;
}
.underline-tabs__tab--active {
  border-bottom-color: rgb(var(--v-theme-primary));
  opacity: 1;
}
.underline-tabs__count {
  opacity: 0.7;
}
.underline-tabs__tab:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
</style>
