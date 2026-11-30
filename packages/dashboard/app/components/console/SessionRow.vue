<script setup lang="ts">
import { computed } from 'vue';
import type { SessionRecord } from '@chq/shared/browser';
import { formatElapsed } from '../../utils/elapsed';
import type { StatusTone } from './StatusWord.vue';
import StatusWord from './StatusWord.vue';

interface Props {
  session: SessionRecord;
  machineName?: string;
  now?: number;
}

const props = defineProps<Props>();

const emit = defineEmits<{
  open: [id: string];
  replay: [id: string];
}>();

const WAITING_LABELS: Record<string, string> = {
  awaiting_reply: 'Question',
  awaiting_approval: 'Approval',
  errored: 'Errored',
  stalled: 'Stalled',
};

const state = computed<{ label: string; tone: StatusTone }>(() => {
  const s = props.session;
  if (s.status === 'running') {
    const waiting = s.attention_state ? WAITING_LABELS[s.attention_state] : undefined;
    if (waiting) return { label: waiting, tone: 'amber' };
    return { label: 'Running', tone: 'accent' };
  }
  switch (s.status) {
    case 'completed':
      return { label: 'Done', tone: 'mid' };
    case 'failed':
      return { label: 'Failed', tone: 'fault' };
    case 'cancelled':
      return { label: 'Cancelled', tone: 'mid' };
    case 'queued':
      return { label: 'Queued', tone: 'mid' };
    default:
      return { label: 'Blocked', tone: 'mid' };
  }
});

const title = computed<string>(
  () => props.session.display_name ?? (props.session.prompt || props.session.id.slice(0, 8)),
);

const where = computed<string>(() => {
  const s = props.session;
  const place = s.branch
    ? s.branch
    : s.head_sha
      ? `detached ${s.head_sha.slice(0, 7)}`
      : s.cwd;
  return [props.machineName ?? s.machine_id, place].filter(Boolean).join(' / ');
});

const diff = computed<{ add: number; del: number } | null>(() => {
  const s = props.session;
  if (s.status === 'running' || s.status === 'queued') return null;
  if (s.diff_insertions == null || s.diff_deletions == null) return null;
  return { add: s.diff_insertions, del: s.diff_deletions };
});

const elapsed = computed<string>(() => {
  const s = props.session;
  const start = s.started_at ?? s.created_at;
  return formatElapsed(start, s.status === 'running' ? undefined : s.ended_at, props.now);
});
</script>

<template>
  <li class="session-row">
    <a
      class="session-row__main"
      :href="`/sessions/${session.id}`"
      @click.prevent="emit('open', session.id)"
    >
      <span class="session-row__title">{{ title }}</span>
      <span class="session-row__where">{{ where }}<template v-if="diff">
        <span class="session-row__diff-add"> +{{ diff.add }}</span>
        <span class="session-row__diff-del"> −{{ diff.del }}</span></template></span>
      <span class="session-row__meta">
        <StatusWord :label="state.label" :tone="state.tone" />
        <span v-if="elapsed" class="session-row__elapsed">{{ elapsed }}</span>
      </span>
    </a>
    <a
      class="session-row__replay"
      :href="`/sessions/${session.id}/replay`"
      :aria-label="`Replay ${title}`"
      @click.prevent="emit('replay', session.id)"
    >
      Replay
    </a>
  </li>
</template>

<style scoped>
.session-row {
  display: flex;
  align-items: stretch;
  min-width: 0;
}
.session-row__main {
  display: flex;
  flex: 1 1 0;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  min-height: 60px;
  padding: 10px 0;
  color: inherit;
  text-decoration: none;
}
.session-row__title,
.session-row__where {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.session-row__where {
  font-size: 12px;
  opacity: 0.7;
}
.session-row__diff-add {
  color: rgb(var(--v-theme-diff-add));
}
.session-row__diff-del {
  color: rgb(var(--v-theme-diff-del));
}
.session-row__meta {
  display: flex;
  align-items: center;
  gap: 12px;
}
.session-row__elapsed {
  font-size: 12px;
  opacity: 0.7;
}
.session-row__replay {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  min-width: 44px;
  min-height: 44px;
  align-self: center;
  padding: 0 12px;
  color: inherit;
  font-size: 13px;
  opacity: 0.8;
}
.session-row__main:focus-visible,
.session-row__replay:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: -2px;
}
</style>
