<script setup lang="ts">
import { computed, ref } from 'vue';
import type { ApprovalRequest } from '@chq/shared/browser';
import type { StatusTone } from '../console/StatusWord.vue';
import StatusWord from '../console/StatusWord.vue';

interface Props {
  approval: ApprovalRequest;
  busy?: boolean;
  error?: string | null;
}

const props = withDefaults(defineProps<Props>(), { busy: false, error: null });

const emit = defineEmits<{
  approve: [remember: boolean];
  deny: [];
}>();

const remember = ref(false);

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

const riskLabel = computed<string>(() => `${props.approval.risk_level} risk`);

const toolName = computed<string>(() => props.approval.tool_name || props.approval.request_type);

/** The command or file path from tool_input JSON; the raw string, truncated, when it is not that. */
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
</script>

<template>
  <section class="approval" aria-label="Approval needed">
    <div class="approval__head">
      <StatusWord :label="riskLabel" :tone="riskTone" />
      <span class="approval__tool">{{ toolName }}</span>
    </div>
    <pre v-if="detail" class="approval__detail">{{ detail }}</pre>
    <p v-if="approval.held_reason" class="approval__held">
      Held because {{ approval.held_reason }}
    </p>
    <label class="approval__remember">
      <input v-model="remember" type="checkbox" :disabled="busy" />
      <span>Remember for similar requests</span>
    </label>
    <p v-if="error" class="approval__error" role="alert">{{ error }}</p>
    <div class="approval__actions">
      <button type="button" class="approval__btn" :disabled="busy" @click="emit('deny')">
        Deny
      </button>
      <button
        type="button"
        class="approval__btn approval__btn--primary"
        :disabled="busy"
        @click="emit('approve', remember)"
      >
        Approve
      </button>
    </div>
  </section>
</template>

<style scoped>
.approval {
  padding: 12px 16px;
  border: 1px solid rgb(var(--v-theme-warning));
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.approval__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 16px;
}
.approval__tool {
  font-size: 16px;
}
.approval__detail {
  margin: 8px 0;
  padding: 8px 12px;
  border: 1px solid var(--v-border-color, currentColor);
  background: rgb(var(--v-theme-background));
  font: inherit;
  font-size: 14px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.approval__held {
  margin: 0 0 8px;
  font-size: 14px;
  color: rgb(var(--v-theme-warning));
}
.approval__remember {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  font-size: 16px;
}
.approval__remember input {
  width: 20px;
  height: 20px;
}
.approval__error {
  margin: 0 0 8px;
  font-size: 14px;
  color: rgb(var(--v-theme-error));
}
.approval__actions {
  display: flex;
  gap: 8px;
}
.approval__btn {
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
.approval__btn--primary {
  border-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.approval__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
