import { ref } from 'vue';
import { defineStore } from 'pinia';

export type FeatureKey = 'containers' | 'github' | 'jobs' | 'scheduler';
export type FeatureFlags = Record<FeatureKey, boolean>;

const ROUTE_FEATURES: ReadonlyArray<readonly [string, FeatureKey]> = [
  ['/agents', 'containers'],
  ['/repos', 'github'],
  ['/prs', 'github'],
  ['/settings/github', 'github'],
  ['/workspaces', 'github'],
  ['/jobs', 'jobs'],
  ['/scheduled-tasks', 'scheduler'],
];

/** Returns the feature a route path depends on, or null when ungated. */
export function requiredFeatureFor(path: string): FeatureKey | null {
  for (const [prefix, key] of ROUTE_FEATURES) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return key;
  }
  return null;
}

export const useFeaturesStore = defineStore('features', () => {
  // Default all enabled so nothing disappears if the call fails.
  const features = ref<FeatureFlags>({
    containers: true,
    github: true,
    jobs: true,
    scheduler: true,
  });
  const loaded = ref(false);
  const loading = ref(false);
  const error = ref<string | null>(null);

  function isEnabled(key: FeatureKey): boolean {
    return features.value[key];
  }

  async function fetchFeatures(): Promise<void> {
    loading.value = true;
    error.value = null;
    try {
      const res = await fetch('/api/features');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      features.value = { ...features.value, ...((await res.json()) as Partial<FeatureFlags>) };
      loaded.value = true;
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Failed to fetch features';
    } finally {
      loading.value = false;
    }
  }

  return { features, loaded, loading, error, isEnabled, fetchFeatures };
});
