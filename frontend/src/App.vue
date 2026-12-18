<script setup lang="ts">
import { onMounted, ref } from "vue";

const backend = ref<"checking" | "ok" | "down">("checking");

onMounted(async () => {
  try {
    const res = await fetch("/api/health");
    const body = await res.json();
    backend.value = body.status === "ok" ? "ok" : "down";
  } catch {
    backend.value = "down";
  }
});
</script>

<template>
  <main class="min-h-screen flex items-center justify-center bg-slate-100">
    <div class="rounded-xl bg-white p-8 shadow text-center space-y-3">
      <h1 class="text-3xl font-bold text-sky-700">Hello from Frostlane</h1>
      <p class="text-slate-600">Cold-chain pallet booking console</p>
      <p class="text-sm">
        backend:
        <span
          :class="{
            'text-emerald-600': backend === 'ok',
            'text-red-600': backend === 'down',
            'text-slate-400': backend === 'checking',
          }"
          class="font-semibold"
          >{{ backend }}</span
        >
      </p>
    </div>
  </main>
</template>
