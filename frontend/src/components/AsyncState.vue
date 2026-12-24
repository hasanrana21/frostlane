<script setup lang="ts">
import { tr } from "../composables/useLang";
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
    <p v-if="loading && !hasData" class="py-6 text-center text-sm text-slate-500">{{ tr("Loading…", "লোড হচ্ছে…") }}</p>
    <ErrorBox v-else-if="error && !hasData" :error="error" :title="tr('Could not load this page', 'পেজটি লোড করা যায়নি')" />
    <template v-else>
      <ErrorBox v-if="error" :error="error" :title="tr('Could not update. This is the last known information.', 'নতুন তথ্য আনা যায়নি। এটি সর্বশেষ জানা তথ্য।')" class="mb-3" />
      <p v-if="empty" class="py-6 text-center text-sm text-slate-500">{{ emptyText ?? tr("Nothing here yet.", "এখানে এখনো কিছু নেই।") }}</p>
      <slot v-else />
    </template>
  </div>
</template>
