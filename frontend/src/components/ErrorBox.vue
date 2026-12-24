<script setup lang="ts">
import { tr } from "../composables/useLang";
import { computed } from "vue";
import type { ApiError } from "../composables/useApi";
import { errorWords, fieldWords } from "../utils/words";
import TechDetails from "./TechDetails.vue";

const props = defineProps<{ error: ApiError; title?: string }>();

type Issue = { path: string; message: string };
const issues = computed<Issue[]>(() => {
  const i = props.error.details?.issues;
  return Array.isArray(i) ? (i as Issue[]) : [];
});

const tech = computed(() => {
  const { issues: _shownAbove, ...rest } = props.error.details ?? {};
  return { status: props.error.status || "no response", code: props.error.code, message: props.error.message, ...rest };
});
</script>

<template>
  <div role="alert" class="space-y-1 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
    <p class="font-semibold">{{ title ?? tr("This did not work", "কাজটি হয়নি") }}</p>
    <p>{{ errorWords(error.code, error.message) }}</p>
    <ul v-if="issues.length" class="list-disc pl-5">
      <li v-for="(i, idx) in issues" :key="idx">{{ fieldWords(i.path) }}: {{ tr(i.message, "ঠিক নেই, আবার দেখুন") }}</li>
    </ul>
    <TechDetails :items="tech" />
  </div>
</template>
