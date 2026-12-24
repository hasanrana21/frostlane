<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import { ACTION_WORDS, ALERT_WORDS, ERROR_WORDS, REASON_WORDS, actorWords, plural } from "../utils/words";
import type { AuditEntry, Incident } from "../types";
import AsyncState from "./AsyncState.vue";
import StatusBadge from "./StatusBadge.vue";
import TechDetails from "./TechDetails.vue";

const api = useApi();
const onlyProblems = ref(false);
const group = ref<"" | "rescues" | "bookings" | "alerts">("");
const incidentId = ref<number | "">("");

const incidents = usePolling(async () => (await api.get<{ incidents: Incident[] }>("/incidents")).body.incidents, 10_000);

// Filtered on the server: only the newest 200 rows are returned, and a burst of bookings
// would otherwise push the rescue decisions out.
const audit = usePolling(async () => {
  const q = new URLSearchParams();
  if (group.value) q.set("group", group.value);
  if (incidentId.value) q.set("incidentId", String(incidentId.value));
  return (await api.get<{ entries: AuditEntry[] }>(`/audit?${q}`)).body.entries;
});
watch([group, incidentId], () => void audit.refresh());

const rows = computed(() => (audit.data.value ?? []).filter((e) => !onlyProblems.value || e.outcome !== "SUCCESS"));

const rowClass = (o: string) =>
  o === "SUCCESS" ? "" : o === "FAILED" || o === "REJECTED" ? "bg-red-50" : "bg-amber-50";

/** One or two plain sentences: what the row was about and, if refused, why. */
function about(e: AuditEntry): string[] {
  const d = e.details ?? {};
  const req = (d.request ?? {}) as Record<string, unknown>;
  const out: string[] = [];
  if (e.action === "booking.create" && req.shipmentRef) {
    out.push(`Order ${String(req.shipmentRef)}, ${plural(Number(req.pallets), "pallet")}.`);
  } else if (e.action === "alert.ingest" && req.type) {
    const opened = Array.isArray(d.createdIncidentIds) ? d.createdIncidentIds.length : 0;
    out.push(`${ALERT_WORDS[String(req.type)] ?? String(req.type)}. ${opened ? `${plural(opened, "new emergency", "new emergencies")}.` : "No new emergency."}`);
  } else {
    const id = d.incidentId ?? (e.entityType === "incident" ? e.entityId : null);
    if (id) out.push(`Emergency ${String(id)}.`);
  }
  if (Array.isArray(d.reasons)) out.push(...(d.reasons as string[]).map((r) => REASON_WORDS[r] ?? r));
  else if (typeof d.reason === "string" && ERROR_WORDS[d.reason]) out.push(ERROR_WORDS[d.reason]!);
  return out;
}
</script>

<template>
  <section aria-labelledby="audit-title" class="card space-y-3">
    <h2 id="audit-title" class="card-title">History</h2>
    <p class="text-sm text-slate-600">
      Everything that was done or refused, newest first (up to 200 lines). Nobody can change or delete these lines.
    </p>
    <div class="flex flex-wrap items-end gap-3">
      <div class="w-full sm:w-52">
        <label for="h-group" class="label">Show</label>
        <select id="h-group" v-model="group" class="input">
          <option value="">Everything</option>
          <option value="rescues">Rescue decisions</option>
          <option value="bookings">Bookings</option>
          <option value="alerts">Truck alerts</option>
        </select>
      </div>
      <div class="w-full sm:w-64">
        <label for="h-incident" class="label">Emergency</label>
        <select id="h-incident" v-model="incidentId" class="input">
          <option value="">All</option>
          <option v-for="i in incidents.data.value ?? []" :key="i.id" :value="i.id">{{ i.id }}: truck {{ i.truckCode }}, order {{ i.shipmentRef }}</option>
        </select>
      </div>
      <label class="flex items-center gap-2 pb-1.5 text-sm text-slate-700">
        <input v-model="onlyProblems" type="checkbox" class="h-4 w-4 rounded border-slate-300 focus-visible:ring-2 focus-visible:ring-sky-500" />
        Only what was refused
      </label>
    </div>

    <AsyncState
      :loading="audit.loading.value"
      :error="audit.error.value"
      :has-data="audit.data.value !== null"
      :empty="rows.length === 0"
      empty-text="Nothing to show for this choice."
    >
      <table class="block min-w-full divide-y divide-slate-200 sm:table">
        <thead class="hidden sm:table-header-group">
          <tr>
            <th scope="col" class="th">Time</th>
            <th scope="col" class="th">Who</th>
            <th scope="col" class="th">What</th>
            <th scope="col" class="th">Result</th>
            <th scope="col" class="th">About</th>
          </tr>
        </thead>
        <tbody class="block divide-y divide-slate-100 sm:table-row-group">
          <tr v-for="e in rows" :key="e.id" class="block py-2 sm:table-row sm:py-0" :class="rowClass(e.outcome)">
            <td class="td block py-0.5 whitespace-nowrap text-slate-600 sm:table-cell sm:py-2">
              {{ new Date(e.occurredAt).toLocaleTimeString() }}
            </td>
            <td class="td block py-0.5 break-words sm:table-cell sm:py-2">{{ actorWords(e.operator) }}</td>
            <td class="td block py-0.5 sm:table-cell sm:py-2">{{ ACTION_WORDS[e.action] ?? e.action }}</td>
            <td class="td block py-0.5 sm:table-cell sm:py-2"><StatusBadge :status="e.outcome" /></td>
            <td class="td block py-0.5 text-slate-600 [overflow-wrap:anywhere] sm:table-cell sm:py-2">
              <p v-for="(l, i) in about(e)" :key="i">{{ l }}</p>
              <TechDetails :items="{ id: e.id, action: e.action, outcome: e.outcome, entity: `${e.entityType} ${e.entityId ?? ''}`, ...e.details }" />
            </td>
          </tr>
        </tbody>
      </table>
    </AsyncState>
  </section>
</template>
