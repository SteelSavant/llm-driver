<script setup lang="ts">
import type { TranscriptMessage } from '@chq/shared/browser';

interface Props {
  messages: TranscriptMessage[];
  loading?: boolean;
  error?: string | null;
  truncated?: boolean;
}

withDefaults(defineProps<Props>(), { loading: false, error: null, truncated: false });

const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <div class="conversation">
    <p v-if="truncated" class="conversation__note">
      Showing the most recent part of a long conversation
    </p>
    <p v-if="error" class="conversation__error" role="alert">
      {{ error }}
      <button type="button" class="conversation__retry" @click="emit('retry')">Retry</button>
    </p>
    <p v-else-if="loading && messages.length === 0" class="conversation__note" role="status">
      Loading conversation...
    </p>
    <p v-else-if="messages.length === 0" class="conversation__note">No messages yet</p>
    <ol v-if="messages.length > 0" class="conversation__list">
      <li v-for="(m, i) in messages" :key="i" class="conversation__item" :data-role="m.role">
        <template v-if="m.role === 'tool'">
          <span class="conversation__tool">{{ m.toolName ?? 'tool' }} {{ m.text }}</span>
        </template>
        <template v-else>
          <div class="conversation__label">{{ m.role === 'user' ? 'You' : 'Claude' }}</div>
          <div class="conversation__text">{{ m.text }}</div>
        </template>
      </li>
    </ol>
  </div>
</template>

<style scoped>
.conversation {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  max-width: 100%;
}
.conversation__list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.conversation__item {
  min-width: 0;
}
.conversation__label {
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.conversation__item[data-role='user'] .conversation__label {
  color: rgb(var(--v-theme-primary));
}
.conversation__text,
.conversation__tool {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.conversation__tool {
  display: block;
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.conversation__note {
  margin: 0;
  font-size: 13px;
  color: rgb(var(--v-theme-text-mid));
}
.conversation__error {
  margin: 0;
  color: rgb(var(--v-theme-error));
  overflow-wrap: anywhere;
}
.conversation__retry {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  padding: 0 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font-family: inherit;
  text-decoration: underline;
  cursor: pointer;
}
</style>
