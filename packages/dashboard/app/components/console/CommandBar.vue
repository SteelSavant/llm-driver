<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue';

interface CommandItem {
  id: string;
  label: string;
  hint?: string;
  to: string;
}

const MAX_RESULTS = 8;

const props = defineProps<{ open: boolean; items: CommandItem[] }>();
const emit = defineEmits<{
  'update:open': [value: boolean];
  navigate: [to: string];
}>();

const query = ref('');
const activeIndex = ref(0);
const input = ref<HTMLInputElement | null>(null);
let previous: HTMLElement | null = null;

const results = computed<CommandItem[]>(() => {
  const q = query.value.trim().toLowerCase();
  const list = q
    ? props.items.filter(
        (i) => i.label.toLowerCase().includes(q) || (i.hint ?? '').toLowerCase().includes(q),
      )
    : props.items;
  return list.slice(0, MAX_RESULTS);
});

const activeId = computed(() => {
  const item = results.value[activeIndex.value];
  return item ? `cmd-opt-${item.id}` : undefined;
});

watch(query, () => {
  activeIndex.value = 0;
});

watch(
  () => props.open,
  async (isOpen, wasOpen) => {
    if (isOpen) {
      previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      query.value = '';
      activeIndex.value = 0;
      await nextTick();
      input.value?.focus();
    } else if (wasOpen) {
      previous?.focus();
      previous = null;
    }
  },
);

function close(): void {
  emit('update:open', false);
}

function choose(item: CommandItem): void {
  emit('navigate', item.to);
  close();
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault();
    close();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (results.value.length) activeIndex.value = (activeIndex.value + 1) % results.value.length;
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (results.value.length) {
      activeIndex.value = (activeIndex.value - 1 + results.value.length) % results.value.length;
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const item = results.value[activeIndex.value];
    if (item) choose(item);
  }
}
</script>

<template>
  <div v-if="open" class="cmd" data-shortcuts="off">
    <div class="cmd__scrim" data-test="command-scrim" @click="close" />
    <div class="cmd__panel" role="dialog" aria-modal="true" aria-label="Command bar">
      <input
        ref="input"
        v-model="query"
        class="cmd__input"
        type="text"
        role="combobox"
        aria-label="Search pages and sessions"
        aria-expanded="true"
        aria-controls="cmd-listbox"
        :aria-activedescendant="activeId"
        autocomplete="off"
        placeholder="Go to..."
        @keydown="onKeydown"
      />
      <ul v-if="results.length" id="cmd-listbox" class="cmd__list" role="listbox" aria-label="Results">
        <li
          v-for="(item, i) in results"
          :id="`cmd-opt-${item.id}`"
          :key="item.id"
          class="cmd__opt"
          role="option"
          :aria-selected="i === activeIndex"
          :data-active="i === activeIndex"
          @click="choose(item)"
          @mousemove="activeIndex = i"
        >
          <span class="cmd__label">{{ item.label }}</span>
          <span v-if="item.hint" class="cmd__hint">{{ item.hint }}</span>
        </li>
      </ul>
      <p v-else class="cmd__empty" role="status">No matches</p>
    </div>
  </div>
</template>

<style scoped>
.cmd__scrim {
  position: fixed;
  inset: 0;
  z-index: 2000;
  background: rgba(0, 0, 0, 0.6);
}
.cmd__panel {
  position: fixed;
  top: 12vh;
  left: 50%;
  z-index: 2001;
  width: min(560px, calc(100vw - 24px));
  transform: translateX(-50%);
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgb(var(--v-border-color));
}
.cmd__input {
  box-sizing: border-box;
  width: 100%;
  min-height: 44px;
  padding: 0 12px;
  font: inherit;
  color: inherit;
  background: transparent;
  border: 0;
  border-bottom: 1px solid rgb(var(--v-border-color));
  outline: none;
}
.cmd__input:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
.cmd__list {
  margin: 0;
  padding: 0;
  list-style: none;
  max-height: 60vh;
  overflow-y: auto;
}
.cmd__opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 44px;
  padding: 0 12px;
  cursor: pointer;
  border-left: 2px solid transparent;
}
.cmd__opt[data-active='true'] {
  border-left-color: rgb(var(--v-theme-primary));
  font-weight: 700;
}
.cmd__label,
.cmd__hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cmd__hint {
  font-size: 12px;
  opacity: 0.7;
}
.cmd__empty {
  margin: 0;
  padding: 16px 12px;
  opacity: 0.7;
}
</style>
