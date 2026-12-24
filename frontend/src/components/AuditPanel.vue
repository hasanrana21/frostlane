<script setup lang="ts">
import { tr } from "../composables/useLang";
import { computed, ref, watch } from "vue";
import { useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import { actionWords, actorWords, alertWords, errorWords, isKnownError, palletWords, plural, reasonWords } from "../utils/words";
import type { AuditEntry, Incident } from "../types";
import AsyncState from "./AsyncState.vue";
import StatusBadge from "./StatusBadge.vue";
import TechDetails from "./TechDetails.vue";

const api = useApi();
const onlyProblems = ref(false);
const group = ref<"" | "rescues" | "bookings" | "alerts" | "trucks">("");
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
    out.push(`${tr("Order", "অর্ডার")} ${String(req.shipmentRef)}, ${palletWords(Number(req.pallets))}${tr(".", "।")}`);
  } else if (e.action === "alert.ingest" && req.type) {
    const opened = Array.isArray(d.createdIncidentIds) ? d.createdIncidentIds.length : 0;
    out.push(
      `${alertWords(String(req.type))}${tr(".", "।")}`,
      opened
        ? tr(`${plural(opened, "new emergency", "new emergencies")}.`, `${opened}টি নতুন জরুরি সমস্যা।`)
        : tr("No new emergency.", "নতুন কোনো জরুরি সমস্যা নেই।"),
    );
  } else if (e.action === "truck.depart" && d.truckCode) {
    out.push(`${tr("Truck", "ট্রাক")} ${String(d.truckCode)}${tr(".", "।")}`);
    if (d.reason === "FULL") out.push(tr("It was full.", "ভর্তি হয়ে গিয়েছিল।"));
    if (d.reason === "RESCUE") out.push(tr("It went to rescue cargo.", "মাল উদ্ধার করতে গেছে।"));
    if (d.reason === "MANUAL") out.push(tr("It was sent by hand.", "হাতে পাঠানো হয়েছে।"));
  } else {
    const id = d.incidentId ?? (e.entityType === "incident" ? e.entityId : null);
    if (id) out.push(tr(`Emergency ${String(id)}.`, `জরুরি সমস্যা ${String(id)}।`));
  }
  if (Array.isArray(d.reasons)) out.push(...(d.reasons as string[]).map(reasonWords));
  else if (typeof d.reason === "string" && isKnownError(d.reason)) out.push(errorWords(d.reason));
  return out;
}
</script>

<template>
  <section aria-labelledby="audit-title" class="card space-y-3">
    <h2 id="audit-title" class="card-title">{{ tr("History", "ইতিহাস") }}</h2>
    <p class="text-sm text-slate-600">
      {{ tr("Everything that was done or refused, newest first (up to 200 lines). Nobody can change or delete these lines.", "যা কিছু করা হয়েছে বা নেওয়া হয়নি, নতুনগুলো আগে (সর্বোচ্চ 200টি)। এগুলো কেউ বদলাতে বা মুছতে পারে না।") }}
    </p>
    <div class="flex flex-wrap items-end gap-3">
      <div class="w-full sm:w-52">
        <label for="h-group" class="label">{{ tr("Show", "কী দেখাবে") }}</label>
        <select id="h-group" v-model="group" class="input">
          <option value="">{{ tr("Everything", "সবকিছু") }}</option>
          <option value="rescues">{{ tr("Rescue decisions", "উদ্ধারের সিদ্ধান্ত") }}</option>
          <option value="bookings">{{ tr("Bookings", "বুকিং") }}</option>
          <option value="trucks">{{ tr("Trucks leaving", "ট্রাক রওনা হওয়া") }}</option>
          <option value="alerts">{{ tr("Truck alerts", "ট্রাকের সতর্কবার্তা") }}</option>
        </select>
      </div>
      <div class="w-full sm:w-64">
        <label for="h-incident" class="label">{{ tr("Emergency", "জরুরি সমস্যা") }}</label>
        <select id="h-incident" v-model="incidentId" class="input">
          <option value="">{{ tr("All", "সব") }}</option>
          <option v-for="i in incidents.data.value ?? []" :key="i.id" :value="i.id">{{ i.id }}: {{ tr("truck", "ট্রাক") }} {{ i.truckCode }}, {{ tr("order", "অর্ডার") }} {{ i.shipmentRef }}</option>
        </select>
      </div>
      <label class="flex items-center gap-2 pb-1.5 text-sm text-slate-700">
        <input v-model="onlyProblems" type="checkbox" class="h-4 w-4 rounded border-slate-300 focus-visible:ring-2 focus-visible:ring-sky-500" />
        {{ tr("Only what was refused", "শুধু যেগুলো নেওয়া হয়নি") }}
      </label>
    </div>

    <AsyncState
      :loading="audit.loading.value"
      :error="audit.error.value"
      :has-data="audit.data.value !== null"
      :empty="rows.length === 0"
      :empty-text="tr('Nothing to show for this choice.', 'এই বাছাইয়ে দেখানোর মতো কিছু নেই।')"
    >
      <table class="block min-w-full divide-y divide-slate-200 sm:table">
        <thead class="hidden sm:table-header-group">
          <tr>
            <th scope="col" class="th">{{ tr("Time", "সময়") }}</th>
            <th scope="col" class="th">{{ tr("Who", "কে") }}</th>
            <th scope="col" class="th">{{ tr("What", "কী") }}</th>
            <th scope="col" class="th">{{ tr("Result", "ফলাফল") }}</th>
            <th scope="col" class="th">{{ tr("About", "বিস্তারিত") }}</th>
          </tr>
        </thead>
        <tbody class="block divide-y divide-slate-100 sm:table-row-group">
          <tr v-for="e in rows" :key="e.id" class="block py-2 sm:table-row sm:py-0" :class="rowClass(e.outcome)">
            <td class="td block py-0.5 whitespace-nowrap text-slate-600 sm:table-cell sm:py-2">
              {{ new Date(e.occurredAt).toLocaleTimeString() }}
            </td>
            <td class="td block py-0.5 break-words sm:table-cell sm:py-2">{{ actorWords(e.operator) }}</td>
            <td class="td block py-0.5 sm:table-cell sm:py-2">{{ actionWords(e.action) }}</td>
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
