<script setup lang="ts">
import type { ApiError } from "../composables/useApi";
import ErrorBox from "./ErrorBox.vue";

// Loading / error / empty wrapper used by every list. The default slot renders the data.
defineProps<{
  loading: boolean;
  error: ApiError | null;
  empty: boolean;
  emptyText?: string;
  hasData: boolean;
}>();
</script>

<template>
  <div aria-live="polite">
    <p v-if="loading && !hasData" class="py-6 text-center text-sm text-slate-500">Loading…</p>
    <ErrorBox v-else-if="error && !hasData" :error="error" title="Could not load this page" />
    <template v-else>
      <ErrorBox v-if="error" :error="error" title="Could not update. This is the last known information." class="mb-3" />
      <p v-if="empty" class="py-6 text-center text-sm text-slate-500">{{ emptyText ?? "Nothing here yet." }}</p>
      <slot v-else />
    </template>
  </div>
</template>
