import { ref, type Ref } from 'vue';
import {
  hubToDashboardSchema,
  type HubToDashboardMessage,
  type DashboardToHubMessage,
} from '@chq/shared/browser';

export type WsState = 'connecting' | 'connected' | 'disconnected' | 'error' | 'unauthorized';

type MessageHandler = (msg: HubToDashboardMessage) => void;

// Singleton state shared across all composable consumers
// Use a global holder to survive Vite HMR module re-evaluation
const _global = globalThis as unknown as {
  __chq_ws_state?: Ref<WsState>;
  __chq_ws?: WebSocket | null;
  __chq_ws_attempts?: number;
  __chq_ws_timer?: ReturnType<typeof setTimeout> | null;
  __chq_ws_init?: boolean;
  __chq_ws_handlers?: Map<string, Set<MessageHandler>>;
  __chq_ws_global_handlers?: Set<MessageHandler>;
  __chq_ws_subscriptions?: Map<string, DashboardToHubMessage>;
  __chq_ws_vis?: boolean;
};

const state = (_global.__chq_ws_state ??= ref<WsState>('disconnected') as Ref<WsState>);
let ws: WebSocket | null = (_global.__chq_ws ?? null);
let reconnectAttempts = (_global.__chq_ws_attempts ?? 0);
let reconnectTimer: ReturnType<typeof setTimeout> | null = (_global.__chq_ws_timer ?? null);
let initialized = (_global.__chq_ws_init ?? false);
const handlers = (_global.__chq_ws_handlers ??= new Map<string, Set<MessageHandler>>());
const globalHandlers = (_global.__chq_ws_global_handlers ??= new Set<MessageHandler>());
// Active subscriptions, keyed by resource:id. Replayed on every (re)open;
// subscribes issued before the socket is open are queued here too.
const subscriptions = (_global.__chq_ws_subscriptions ??= new Map<string, DashboardToHubMessage>());

function subKey(resource: string, id?: string): string {
  return `${resource}:${id ?? ''}`;
}

// Clean up stale connection on HMR
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.close();
    }
    if (reconnectTimer) clearTimeout(reconnectTimer);
    initialized = false;
    _global.__chq_ws_init = false;
  });
}

function getWsUrl(): string {
  // In production (Hub serves dashboard), use same origin
  // In dev, use runtimeConfig or fall back to Hub default port
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';

  if (!import.meta.dev) {
    // Production: dashboard served same-origin (Hub, Tailscale serve, reverse proxy)
    return `${protocol}//${window.location.host}/ws/dashboard`;
  }

  // Dev mode: connect directly to Hub
  // Try runtimeConfig, fall back to localhost:7700
  try {
    const config = useRuntimeConfig();
    const hubWsUrl = config.public.hubWsUrl as string;
    if (hubWsUrl) return `${hubWsUrl}/ws/dashboard`;
  } catch {
    // useRuntimeConfig not available outside Nuxt context
  }

  return `ws://localhost:7700/ws/dashboard`;
}

function doConnect(): void {
  if (typeof window === 'undefined') return; // SSR guard
  if (ws && (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN)) return;

  const url = getWsUrl();

  state.value = 'connecting';

  try {
    ws = new WebSocket(url);
    _global.__chq_ws = ws;
  } catch {
    state.value = 'error';
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    state.value = 'connected';
    reconnectAttempts = 0;
    for (const sub of subscriptions.values()) {
      ws?.send(JSON.stringify(sub));
    }
    if (import.meta.dev) {
      console.log('[WS] Connected to Hub');
    }
  };

  ws.onmessage = (event) => {
    try {
      const data = JSON.parse(event.data as string) as unknown;
      const msg = hubToDashboardSchema.parse(data);

      for (const handler of globalHandlers) {
        handler(msg);
      }

      const typeHandlers = handlers.get(msg.type);
      if (typeHandlers) {
        for (const handler of typeHandlers) {
          handler(msg);
        }
      }
    } catch {
      // Invalid message — ignore
    }
  };

  ws.onclose = (event) => {
    ws = null;
    _global.__chq_ws = null;
    if (event.code === 4401) {
      state.value = 'unauthorized';
      try {
        void navigateTo('/login');
      } catch {
        // navigateTo not available outside Nuxt context
      }
      return;
    }
    state.value = 'disconnected';
    scheduleReconnect();
  };

  ws.onerror = () => {
    // onclose will fire after onerror, which handles reconnect
  };
}

function scheduleReconnect(): void {
  if (reconnectAttempts >= 50) return; // Stop after 50 attempts

  const baseDelay = 1000;
  const maxDelay = 30000;
  const delay = Math.min(baseDelay * Math.pow(2, reconnectAttempts), maxDelay);
  reconnectAttempts++;

  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    doConnect();
  }, delay);
}

// Reconnect immediately when the tab wakes (mobile sleep) and the socket is dead.
if (typeof document !== 'undefined' && !_global.__chq_ws_vis) {
  _global.__chq_ws_vis = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !initialized) return;
    if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempts = 0;
    doConnect();
  });
}

export function useWebSocket() {
  // Initialize once on first use
  if (!initialized && typeof window !== 'undefined') {
    initialized = true;
    doConnect();
  }

  function send(msg: DashboardToHubMessage): void {
    if (state.value !== 'connected' || !ws) return;
    ws.send(JSON.stringify(msg));
  }

  function subscribe(resource: 'session' | 'machine' | 'queue', id?: string): void {
    const msg: DashboardToHubMessage = { type: 'subscribe', resource, id };
    subscriptions.set(subKey(resource, id), msg);
    send(msg);
  }

  function unsubscribe(resource: 'session' | 'machine' | 'queue', id?: string): void {
    subscriptions.delete(subKey(resource, id));
    send({ type: 'unsubscribe', resource, id });
  }

  // ME-22: generic overload so callers receive the narrowed message type
  // automatically without manual type guards.
  function onMessage<T extends HubToDashboardMessage['type']>(
    type: T,
    handler: (msg: Extract<HubToDashboardMessage, { type: T }>) => void,
  ): () => void {
    if (!handlers.has(type)) handlers.set(type, new Set());
    handlers.get(type)!.add(handler as MessageHandler);
    return () => handlers.get(type)?.delete(handler as MessageHandler);
  }

  function onAnyMessage(handler: MessageHandler): () => void {
    globalHandlers.add(handler);
    return () => globalHandlers.delete(handler);
  }

  function disconnect(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempts = 50; // Prevent further reconnects
    ws?.close();
    ws = null;
    _global.__chq_ws = null;
    state.value = 'disconnected';
    initialized = false;
    _global.__chq_ws_init = false;
  }

  function reconnect(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectAttempts = 0;
    initialized = true;
    _global.__chq_ws_init = true;
    doConnect();
  }

  return {
    state,
    reconnect,
    send,
    subscribe,
    unsubscribe,
    onMessage,
    onAnyMessage,
    disconnect,
  };
}
