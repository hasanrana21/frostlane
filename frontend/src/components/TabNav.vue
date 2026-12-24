<script setup lang="ts">
import { tr } from "../composables/useLang";
export type TabId = "scenarios" | "capacity" | "booking" | "simulators" | "incidents" | "audit";

defineProps<{ tabs: Array<{ id: TabId; label: string }> }>();
const current = defineModel<TabId>({ required: true });

function onKey(e: KeyboardEvent, tabs: Array<{ id: TabId }>) {
  if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
  const i = tabs.findIndex((t) => t.id === current.value);
  const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length]!;
  current.value = next.id;
  document.getElementById(`tab-${next.id}`)?.focus();
}
</script>

<template>
  <nav class="border-b border-slate-200 bg-white">
    <div role="tablist" :aria-label="tr('Pages', 'পেজসমূহ')" class="mx-auto flex max-w-6xl flex-wrap gap-x-1 px-4">
      <button
        v-for="t in tabs"
        :id="`tab-${t.id}`"
        :key="t.id"
        type="button"
        role="tab"
        :aria-selected="current === t.id"
        :aria-controls="`panel-${t.id}`"
        :tabindex="current === t.id ? 0 : -1"
        class="whitespace-nowrap border-b-2 px-3 py-2.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
        :class="current === t.id ? 'border-sky-700 text-sky-800' : 'border-transparent text-slate-500 hover:text-slate-800'"
        @click="current = t.id"
        @keydown="onKey($event, tabs)"
      >
        {{ t.label }}
      </button>
    </div>
  </nav>
</template>
