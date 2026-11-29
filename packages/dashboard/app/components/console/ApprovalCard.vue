<script setup lang="ts">
import { computed } from 'vue';
import type { ApprovalRequest } from '@chq/shared/browser';
import StatusWord from './StatusWord.vue';
import type { StatusTone } from './StatusWord.vue';

interface Props {
  approval: ApprovalRequest;
  busy?: boolean;
}

const props = withDefaults(defineProps<Props>(), { busy: false });

const emit = defineEmits<{
  approve: [];
  deny: [];
  open: [];
}>();

const MAX_RAW = 400;

const riskTone = computed<StatusTone>(() => {
  switch (props.approval.risk_level) {
    case 'low':
      return 'mid';
    case 'medium':
      return 'amber';
    default:
      return 'fault';
  }
});

const toolName = computed<string>(() => props.approval.tool_name || props.approval.request_type);

/** Questions, plans and MCP requests need more than approve/deny. */
const needsAnswer = computed<boolean>(() => props.approval.request_type !== 'permission');

const detail = computed<string>(() => {
  const raw = props.approval.tool_input ?? props.approval.prompt_text ?? '';
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      const input = parsed as Record<string, unknown>;
      for (const key of ['command', 'file_path', 'path']) {
        const value = input[key];
        if (typeof value === 'string' && value) return value.slice(0, MAX_RAW);
      }
    }
  } catch {
    // not JSON: fall through to the raw string
  }
  return raw.slice(0, MAX_RAW);
});

const age = computed<string>(() => {
  const seconds = Math.max(0, Math.floor(Date.now() / 1000) - props.approval.created_at);
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
});
</script>

<template>
  <article class="acard" :aria-label="`Approval: ${toolName}`">
    <button type="button" class="acard__body" @click="emit('open')">
      <span class="acard__head">
        <StatusWord :label="`${approval.risk_level} risk`" :tone="riskTone" />
        <span class="acard__tool">{{ toolName }}</span>
        <span class="acard__age">{{ age }}</span>
      </span>
      <span v-if="detail" class="acard__detail">{{ detail }}</span>
      <span class="acard__meta">
        {{ approval.session_id.slice(0, 8) }} on {{ approval.machine_id }}
      </span>
      <span v-if="approval.held_reason" class="acard__held">
        Held because {{ approval.held_reason }}
      </span>
    </button>
    <div class="acard__actions">
      <button
        v-if="needsAnswer"
        type="button"
        class="acard__btn acard__btn--primary"
        :disabled="busy"
        @click="emit('open')"
      >
        Answer
      </button>
      <template v-else>
        <button type="button" class="acard__btn" :disabled="busy" @click="emit('deny')">
          Deny
        </button>
        <button
          type="button"
          class="acard__btn acard__btn--primary"
          :disabled="busy"
          @click="emit('approve')"
        >
          Approve
        </button>
      </template>
    </div>
  </article>
</template>

<style scoped>
.acard {
  border-bottom: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.acard__body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
  min-height: 44px;
  padding: 12px 16px 8px;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.acard__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 16px;
}
.acard__tool {
  font-size: 16px;
}
.acard__age {
  margin-left: auto;
  font-size: 14px;
  opacity: 0.7;
}
.acard__detail {
  padding: 8px 12px;
  border: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-background));
  font-size: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.acard__meta {
  font-size: 14px;
  opacity: 0.7;
}
.acard__held {
  font-size: 14px;
  color: rgb(var(--v-theme-warning));
}
.acard__actions {
  display: flex;
  gap: 8px;
  padding: 0 16px 12px;
}
.acard__btn {
  flex: 1;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  font-size: 16px;
  cursor: pointer;
}
.acard__btn--primary {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.acard__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.acard__body:focus-visible,
.acard__btn:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
</style>
