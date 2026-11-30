<script setup lang="ts">
import { computed } from 'vue';
import StatusWord from './StatusWord.vue';
import type { StatusTone } from './StatusWord.vue';

export type StripConnection = 'connected' | 'reconnecting' | 'disconnected';

interface Props {
  waiting: number;
  running: number;
  machinesOnline: number;
  machinesTotal: number;
  connection: StripConnection;
}

const props = defineProps<Props>();

const connectionTone = computed<StatusTone>(() => {
  switch (props.connection) {
    case 'connected':
      return 'accent';
    case 'reconnecting':
      return 'amber';
    default:
      return 'fault';
  }
});
</script>

<template>
  <div class="status-strip" role="status" aria-label="Status">
    <NuxtLink
      to="/inbox"
      class="status-strip__item"
      data-item="waiting"
      :data-tone="waiting > 0 ? 'amber' : 'mid'"
    >
      Waiting <span class="status-strip__num">{{ waiting }}</span>
    </NuxtLink>
    <NuxtLink to="/sessions" class="status-strip__item" data-item="running">
      Running <span class="status-strip__num">{{ running }}</span>
    </NuxtLink>
    <NuxtLink to="/machines" class="status-strip__item" data-item="machines">
      Machines <span class="status-strip__num">{{ machinesOnline }}/{{ machinesTotal }}</span>
    </NuxtLink>
    <span class="status-strip__item status-strip__item--static" data-item="connection">
      <StatusWord :label="connection" :tone="connectionTone" />
    </span>
    <span class="status-strip__end"><slot /></span>
  </div>
</template>

<style scoped>
.status-strip {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  column-gap: 8px;
  min-height: 44px;
  padding: 0 16px;
  font-size: 13px;
  background: rgb(var(--v-theme-surface));
  border-bottom: 1px solid rgb(var(--v-border-color));
}
.status-strip__item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-height: 44px;
  padding: 0 8px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
}
.status-strip__item--static {
  padding: 0 8px;
}
.status-strip__item[data-tone='amber'] {
  color: rgb(var(--v-theme-warning));
}
.status-strip__num {
  font-weight: 700;
}
.status-strip__end {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
}
</style>
