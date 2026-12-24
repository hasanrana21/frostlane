<script setup lang="ts">
import { tr } from "../composables/useLang";
import { computed } from "vue";

// Codes, ids and versions for support staff and developers, closed by default.
const props = defineProps<{ items: Record<string, unknown> }>();

const rows = computed(() => Object.entries(props.items).filter(([, v]) => v !== undefined && v !== null && v !== ""));
const show = (v: unknown) => (typeof v === "object" && v !== null ? JSON.stringify(v) : String(v));
</script>

<template>
  <details v-if="rows.length" class="text-xs text-slate-500">
    <summary class="inline-block cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
      {{ tr("Technical details", "কারিগরি তথ্য") }}
    </summary>
    <dl class="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 font-mono">
      <template v-for="[k, v] in rows" :key="k">
        <dt>{{ k }}</dt>
        <dd class="break-all">{{ show(v) }}</dd>
      </template>
    </dl>
  </details>
</template>
