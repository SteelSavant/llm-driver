<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import type { TranscriptMessage } from '@chq/shared/browser';
import ConsoleConversation from '../console/Conversation.vue';
import { useSessionsStore } from '../../stores/sessions';

const props = withDefaults(defineProps<{ sessionId: string; active?: boolean }>(), {
  active: true,
});

const sessionsStore = useSessionsStore();
const messages = ref<TranscriptMessage[]>([]);
const truncated = ref(false);
const loading = ref(false);
const error = ref<string | null>(null);
const scrollRef = ref<HTMLElement | null>(null);
let timer: ReturnType<typeof setInterval> | null = null;

async function load(): Promise<void> {
  loading.value = true;
  const el = scrollRef.value;
  const wasAtBottom = !el || el.scrollHeight - el.scrollTop - el.clientHeight < 24;
  try {
    const res = await sessionsStore.fetchTranscript(props.sessionId);
    messages.value = res.messages;
    truncated.value = res.truncated;
    error.value = null;
    if (wasAtBottom) {
      await nextTick();
      const box = scrollRef.value;
      if (box) box.scrollTop = box.scrollHeight;
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Failed to load the conversation';
  } finally {
    loading.value = false;
  }
}

function stopPolling(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

function startPolling(): void {
  if (timer) return;
  timer = setInterval(() => {
    const s = sessionsStore.sessionById.get(props.sessionId);
    const finished =
      s?.status === 'completed' || s?.status === 'failed' || s?.status === 'cancelled';
    if (document.visibilityState === 'visible' && !finished) void load();
  }, 10_000);
}

watch(
  () => props.active,
  (on) => {
    if (on) {
      void load();
      startPolling();
    } else {
      stopPolling();
    }
  },
  { immediate: true },
);

onBeforeUnmount(stopPolling);

defineExpose({ refresh: load });
</script>

<template>
  <section class="conversation-panel" aria-label="Conversation">
    <div class="conversation-panel__head">
      <h2 class="conversation-panel__title">Conversation</h2>
      <button
        type="button"
        class="conversation-panel__btn"
        :disabled="loading"
        aria-label="Refresh conversation"
        @click="load"
      >
        Refresh
      </button>
    </div>
    <div ref="scrollRef" class="conversation-panel__scroll">
      <ConsoleConversation
        :messages="messages"
        :loading="loading"
        :error="error"
        :truncated="truncated"
        @retry="load"
      />
    </div>
    <slot />
  </section>
</template>

<style scoped>
.conversation-panel {
  min-width: 0;
  padding: 12px 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: rgb(var(--v-theme-surface));
}
.conversation-panel__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.conversation-panel__title {
  margin: 0;
  font-size: 16px;
  font-weight: 500;
}
.conversation-panel__btn {
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid rgb(var(--v-border-color));
  background: transparent;
  color: inherit;
  font-family: inherit;
  font-size: 16px;
  cursor: pointer;
}
.conversation-panel__btn:disabled {
  opacity: 0.5;
  cursor: default;
}
.conversation-panel__scroll {
  max-height: 60vh;
  margin: 12px 0;
  overflow-y: auto;
  overflow-x: hidden;
}
</style>
