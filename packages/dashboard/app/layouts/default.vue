<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useDisplay } from 'vuetify';
import ConsoleCommandBar from '../components/console/CommandBar.vue';
import ConsoleStatusStrip from '../components/console/StatusStrip.vue';
import type { StripConnection } from '../components/console/StatusStrip.vue';
import NotificationFeed from '../components/notifications/NotificationFeed.vue';
import { useShortcuts } from '../composables/useShortcuts';
import { useWebSocket } from '../composables/useWebSocket';
import { useBrowserNotifications } from '../composables/useBrowserNotifications';
import { useFeaturesStore, requiredFeatureFor } from '../stores/features';
import { useAttentionStore } from '../stores/attention';
import { useSessionsStore } from '../stores/sessions';
import { useMachinesStore } from '../stores/machines';
import { useApprovalsStore } from '../stores/approvals';
import { useActivityStore } from '../stores/activity';

const { mdAndUp } = useDisplay();
// HI-05: bind the sidebar connection chip to the real WS state.
const ws = useWebSocket();
// CAP-032: subscribe to browser notifications for incoming approvals.
const browserNotifications = useBrowserNotifications();
const connection = computed<StripConnection>(() => {
  switch (ws.state.value) {
    case 'connected':
      return 'connected';
    case 'connecting':
      return 'reconnecting';
    default:
      return 'disconnected';
  }
});

const allNavItems = [
  { title: 'Inbox', to: '/inbox' },
  { title: 'Review', to: '/review' },
  { title: 'Overview', to: '/' },
  { title: 'Jobs', to: '/jobs' },
  { title: 'Repos', to: '/repos' },
  { title: 'Pull Requests', to: '/prs' },
  { title: 'Sessions', to: '/sessions' },
  { title: 'Machines', to: '/machines' },
  { title: 'Agents', to: '/agents' },
  { title: 'Queue', to: '/queues' },
  { title: 'Scheduled', to: '/scheduled-tasks' },
  { title: 'Approvals', to: '/approvals' },
  { title: 'Costs', to: '/costs' },
  { title: 'Settings', to: '/settings/approval-policies' },
  { title: 'Help', to: '/help' },
];

const bottomNavPaths = ['/inbox', '/review', '/sessions', '/approvals', '/machines'];

const features = useFeaturesStore();
const route = useRoute();
const router = useRouter();

const commandOpen = ref(false);
const { enabled: keysEnabled, setEnabled: setKeysEnabled } = useShortcuts(
  { 'mod+k': () => (commandOpen.value = true) },
  { allowWhenDisabled: ['mod+k'] },
);
const modKeyLabel = ref('Ctrl K');
onMounted(() => {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  if (/mac|iphone|ipad|ipod/i.test(nav.userAgentData?.platform ?? nav.platform ?? '')) modKeyLabel.value = '⌘K';
});

const attention = useAttentionStore();
// WS wiring lives here, not in the store.
const activity = useActivityStore();
const offUpserted = ws.onMessage('attention:upserted', () => {
  attention.handleUpserted();
  activity.refresh();
});
const offResolved = ws.onMessage('attention:resolved', (msg) => {
  attention.handleResolved(msg.id);
  activity.refresh();
});
const sessionsStore = useSessionsStore();
const machinesStore = useMachinesStore();
const approvalsStore = useApprovalsStore();
const offSession = ws.onMessage('session:updated', (msg) => {
  sessionsStore.handleWsMessage(msg);
  activity.refresh();
});
const offMachine = ws.onMessage('machine:updated', (msg) => machinesStore.handleWsMessage(msg));
const offApprovalRequested = ws.onMessage('approval:requested', (msg) =>
  approvalsStore.handleRequested(msg.approval),
);
const offApprovalResolved = ws.onMessage('approval:resolved', (msg) =>
  approvalsStore.handleResolved(msg.approvalId, msg.status, msg.resolvedBy),
);
// Refetch on every (re)connect so missed events are recovered.
watch(
  () => ws.state.value,
  (s) => {
    if (s === 'connected') void attention.fetchItems();
  },
);

onMounted(() => {
  if (!features.loaded && !features.loading) void features.fetchFeatures();
  void attention.fetchItems();
  void sessionsStore.fetchSessions();
  void machinesStore.fetchMachines();
});

