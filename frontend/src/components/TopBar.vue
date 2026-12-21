<script setup lang="ts">
import { computed, ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { usePolling } from "../composables/usePolling";
import type { Invariants } from "../types";

const api = useApi();
const { operator } = useOperator();

const inv = usePolling(async () => (await api.get<Invariants>("/admin/invariants")).body);
const failing = computed(() => inv.data.value?.checks.filter((c) => !c.ok) ?? []);

const resetting = ref(false);
const resetMsg = ref<{ ok: boolean; text: string } | null>(null);

async function demoReset() {
  if (!window.confirm("Reset all demo data? Bookings, incidents and plans are deleted (the audit log is kept).")) return;
  resetting.value = true;
  resetMsg.value = null;
  try {
    await api.post("/demo/reset");
    resetMsg.value = { ok: true, text: "Demo data reset." };
    void inv.refresh();
  } catch (err) {
    const e: ApiError = toApiError(err);
    resetMsg.value = {
      ok: false,
      text: e.status === 404 ? "Reset is not available (DEMO_MODE is off)." : `Reset failed: ${e.code} – ${e.message}`,
    };
  } finally {
    resetting.value = false;
  }
}
</script>

<template>
  <header class="border-b border-slate-200 bg-white">
    <div class="mx-auto flex max-w-6xl flex-wrap items-end gap-3 px-4 py-3">
      <div class="mr-auto">
        <h1 class="text-lg font-bold text-sky-800">Frostlane</h1>
        <p class="text-xs text-slate-500">Cold-chain operations console</p>
      </div>

      <div class="w-full sm:w-48">
        <label for="operator" class="label">Operator name</label>
        <input id="operator" v-model.trim="operator" class="input" placeholder="e.g. ops-rana" maxlength="100" autocomplete="off" />
      </div>

      <div class="flex items-center gap-2">
        <details class="relative">
          <summary
            class="btn cursor-pointer list-none border"
            :class="
              inv.error.value
                ? 'border-slate-300 bg-slate-100 text-slate-600'
                : inv.data.value?.ok === false
                  ? 'border-red-300 bg-red-50 text-red-700'
                  : inv.data.value
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                    : 'border-slate-300 bg-white text-slate-500'
            "
            :aria-label="'Invariants status'"
          >
            <span v-if="inv.error.value">Invariants: unavailable</span>
            <span v-else-if="!inv.data.value">Invariants: …</span>
            <span v-else-if="inv.data.value.ok">Invariants OK</span>
            <span v-else>{{ failing.length }} invariant(s) broken</span>
          </summary>
          <div class="absolute right-0 z-10 mt-1 w-72 rounded-md border border-slate-200 bg-white p-3 text-xs shadow-lg">
            <p v-if="inv.error.value" class="text-red-700">{{ inv.error.value.message }}</p>
            <ul v-else-if="inv.data.value" class="space-y-1">
              <li v-for="c in inv.data.value.checks" :key="c.name" class="flex justify-between gap-2">
                <span class="font-mono">{{ c.name }}</span>
                <span :class="c.ok ? 'text-emerald-700' : 'font-semibold text-red-700'">
                  {{ c.ok ? "ok" : `${c.violations.length} violation(s)` }}
                </span>
              </li>
            </ul>
          </div>
        </details>

        <button type="button" class="btn btn-danger" :disabled="resetting" @click="demoReset">
          {{ resetting ? "Resetting…" : "Demo reset" }}
        </button>
      </div>
    </div>
    <p
      v-if="resetMsg"
      role="status"
      class="mx-auto max-w-6xl px-4 pb-2 text-sm"
      :class="resetMsg.ok ? 'text-emerald-700' : 'text-red-700'"
    >
      {{ resetMsg.text }}
    </p>
  </header>
</template>
