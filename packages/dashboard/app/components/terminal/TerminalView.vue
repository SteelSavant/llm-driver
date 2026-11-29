<script setup lang="ts">
import { ref, watch, onMounted, onUnmounted } from 'vue';
import { useTerminal } from '../../composables/useTerminal';
import { useWebSocket } from '../../composables/useWebSocket';
import type { HubToDashboardMessage } from '@chq/shared/browser';

const props = defineProps<{
  sessionId: string;
  readonly?: boolean;
}>();

const emit = defineEmits<{ (e: 'fit', size: { cols: number; rows: number }): void }>();

const containerRef = ref<HTMLElement | null>(null);
const ws = useWebSocket();

const INPUT_BATCH_MS = 20;
let inputBuffer = '';
let inputTimer: ReturnType<typeof setTimeout> | null = null;

function flushInput(): void {
  inputTimer = null;
  const text = inputBuffer;
  inputBuffer = '';
  if (!text) return;
  // Same API as TerminalInput.vue
  fetch(`/api/sessions/${props.sessionId}/input`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ input: text }),
  }).catch(() => undefined);
}

function onData(data: string): void {
  if (props.readonly) return;
  inputBuffer += data;
  if (!inputTimer) inputTimer = setTimeout(flushInput, INPUT_BATCH_MS);
}

defineExpose({ sendInput: onData });

function sendResize(cols: number, rows: number): void {
  emit('fit', { cols, rows });
  // Read-only views must never drive the PTY size.
  if (props.readonly) return;
  ws.send({ type: 'session:resize', sessionId: props.sessionId, cols, rows });
}

const { write, clear, currentSize } = useTerminal(containerRef, { onData, onResize: sendResize });

// Re-send the size once the socket (re)connects and re-subscribes.
watch(
  () => ws.state.value,
  (s) => {
    if (s !== 'connected') return;
    const size = currentSize();
    if (size) setTimeout(() => sendResize(size.cols, size.rows), 0);
  },
);

let unsubscribeOutput: (() => void) | null = null;

onMounted(() => {
  // Subscribe to session output
  ws.subscribe('session', props.sessionId);
  const size = currentSize();
  if (size) sendResize(size.cols, size.rows);

  unsubscribeOutput = ws.onMessage('session:output', (msg: HubToDashboardMessage) => {
    if (msg.type === 'session:output' && msg.sessionId === props.sessionId) {
      for (const chunk of msg.chunks) {
        write(chunk.data);
      }
    }
  });
});

onUnmounted(() => {
  if (inputTimer) clearTimeout(inputTimer);
  flushInput();
  ws.unsubscribe('session', props.sessionId);
  unsubscribeOutput?.();
});

watch(
  () => props.sessionId,
  (newId, oldId) => {
    if (oldId) ws.unsubscribe('session', oldId);
    clear();
    ws.subscribe('session', newId);
    const size = currentSize();
    if (size)
      ws.send({ type: 'session:resize', sessionId: newId, cols: size.cols, rows: size.rows });
  },
);
</script>

<template>
  <div ref="containerRef" class="terminal-container" />
</template>

<style scoped>
.terminal-container {
  width: 100%;
  height: 100%;
  min-height: 400px;
  overflow: hidden;
}
</style>