onUnmounted(() => {
  offUpserted();
  offResolved();
  offSession();
  offMachine();
  offApprovalRequested();
  offApprovalResolved();
});

const navItems = computed(() =>
  allNavItems.filter((item) => {
    const key = requiredFeatureFor(item.to);
    return key === null || features.isEnabled(key);
  }),
);

const commandItems = computed(() => [
  ...navItems.value.map((i) => ({ id: `nav-${i.to}`, label: i.title, hint: i.to, to: i.to })),
  ...sessionsStore.sessions.map((s) => ({
    id: `session-${s.id}`,
    label: s.display_name ?? s.prompt.slice(0, 80),
    hint: [s.machine_id, s.branch].filter(Boolean).join(' / '),
    to: `/sessions/${s.id}`,
  })),
]);

function onCommandNavigate(to: string): void {
  void router.push(to);
}

const visibleBottomNav = computed(() => navItems.value.filter((item) => bottomNavPaths.includes(item.to)));

const moreItems = computed(() => navItems.value.filter((item) => !bottomNavPaths.includes(item.to)));

const moreOpen = ref(false);
const moreTrigger = ref<HTMLButtonElement | null>(null);
const moreSheet = ref<HTMLElement | null>(null);

async function openMore(): Promise<void> {
  moreOpen.value = true;
  await nextTick();
  moreSheet.value?.focus();
}

function closeMore(): void {
  if (!moreOpen.value) return;
  moreOpen.value = false;
  void nextTick(() => moreTrigger.value?.focus());
}

watch(
  () => route.path,
  () => {
    moreOpen.value = false;
  },
);
watch(mdAndUp, (wide) => {
  if (wide) moreOpen.value = false;
});

const routeDisabled = computed(() => {
  const key = requiredFeatureFor(route.path);
  return key !== null && !features.isEnabled(key);
});
</script>

<template>
  <v-app>
    <aside v-if="mdAndUp" class="rail" aria-label="Primary">
      <div class="rail__title"><strong>Claude</strong> HQ</div>
      <nav class="rail__nav">
        <NuxtLink v-for="item in navItems" :key="item.to" :to="item.to" class="rail__item">
          {{ item.title }}
          <span v-if="item.to === '/inbox' && attention.counts.all > 0" class="rail__count" aria-label="Open inbox items">
            {{ attention.counts.all }}
          </span>
        </NuxtLink>
      </nav>
    </aside>

    <v-main>
      <div :class="mdAndUp ? 'column column--wide' : 'column'">
        <header v-if="!mdAndUp" class="topbar">
          <span class="topbar__title"><strong>Claude</strong> HQ</span>
          <button
            ref="moreTrigger"
            type="button"
            class="topbar__more"
            aria-haspopup="dialog"
            :aria-expanded="moreOpen"
            @click="openMore"
          >
            More
          </button>
        </header>

        <ConsoleStatusStrip
          :waiting="attention.counts.all"
          :running="sessionsStore.groupCounts.running"
          :machines-online="machinesStore.onlineMachines.length"
          :machines-total="machinesStore.machines.length"
          :connection="connection"
        >
          <!-- CAP-032: enable browser notifications for approvals -->
          <button
            v-if="browserNotifications.supported.value && browserNotifications.permission.value === 'default'"
            type="button"
            class="strip-btn"
            title="Enable browser notifications for approvals"
            @click="browserNotifications.requestPermission()"
          >
            Enable alerts
          </button>
          <button
            type="button"
            class="strip-btn"
            data-test="keys-toggle"
            :aria-pressed="keysEnabled"
            title="Single-key shortcuts: A approve, D deny, J next, K previous"
            @click="setKeysEnabled(!keysEnabled)"
          >
            Keys: {{ keysEnabled ? 'on' : 'off' }}
          </button>
          <button type="button" class="strip-btn" data-test="command-open" @click="commandOpen = true">
            {{ modKeyLabel }}
          </button>
          <NotificationFeed />
        </ConsoleStatusStrip>

        <div :class="mdAndUp ? 'content content--wide' : 'content content--narrow content-clear-of-nav'">
          <p v-if="routeDisabled" class="notice" role="status">This feature is disabled on this hub</p>
          <slot v-else />
        </div>
      </div>
    </v-main>

    <nav v-if="!mdAndUp" class="bottom-nav" aria-label="Primary">
      <NuxtLink v-for="item in visibleBottomNav" :key="item.to" :to="item.to" class="bottom-nav__item">
        {{ item.title }}
        <span v-if="item.to === '/inbox' && attention.counts.all > 0" class="bottom-nav__count">
          {{ attention.counts.all }}
        </span>
      </NuxtLink>
    </nav>

    <template v-if="!mdAndUp && moreOpen">
      <div class="scrim" data-test="more-scrim" @click="closeMore" />
      <div
        ref="moreSheet"
        class="sheet"
        role="dialog"
        aria-modal="true"
        aria-label="More navigation"
        tabindex="-1"
        @keydown.esc="closeMore"
      >
        <NuxtLink v-for="item in moreItems" :key="item.to" :to="item.to" class="sheet__item">
          {{ item.title }}
        </NuxtLink>
        <button type="button" class="sheet__item sheet__close" @click="closeMore">Close</button>
      </div>
    </template>

    <ConsoleCommandBar v-model:open="commandOpen" :items="commandItems" @navigate="onCommandNavigate" />
  </v-app>
