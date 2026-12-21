<script setup lang="ts">
import { computed } from "vue";
import type { ApiError } from "../composables/useApi";

const props = defineProps<{ error: ApiError; title?: string }>();

type Issue = { path: string; message: string };

const issues = computed<Issue[]>(() => {
  const i = props.error.details?.issues;
  return Array.isArray(i) ? (i as Issue[]) : [];
});

// Everything in details except the issue list, shown as key: value.
const extra = computed(() =>
  Object.entries(props.error.details ?? {}).filter(([k]) => k !== "issues"),
);

const show = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
</script>

<template>
  <div role="alert" class="rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-800">
    <p class="font-semibold">
      {{ title ?? "Request failed" }}
      <span class="font-mono text-xs">
        ({{ error.status === 0 ? "no response" : `HTTP ${error.status}` }} · {{ error.code }})
      </span>
    </p>
    <p class="mt-1">{{ error.message }}</p>
    <ul v-if="issues.length" class="mt-1 list-disc pl-5">
      <li v-for="(i, idx) in issues" :key="idx">
        <span class="font-mono">{{ i.path || "(body)" }}</span>: {{ i.message }}
      </li>
    </ul>
    <dl v-if="extra.length" class="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
      <template v-for="[k, v] in extra" :key="k">
        <dt class="font-mono">{{ k }}</dt>
        <dd class="break-all font-mono">{{ show(v) }}</dd>
      </template>
    </dl>
  </div>
</template>
