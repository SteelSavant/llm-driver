<script setup lang="ts">
interface KeyDef {
  label: string;
  aria: string;
  seq: string;
}

const emit = defineEmits<{ (e: 'key', sequence: string): void }>();

const keys: KeyDef[] = [
  { label: 'Esc', aria: 'Escape', seq: '\x1b' },
  { label: 'Tab', aria: 'Tab', seq: '\t' },
  { label: '⇧Tab', aria: 'Shift Tab', seq: '\x1b[Z' },
  { label: '↑', aria: 'Arrow up', seq: '\x1b[A' },
  { label: '↓', aria: 'Arrow down', seq: '\x1b[B' },
  { label: '←', aria: 'Arrow left', seq: '\x1b[D' },
  { label: '→', aria: 'Arrow right', seq: '\x1b[C' },
  { label: '^C', aria: 'Control C', seq: '\x03' },
  { label: 'Enter', aria: 'Enter', seq: '\r' },
];

// preventDefault on pointerdown keeps focus in the terminal so the soft keyboard stays open.
function onPointerDown(e: PointerEvent): void {
  e.preventDefault();
}
</script>

<template>
  <div
    class="terminal-keybar d-flex d-md-none ga-1 pa-1 overflow-x-auto"
    role="toolbar"
    aria-label="Terminal keys"
  >
    <v-btn
      v-for="k in keys"
      :key="k.aria"
      :aria-label="k.aria"
      variant="tonal"
      size="small"
      class="terminal-key"
      @pointerdown="onPointerDown"
      @click="emit('key', k.seq)"
    >
      {{ k.label }}
    </v-btn>
  </div>
</template>

<style scoped>
.terminal-key {
  min-width: 44px;
  min-height: 44px;
  flex: 1 0 auto;
}
</style>
