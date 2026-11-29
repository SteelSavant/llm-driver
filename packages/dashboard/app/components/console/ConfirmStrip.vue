<script setup lang="ts">
import { onMounted, ref } from 'vue';

interface Props {
  message: string;
  cancelLabel: string;
  confirmLabel: string;
  busy?: boolean;
}

withDefaults(defineProps<Props>(), { busy: false });

const emit = defineEmits<{
  cancel: [];
  confirm: [];
}>();

const cancelRef = ref<HTMLButtonElement | null>(null);

onMounted(() => {
  cancelRef.value?.focus();
});
</script>

<template>
  <div
    class="confirm-strip"
    role="alertdialog"
    aria-label="Confirm action"
    @keydown.esc.stop.prevent="emit('cancel')"
  >
    <p class="confirm-strip__message">{{ message }}</p>
    <div class="confirm-strip__actions">
      <button
        ref="cancelRef"
        type="button"
        class="confirm-strip__btn"
        :disabled="busy"
        @click="emit('cancel')"
      >
        {{ cancelLabel }}
      </button>
      <button
        type="button"
        class="confirm-strip__btn confirm-strip__btn--confirm"
        :disabled="busy"
        :aria-busy="busy"
        @click="emit('confirm')"
      >
        {{ confirmLabel }}
      </button>
    </div>
  </div>
</template>

<style scoped>
.confirm-strip {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid rgb(var(--v-theme-error));
  background: rgb(var(--v-theme-surface));
  color: rgb(var(--v-theme-on-surface));
}
.confirm-strip__message {
  margin: 0;
  font-size: 14px;
}
.confirm-strip__actions {
  display: flex;
  gap: 8px;
}
.confirm-strip__btn {
  flex: 1;
  min-height: 44px;
  padding: 0 16px;
  border: 1px solid var(--v-border-color, currentColor);
  background: transparent;
  color: rgb(var(--v-theme-on-surface));
  font: inherit;
  cursor: pointer;
}
.confirm-strip__btn--confirm {
  border-color: rgb(var(--v-theme-error));
  background: rgb(var(--v-theme-error));
  color: rgb(var(--v-theme-on-error, var(--v-theme-background)));
}
.confirm-strip__btn:focus-visible {
  outline: 2px solid rgb(var(--v-theme-primary));
  outline-offset: 2px;
}
.confirm-strip__btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
