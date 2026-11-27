<script setup lang="ts">
import { ref } from 'vue';

definePageMeta({ layout: false });

const route = useRoute();
const { reconnect } = useWebSocket();

const token = ref('');
const loading = ref(false);
const error = ref<string | null>(null);

function redirectTarget(): string {
  const r = route.query.redirect;
  if (typeof r === 'string' && r.startsWith('/') && !r.startsWith('//') && !r.startsWith('/\\')) {
    return r;
  }
  return '/';
}

async function submit(): Promise<void> {
  if (!token.value || loading.value) return;
  loading.value = true;
  error.value = null;
  try {
    const res = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ token: token.value }),
    });
    if (res.status === 401) {
      error.value = 'Invalid token';
      return;
    }
    if (!res.ok) {
      error.value = `Login failed (${res.status})`;
      return;
    }
    token.value = '';
    reconnect();
    await navigateTo(redirectTarget());
  } catch {
    error.value = 'Network error: could not reach the hub';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <v-app>
    <v-main>
      <v-container class="fill-height d-flex align-center justify-center">
        <v-card width="400" max-width="100%" class="pa-4">
          <v-card-title>Sign in</v-card-title>
          <v-card-text>
            <v-form @submit.prevent="submit">
              <v-alert v-if="error" type="error" variant="tonal" class="mb-4">{{ error }}</v-alert>
              <v-text-field
                v-model="token"
                type="password"
                label="Access token"
                autocomplete="current-password"
                autofocus
                :disabled="loading"
              />
              <v-btn type="submit" color="primary" block :loading="loading" :disabled="!token">
                Sign in
              </v-btn>
            </v-form>
          </v-card-text>
        </v-card>
      </v-container>
    </v-main>
  </v-app>
</template>