</template>

<style scoped>
.rail {
  position: fixed;
  top: 0;
  bottom: 0;
  left: 0;
  width: 200px;
  z-index: 1004;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
  border-right: 1px solid rgb(var(--v-border-color));
}
.rail__title {
  padding: 14px 16px;
  font-size: 15px;
}
.rail__nav {
  display: flex;
  flex-direction: column;
}
.rail__item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 44px;
  padding: 0 16px 0 14px;
  font-size: 14px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
  border-left: 2px solid transparent;
}
.rail__item[aria-current='page'] {
  border-left-color: rgb(var(--v-theme-primary));
  font-weight: 700;
}
.rail__count {
  color: rgb(var(--v-theme-error));
  font-weight: 700;
}
.column--wide {
  margin-left: 200px;
}
.topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  min-height: 44px;
  padding: 0 8px 0 12px;
  background: rgb(var(--v-theme-surface));
  border-bottom: 1px solid rgb(var(--v-border-color));
}
.topbar__more,
.strip-btn {
  min-height: 44px;
  min-width: 44px;
  padding: 0 12px;
  font: inherit;
  font-size: 13px;
  color: rgb(var(--v-theme-on-surface));
  background: transparent;
  border: 0;
  cursor: pointer;
}
.content--wide {
  padding: 24px;
}
.content--narrow {
  padding: 12px;
}
.notice {
  margin: 0;
  padding: 12px;
  border: 1px solid rgb(var(--v-border-color));
  border-left: 2px solid rgb(var(--v-theme-info));
}
.scrim {
  position: fixed;
  inset: 0;
  z-index: 1005;
  background: rgba(0, 0, 0, 0.6);
}
.sheet {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1006;
  max-height: 80vh;
  overflow-y: auto;
  padding-bottom: env(safe-area-inset-bottom);
  background: rgb(var(--v-theme-surface));
  border-top: 1px solid rgb(var(--v-border-color));
  outline: none;
}
.sheet__item {
  display: flex;
  align-items: center;
  width: 100%;
  min-height: 44px;
  padding: 0 16px;
  font: inherit;
  font-size: 14px;
  text-align: left;
  color: rgb(var(--v-theme-on-surface));
  background: transparent;
  border: 0;
  border-bottom: 1px solid rgb(var(--v-border-color));
  text-decoration: none;
  cursor: pointer;
}
.sheet__item[aria-current='page'] {
  border-left: 2px solid rgb(var(--v-theme-primary));
  font-weight: 700;
}
.bottom-nav {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  z-index: 1004;
  display: flex;
  background: rgb(var(--v-theme-surface));
  border-top: 1px solid rgb(var(--v-border-color));
  padding-bottom: env(safe-area-inset-bottom);
}
.bottom-nav__item {
  flex: 1 1 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  min-width: 0;
  padding: 0 2px;
  font-size: 13px;
  min-height: 56px;
  color: rgb(var(--v-theme-on-surface));
  text-decoration: none;
  border-top: 2px solid transparent;
}
.bottom-nav__item[aria-current='page'] {
  border-top-color: rgb(var(--v-theme-primary));
  color: rgb(var(--v-theme-primary));
}
.bottom-nav__count {
  color: rgb(var(--v-theme-error));
}
.content-clear-of-nav {
  padding-bottom: calc(56px + env(safe-area-inset-bottom) + 16px) !important;
}
</style>
