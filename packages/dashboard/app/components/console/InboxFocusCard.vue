<script setup lang="ts">
import { computed } from 'vue';
import StatusWord, { type StatusTone } from './StatusWord.vue';
import type { AttentionEntry } from '../../stores/attention';

interface Props {
  item: AttentionEntry;
  /** Current time in epoch seconds, used for the age label. */
  now: number;
  rememberAsRule?: boolean;
  draft?: string;
  /** Reply sent, waiting for the agent to confirm. */
  pendingReply?: boolean;
  actionError?: string | null;
}

const props = withDefaults(defineProps<Props>(), {
  rememberAsRule: false,
  draft: '',
  pendingReply: false,
  actionError: null,
});

const emit = defineEmits<{
  'update:rememberAsRule': [value: boolean];
  'update:draft': [value: string];
  'open-session': [];
  resolve: [];
}>();

const kind = computed<{ label: string; tone: StatusTone }>(() => {
  switch (props.item.state) {
    case 'awaiting_approval':
      return { label: 'Approval', tone: 'amber' };
    case 'awaiting_reply':
      return { label: 'Question', tone: 'ice' };
    case 'stalled':
      return { label: 'Stalled', tone: 'fault' };
    case 'errored':
      return { label: 'Errored', tone: 'fault' };
    default:
      return { label: 'Finished', tone: 'mid' };
  }
});

const isApproval = computed(() => props.item.state === 'awaiting_approval');
const isQuestion = computed(() => props.item.state === 'awaiting_reply');

const risk = computed<string | null>(() => {
  const level = props.item.approval?.riskLevel;
  return level ? `${level.charAt(0).toUpperCase()}${level.slice(1)} risk` : null;
});

const riskTone = computed<string>(() => {
  const level = props.item.approval?.riskLevel;
  return level === 'high' ? 'fault' : level === 'medium' ? 'amber' : 'mid';
});

const age = computed<string>(() => {
  const s = Math.max(0, props.now - props.item.createdAt);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
});

const title = computed<string>(
  () => props.item.session.name ?? props.item.session.prompt?.slice(0, 80) ?? props.item.sessionId,
);

const meta = computed<string>(
  () => `${props.item.machineId} / ${props.item.session.cwd ?? 'unknown directory'}`,
);

const payload = computed<string>(() => {
  const { approval, lastAssistantMessage, error, summary } = props.item;
  if (isApproval.value && approval) {
    const tool = approval.toolName ?? 'Tool';
    return approval.toolInput ? `${tool}: ${approval.toolInput}` : tool;
  }
  if (isQuestion.value) return lastAssistantMessage ?? summary;
  return error ?? lastAssistantMessage ?? summary;
});

const heldReason = computed<string | null>(() => props.item.approval?.heldReason ?? null);

function onDraft(event: Event): void {
  emit('update:draft', (event.target as HTMLInputElement).value);
}

function onRemember(event: Event): void {
  emit('update:rememberAsRule', (event.target as HTMLInputElement).checked);
}
</script>

<template>
  <article class="focus-card">
    <div class="focus-card__head">
      <StatusWord :label="kind.label" :tone="kind.tone" />
      <span v-if="risk" class="focus-card__risk" :data-tone="riskTone">{{ risk }}</span>
      <span class="focus-card__age">{{ age }} ago</span>
    </div>

    <div class="focus-card__titles">
      <h2 class="focus-card__title">{{ title }}</h2>
      <div class="focus-card__meta">{{ meta }}</div>
    </div>

    <div class="focus-card__body">
      <div class="focus-card__payload">{{ payload }}</div>
      <div v-if="heldReason" class="focus-card__why">Held because {{ heldReason }}</div>
    </div>

    <p v-if="item.error && isQuestion" class="focus-card__error" role="alert">{{ item.error }}</p>
    <p v-if="actionError" class="focus-card__error" role="alert">{{ actionError }}</p>

    <label v-if="isApproval && item.approval" class="focus-card__remember">
      <input type="checkbox" :checked="rememberAsRule" @change="onRemember" />
      Remember for similar requests
    </label>
    <p v-else-if="isApproval" class="focus-card__note">
      No approval is pending for this session.
      <a :href="`/sessions/${item.sessionId}`" @click.prevent="emit('open-session')"
        >Open session</a
      >
    </p>

    <template v-if="isQuestion">
      <p v-if="pendingReply" class="focus-card__note" role="status">
        Reply sent, waiting for the agent to confirm...
      </p>
      <input
        v-else-if="item.session.isBackground"
        type="text"
        class="focus-card__input"
        aria-label="Reply to this session"
        placeholder="Type a reply"
        :value="draft"
        @input="onDraft"
      />
      <p v-else class="focus-card__note">Started in a terminal: reply there.</p>
    </template>

    <div class="focus-card__links">
      <a :href="`/sessions/${item.sessionId}`" @click.prevent="emit('open-session')"
        >Open session</a
      >
      <button type="button" class="focus-card__link-btn" @click="emit('resolve')">Resolve</button>
    </div>
  </article>
</template>

<style scoped>
.focus-card {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.focus-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
}
.focus-card__risk[data-tone='fault'] {
  color: rgb(var(--v-theme-error));
}
.focus-card__risk[data-tone='amber'] {
  color: rgb(var(--v-theme-warning));
}
.focus-card__age {
  margin-left: auto;
  opacity: 0.7;
}
.focus-card__titles {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.focus-card__title {
  margin: 0;
  font-size: 18px;
  font-weight: 500;
  line-height: 1.35;
  overflow-wrap: anywhere;
}
.focus-card__meta,
.focus-card__why {
  font-size: 13px;
  opacity: 0.7;
  overflow-wrap: anywhere;
}
.focus-card__body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.focus-card__payload {
  padding: 12px;
  background: rgb(var(--v-theme-background));
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 14rem;
  overflow-y: auto;
}
.focus-card__error {
  margin: 0;
  color: rgb(var(--v-theme-error));
  overflow-wrap: anywhere;
}
.focus-card__note {
  margin: 0;
  font-size: 13px;
  opacity: 0.85;
}
.focus-card__remember {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  cursor: pointer;
}
.focus-card__remember input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: rgb(var(--v-theme-primary));
}
.focus-card__input {
  width: 100%;
  height: 44px;
  padding: 0 12px;
  border: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-background));
  color: inherit;
  font-family: inherit;
  font-size: 16px;
}
.focus-card__links {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.focus-card__links a,
.focus-card__link-btn {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: inherit;
  font-family: inherit;
  font-size: 13px;
}
.focus-card__link-btn {
  padding: 0;
  border: 0;
  background: transparent;
  text-decoration: underline;
  cursor: pointer;
}
</style>
