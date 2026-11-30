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

const MAX_INPUT_CHARS = 65536;
const NOTICE_MS = 3000;
const notice = ref<string | null>(null);
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function showNotice(text: string): void {
  notice.value = text;
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => {
    notice.value = null;
    noticeTimer = null;
  }, NOTICE_MS);
}

function flushInput(): void {
  inputTimer = null;
  const text = inputBuffer;
  inputBuffer = '';
  if (!text) return;
  if (ws.state.value !== 'connected') {
    showNotice('Not connected — input not sent');
    return;
  }
  for (let i = 0; i < text.length; i += MAX_INPUT_CHARS) {
    ws.send({
      type: 'session:input',
      sessionId: props.sessionId,
      input: text.slice(i, i + MAX_INPUT_CHARS),
    });
  }
}

function onData(data: string): void {
  if (props.readonly) return;
  inputBuffer += data;
  if (!inputTimer) inputTimer = setTimeout(flushInput, INPUT_BATCH_MS);
}

function sendResize(cols: number, rows: number): void {
  emit('fit', { cols, rows });
  // Read-only views must never drive the PTY size.
  if (props.readonly) return;
  ws.send({ type: 'session:resize', sessionId: props.sessionId, cols, rows });
}

const { write, clear, currentSize } = useTerminal(containerRef, { onData, onResize: sendResize });

function claimSize(): void {
  if (props.readonly) return;
  const size = currentSize();
  if (size) {
    ws.send({
      type: 'session:resize',
      sessionId: props.sessionId,
      cols: size.cols,
      rows: size.rows,
      claim: true,
    });
  }
}

defineExpose({ sendInput: onData, claimSize });

// Flow control: ACK bytes (string length) only once xterm has written them.
const ACK_BYTES = 64 * 1024;
const ACK_IDLE_MS = 250;
let ackPending = 0;
let ackTimer: ReturnType<typeof setTimeout> | null = null;

function flushAck(): void {
  if (ackTimer) clearTimeout(ackTimer);
  ackTimer = null;
  if (ackPending <= 0) return;
  const bytes = ackPending;
  ackPending = 0;
  ws.send({ type: 'session:ack', sessionId: props.sessionId, bytes });
}

function onWritten(length: number): void {
  ackPending += length;
  if (ackPending >= ACK_BYTES) {
    flushAck();
    return;
  }
  if (ackTimer) clearTimeout(ackTimer);
  ackTimer = setTimeout(flushAck, ACK_IDLE_MS);
}

// Tell the hub whether this view is read-only so it drops input/resize from us.
function sendViewerMode(): void {
  ws.send({
    type: 'session:viewer-mode',
    sessionId: props.sessionId,
    readonly: props.readonly === true,
  });
}

watch(() => props.readonly, sendViewerMode);

// Re-send viewer mode and size once the socket (re)connects and re-subscribes.
watch(
  () => ws.state.value,
  (s) => {
    if (s !== 'connected') return;
    const size = currentSize();
    setTimeout(() => {
      sendViewerMode();
      if (size) sendResize(size.cols, size.rows);
    }, 0);
  },
);

let unsubscribeOutput: (() => void) | null = null;

onMounted(() => {
  // Subscribe to session output
  ws.subscribe('session', props.sessionId);
  sendViewerMode();
  const size = currentSize();
  if (size) sendResize(size.cols, size.rows);

  unsubscribeOutput = ws.onMessage('session:output', (msg: HubToDashboardMessage) => {
    if (msg.type === 'session:output' && msg.sessionId === props.sessionId) {
      for (const chunk of msg.chunks) {
        const length = chunk.data.length;
        write(chunk.data, () => onWritten(length));
      }
    }
  });
});

onUnmounted(() => {
  if (inputTimer) clearTimeout(inputTimer);
  flushInput();
  if (ackTimer) clearTimeout(ackTimer);
  ackTimer = null;
  ackPending = 0;
  if (noticeTimer) clearTimeout(noticeTimer);
  ws.unsubscribe('session', props.sessionId);
  unsubscribeOutput?.();
});

watch(
  () => props.sessionId,
  (newId, oldId) => {
    if (oldId) ws.unsubscribe('session', oldId);
    clear();
    ackPending = 0;
    ws.subscribe('session', newId);
    sendViewerMode();
    const size = currentSize();
    if (size)
      ws.send({ type: 'session:resize', sessionId: newId, cols: size.cols, rows: size.rows });
  },
);
</script>

<template>
  <div class="terminal-wrap">
    <div ref="containerRef" class="terminal-container" />
    <div v-if="notice" class="terminal-notice" role="status">{{ notice }}</div>
  </div>
</template>

<style scoped>
.terminal-wrap {
  position: relative;
  width: 100%;
  height: 100%;
}
.terminal-notice {
  position: absolute;
  right: 8px;
  bottom: 8px;
  padding: 8px 12px;
  font-size: 16px;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border: 1px solid rgb(var(--v-border-color));
}
.terminal-container {
  width: 100%;
  height: 100%;
  min-height: 400px;
  overflow: hidden;
}
</style>
