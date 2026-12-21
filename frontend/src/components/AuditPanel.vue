<script setup lang="ts">
import { ref } from "vue";
import { useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import type { AuditEntry } from "../types";
import AsyncState from "./AsyncState.vue";
import StatusBadge from "./StatusBadge.vue";

const api = useApi();
const onlyProblems = ref(false);

const audit = usePolling(async () => (await api.get<{ entries: AuditEntry[] }>("/audit")).body.entries);

const rowClass = (o: string) =>
  o === "SUCCESS" ? "" : o === "FAILED" || o === "REJECTED" ? "bg-red-50" : "bg-amber-50";

const summary = (e: AuditEntry) => {
  const d = e.details ?? {};
  const parts: string[] = [];
  for (const k of ["reason", "planId", "reasons", "fromVersion", "toVersion", "status", "incidentId"]) {
    if (d[k] !== undefined && d[k] !== null) parts.push(`${k}=${Array.isArray(d[k]) ? (d[k] as unknown[]).join(",") : String(d[k])}`);
  }
  return parts.join(" · ");
};
</script>

<template>
  <section aria-labelledby="audit-title" class="card space-y-3">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h2 id="audit-title" class="card-title">Audit log <span class="text-xs font-normal text-slate-500">(latest 200)</span></h2>
      <label class="flex items-center gap-2 text-sm text-slate-700">
        <input v-model="onlyProblems" type="checkbox" class="h-4 w-4 rounded border-slate-300 focus-visible:ring-2 focus-visible:ring-sky-500" />
        Only failed / conflicting
      </label>
    </div>

    <AsyncState
      :loading="audit.loading.value"
      :error="audit.error.value"
      :has-data="audit.data.value !== null"
      :empty="(audit.data.value ?? []).filter((e) => !onlyProblems || e.outcome !== 'SUCCESS').length === 0"
      empty-text="No audit rows."
    >
      <div class="overflow-x-auto">
        <table class="min-w-full divide-y divide-slate-200">
          <thead class="hidden sm:table-header-group">
            <tr>
              <th scope="col" class="th">#</th>
              <th scope="col" class="th">Time</th>
              <th scope="col" class="th">Actor</th>
              <th scope="col" class="th">Action</th>
              <th scope="col" class="th">Outcome</th>
              <th scope="col" class="th">Entity / details</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr
              v-for="e in (audit.data.value ?? []).filter((x) => !onlyProblems || x.outcome !== 'SUCCESS')"
              :key="e.id"
              class="block py-2 sm:table-row sm:py-0"
              :class="rowClass(e.outcome)"
            >
              <td class="td block py-0.5 font-mono text-xs text-slate-500 sm:table-cell sm:py-2">{{ e.id }}</td>
              <td class="td block py-0.5 text-xs whitespace-nowrap text-slate-500 sm:table-cell sm:py-2">
                {{ new Date(e.occurredAt).toLocaleTimeString() }}
              </td>
              <td class="td block py-0.5 font-mono text-xs sm:table-cell sm:py-2">{{ e.operator }}</td>
              <td class="td block py-0.5 sm:table-cell sm:py-2">{{ e.action }}</td>
              <td class="td block py-0.5 sm:table-cell sm:py-2"><StatusBadge :status="e.outcome" /></td>
              <td class="td block py-0.5 text-xs text-slate-600 sm:table-cell sm:py-2">
                <span class="font-mono">{{ e.entityType }}{{ e.entityId ? `#${e.entityId}` : "" }}</span>
                <span v-if="summary(e)" class="block break-all">{{ summary(e) }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </AsyncState>
  </section>
</template>
