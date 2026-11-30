<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch } from 'vue';
import { useRoute } from 'vue-router';
import { useDisplay } from 'vuetify';
import NotificationFeed from '../components/notifications/NotificationFeed.vue';
import { useWebSocket } from '../composables/useWebSocket';
import { useBrowserNotifications } from '../composables/useBrowserNotifications';
import { useFeaturesStore, requiredFeatureFor } from '../stores/features';
import { useAttentionStore } from '../stores/attention';
import { useSessionsStore } from '../stores/sessions';
import { useMachinesStore } from '../stores/machines';
import { useApprovalsStore } from '../stores/approvals';
import { useActivityStore } from '../stores/activity';

const { mdAndUp } = useDisplay();
const drawer = ref(mdAndUp.value);
watch(mdAndUp, (wide) => {
  drawer.value = wide;
});

// HI-05: bind the sidebar connection chip to the real WS state.
const ws = useWebSocket();
// CAP-032: subscribe to browser notifications for incoming approvals.
const browserNotifications = useBrowserNotifications();
const chipColor = computed(() => {
  switch (ws.state.value) {
    case 'connected':
      return 'success';
    case 'connecting':
      return 'warning';
    case 'disconnected':
    case 'error':
    default:
      return 'error';
  }
});
const chipLabel = computed(() => {
  switch (ws.state.value) {
    case 'connected':
      return 'Connected';
    case 'connecting':
      return 'Connecting…';
    case 'error':
      return 'Error';
    case 'disconnected':
    default:
      return 'Disconnected';
  }
});

const allNavItems = [
  { title: 'Inbox', icon: 'mdi-inbox', to: '/inbox' },
  { title: 'Review', icon: 'mdi-history', to: '/review' },
  { title: 'Overview', icon: 'mdi-view-dashboard', to: '/' },
  { title: 'Jobs', icon: 'mdi-briefcase-outline', to: '/jobs' },
  { title: 'Repos', icon: 'mdi-source-repository', to: '/repos' },
  { title: 'Pull Requests', icon: 'mdi-source-pull', to: '/prs' },
  { title: 'Sessions', icon: 'mdi-console', to: '/sessions' },
  { title: 'Machines', icon: 'mdi-server', to: '/machines' },
  { title: 'Agents', icon: 'mdi-robot', to: '/agents' },
  { title: 'Queue', icon: 'mdi-playlist-play', to: '/queues' },
  { title: 'Scheduled', icon: 'mdi-clock-outline', to: '/scheduled-tasks' },
  { title: 'Approvals', icon: 'mdi-shield-check', to: '/approvals' },
  { title: 'Costs', icon: 'mdi-currency-usd', to: '/costs' },
  { title: 'Settings', icon: 'mdi-cog', to: '/settings/approval-policies' },
  { title: 'Help', icon: 'mdi-help-circle-outline', to: '/help' },
];

const bottomNavPaths = ['/inbox', '/review', '/sessions', '/approvals', '/machines'];
const bottomNavItems = [
  { title: 'Inbox', icon: 'mdi-inbox', to: '/inbox' },
  { title: 'Review', icon: 'mdi-history', to: '/review' },
  { title: 'Sessions', icon: 'mdi-console', to: '/sessions' },
  { title: 'Approvals', icon: 'mdi-shield-check', to: '/approvals' },
  { title: 'Machines', icon: 'mdi-server', to: '/machines' },
];

const features = useFeaturesStore();
const route = useRoute();

const attention = useAttentionStore();
// WS wiring lives here, not in the store.
const activity = useActivityStore();
const offUpserted = ws.onMessage('attention:upserted', () => {
  attention.handleUpserted();
  activity.refresh();
});
const offResolved = ws.onMessage('attention:resolved', (msg) => attention.handleResolved(msg.id));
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

const visibleBottomNav = computed(() =>
  bottomNavItems.filter((item) => {
    const key = requiredFeatureFor(item.to);
    return bottomNavPaths.includes(item.to) && (key === null || features.isEnabled(key));
  }),
);

const routeDisabled = computed(() => {
  const key = requiredFeatureFor(route.path);
  return key !== null && !features.isEnabled(key);
});
</script>

<template>
  <v-app>
    <v-app-bar elevation="1" density="comfortable">
      <v-app-bar-nav-icon @click="drawer = !drawer" />
      <v-app-bar-title>
        <span class="font-weight-bold">Claude</span>
        <span class="font-weight-light ml-1">HQ</span>
      </v-app-bar-title>
      <v-spacer />
      <!-- CAP-032: enable browser notifications for approvals -->
      <v-btn
        v-if="browserNotifications.supported.value && browserNotifications.permission.value === 'default'"
        icon="mdi-bell-ring-outline"
        variant="text"
        title="Enable browser notifications for approvals"
        @click="browserNotifications.requestPermission()"
      />
      <v-icon
        v-else-if="browserNotifications.permission.value === 'granted'"
        class="mr-2"
        color="success"
        title="Browser notifications enabled"
        size="small"
      >
        mdi-bell
      </v-icon>
      <NotificationFeed />
    </v-app-bar>

    <v-navigation-drawer v-model="drawer" :rail="false" :temporary="!mdAndUp">
      <v-list nav density="comfortable">
        <v-list-item
          v-for="item in navItems"
          :key="item.to"
          :prepend-icon="item.icon"
          :title="item.title"
          :to="item.to"
          rounded="lg"
        >
          <template v-if="item.to === '/inbox' && attention.counts.all > 0" #append>
            <v-badge inline color="error" :content="attention.counts.all" aria-label="Open inbox items" />
          </template>
        </v-list-item>
      </v-list>

      <template #append>
        <v-list-item class="pa-2">
          <v-chip :color="chipColor" size="small" prepend-icon="mdi-circle-small">
            {{ chipLabel }}
          </v-chip>
        </v-list-item>
      </template>
    </v-navigation-drawer>

    <v-main>
      <v-container fluid :class="mdAndUp ? 'pa-6' : 'pa-3 content-clear-of-nav'">
        <v-alert v-if="routeDisabled" type="info" variant="tonal">
          This feature is disabled on this hub
        </v-alert>
        <slot v-else />
      </v-container>
    </v-main>

    <nav v-if="!mdAndUp" class="bottom-nav" aria-label="Primary">
      <NuxtLink v-for="item in visibleBottomNav" :key="item.to" :to="item.to" class="bottom-nav__item">
        {{ item.title }}
        <span v-if="item.to === '/inbox' && attention.counts.all > 0" class="bottom-nav__count">
          {{ attention.counts.all }}
        </span>
      </NuxtLink>
    </nav>
  </v-app>
</template>

<style scoped>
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
