<script setup lang="ts">
import { computed, ref } from 'vue';
import type { SessionRecord } from '@chq/shared/browser';

interface Props {
  session: Pick<
    SessionRecord,
    | 'branch'
    | 'head_sha'
    | 'diff_files'
    | 'diff_insertions'
    | 'diff_deletions'
    | 'outcome_summary'
    | 'pr_url'
    | 'cwd'
  >;
}

const props = defineProps<Props>();
const expanded = ref(false);

const branchText = computed<string>(() => {
  const { branch, head_sha: sha } = props.session;
  if (branch) return branch;
  if (sha) return `detached ${sha.slice(0, 7)}`;
  return '—';
});

const hasDiff = computed<boolean>(
  () =>
    props.session.diff_files !== undefined ||
    props.session.diff_insertions !== undefined ||
    props.session.diff_deletions !== undefined,
);

const prLink = computed<string | null>(() => {
  const url = props.session.pr_url;
  return url && url.startsWith('https://') ? url : null;
});
</script>

<template>
  <dl class="facts">
    <div class="facts__row">
      <dt class="facts__label">Branch</dt>
      <dd class="facts__value" data-fact="branch">{{ branchText }}</dd>
    </div>
    <div class="facts__row">
      <dt class="facts__label">Diff</dt>
      <dd class="facts__value" data-fact="diff">
        <template v-if="hasDiff">
          <span>{{ session.diff_files ?? 0 }} files</span>
          <span class="facts__add">+{{ session.diff_insertions ?? 0 }}</span>
          <span class="facts__del">−{{ session.diff_deletions ?? 0 }}</span>
        </template>
        <template v-else>—</template>
      </dd>
    </div>
    <div class="facts__row">
      <dt class="facts__label">Outcome</dt>
      <dd class="facts__value" data-fact="outcome">
        <template v-if="session.outcome_summary">
          <span class="facts__outcome" :class="{ 'facts__outcome--clamped': !expanded }">{{
            session.outcome_summary
          }}</span>
          <button
            type="button"
            class="facts__toggle"
            :aria-expanded="expanded"
            @click="expanded = !expanded"
          >
            {{ expanded ? 'Show less' : 'Show all' }}
          </button>
        </template>
        <template v-else>—</template>
      </dd>
    </div>
    <div class="facts__row">
      <dt class="facts__label">PR</dt>
      <dd class="facts__value" data-fact="pr">
        <a v-if="prLink" class="facts__link" :href="prLink" target="_blank" rel="noopener noreferrer">{{
          prLink
        }}</a>
        <template v-else>—</template>
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.facts {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin: 0;
}
.facts__row {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.facts__label {
  font-size: 12px;
  color: rgb(var(--v-theme-text-mid));
}
.facts__value {
  margin: 0;
  font-size: 14px;
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 4px 12px;
  overflow-wrap: anywhere;
}
.facts__add {
  color: rgb(var(--v-theme-diff-add));
}
.facts__del {
  color: rgb(var(--v-theme-diff-del));
}
.facts__outcome {
  white-space: pre-wrap;
}
.facts__outcome--clamped {
  display: -webkit-box;
  -webkit-line-clamp: 6;
  line-clamp: 6;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.facts__toggle {
  min-height: 44px;
  min-width: 44px;
  padding: 0 8px;
  background: none;
  border: 1px solid rgb(var(--v-border-color));
  color: rgb(var(--v-theme-primary));
  font: inherit;
  cursor: pointer;
}
.facts__link {
  display: inline-flex;
  align-items: center;
  min-height: 44px;
  color: rgb(var(--v-theme-primary));
}
</style>
