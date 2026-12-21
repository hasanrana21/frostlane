<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import type { Incident, Zone } from "../types";
import AsyncState from "./AsyncState.vue";
import ErrorBox from "./ErrorBox.vue";
import IncidentDetail from "./IncidentDetail.vue";
import StatusBadge from "./StatusBadge.vue";

const api = useApi();

const incidents = usePolling(async () => (await api.get<{ incidents: Incident[] }>("/incidents")).body.incidents);
const zones = usePolling(async () => (await api.get<{ zones: Zone[] }>("/admin/zones")).body.zones);

const trucks = computed(() => {
  const m = new Map<number, { id: number; code: string; status: string }>();
  for (const z of zones.data.value ?? []) m.set(z.truckId, { id: z.truckId, code: z.truckCode, status: z.truckStatus });
  return [...m.values()];
});

const selectedId = ref<number | null>(null);

// After a demo reset the selected incident is gone: drop the selection instead of
// polling a 404 every 2 s.
watch(
  () => incidents.data.value,
  (list) => {
    if (list && selectedId.value !== null && !list.some((i) => i.id === selectedId.value)) selectedId.value = null;
  },
);

// ---- Simulate cooling failure: POST /alerts (the IoT webhook) ----
const alertTruckId = ref<number | null>(null);
const alertBusy = ref(false);
const alertMsg = ref<string | null>(null);
const alertError = ref<ApiError | null>(null);

async function sendCoolingFailure() {
  if (alertTruckId.value === null) return;
  alertBusy.value = true;
  alertMsg.value = null;
  alertError.value = null;
  try {
    const r = await api.post<{ truckStatus: string; createdIncidentIds: number[]; affectedAllocationIds: number[] }>(
      "/alerts",
      { eventId: newKey("ui-alert"), truckId: alertTruckId.value, type: "COOLING_FAILURE" },
    );
    const n = r.body.createdIncidentIds.length;
    alertMsg.value = `Alert stored. Truck is now ${r.body.truckStatus}; ${n} incident(s) created.`;
    if (n > 0) selectedId.value = r.body.createdIncidentIds[0]!;
    void incidents.refresh();
    void zones.refresh();
  } catch (err) {
    alertError.value = toApiError(err);
  } finally {
    alertBusy.value = false;
  }
}

function onChanged() {
  void incidents.refresh();
  void zones.refresh();
}
</script>

<template>
  <section aria-labelledby="inc-title" class="space-y-4">
    <div class="card space-y-3">
      <h2 id="inc-title" class="card-title">Simulate cooling failure</h2>
      <form class="flex flex-wrap items-end gap-3" @submit.prevent="sendCoolingFailure">
        <div class="w-full sm:w-64">
          <label for="alert-truck" class="label">Truck</label>
          <select id="alert-truck" v-model.number="alertTruckId" class="input" required :disabled="!zones.data.value">
            <option :value="null" disabled>{{ zones.data.value ? "Pick a truck" : "Loading…" }}</option>
            <option v-for="t in trucks" :key="t.id" :value="t.id">{{ t.code }} ({{ t.status }})</option>
          </select>
        </div>
        <button type="submit" class="btn btn-primary" :disabled="alertBusy || alertTruckId === null">
          {{ alertBusy ? "Sending…" : "Send COOLING_FAILURE" }}
        </button>
      </form>
      <p class="text-xs text-slate-500">Tip: <span class="font-mono">T-B-SICK</span> carries a seeded chilled shipment (scenario B).</p>
      <p v-if="alertMsg" role="status" class="text-sm text-emerald-700">{{ alertMsg }}</p>
      <ErrorBox v-if="alertError" :error="alertError" title="Alert rejected" />
    </div>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div class="card">
        <h2 class="card-title mb-2">Incidents</h2>
        <AsyncState
          :loading="incidents.loading.value"
          :error="incidents.error.value"
          :has-data="incidents.data.value !== null"
          :empty="(incidents.data.value?.length ?? 0) === 0"
          empty-text="No incidents. Send a cooling failure to create one."
        >
          <ul class="divide-y divide-slate-100">
            <li v-for="i in incidents.data.value" :key="i.id">
              <button
                type="button"
                class="w-full rounded-md px-2 py-2 text-left hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
                :class="selectedId === i.id ? 'bg-sky-50' : ''"
                :aria-pressed="selectedId === i.id"
                @click="selectedId = i.id"
              >
                <div class="flex items-center justify-between gap-2">
                  <span class="font-medium text-slate-800">#{{ i.id }} · {{ i.truckCode }}</span>
                  <StatusBadge :status="i.status" />
                </div>
                <p class="mt-0.5 text-xs text-slate-500">
                  {{ i.partnerId }}/{{ i.shipmentRef }} · {{ i.pallets }} pallets · v{{ i.version }} · {{ i.planCount }} plan(s)
                  <template v-if="i.status !== 'RESOLVED' && i.status !== 'DISMISSED'">
                    · <span :class="i.minutesRemaining < 60 ? 'font-semibold text-red-700' : ''">{{ i.minutesRemaining }} min left</span>
                  </template>
                </p>
              </button>
            </li>
          </ul>
        </AsyncState>
      </div>

      <IncidentDetail
        v-if="selectedId !== null"
        :key="selectedId"
        :incident-id="selectedId"
        :zones="zones.data.value ?? []"
        @changed="onChanged"
      />
      <div v-else class="card flex items-center justify-center text-sm text-slate-500">Select an incident to see its plans.</div>
    </div>
  </section>
</template>
