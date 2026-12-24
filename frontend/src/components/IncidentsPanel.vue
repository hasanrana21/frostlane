<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import { duration, plural, statusWords } from "../utils/words";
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

// ---- Pretend to be a truck sensor: POST /alerts (the IoT webhook) ----
const alertTruckId = ref<number | null>(null);
const alertType = ref<"COOLING_FAILURE" | "DELAY">("COOLING_FAILURE");
const delayMinutes = ref(90);
const alertBusy = ref(false);
const alertMsg = ref<string | null>(null);
const alertError = ref<ApiError | null>(null);

async function sendAlert() {
  if (alertTruckId.value === null) return;
  alertBusy.value = true;
  alertMsg.value = null;
  alertError.value = null;
  try {
    const r = await api.post<{ truckStatus: string; createdIncidentIds: number[]; affectedAllocationIds: number[] }>(
      "/alerts",
      {
        eventId: newKey("ui-alert"),
        truckId: alertTruckId.value,
        type: alertType.value,
        ...(alertType.value === "DELAY" ? { delayMinutes: delayMinutes.value } : {}),
      },
    );
    const n = r.body.createdIncidentIds.length;
    const already = r.body.affectedAllocationIds.length - n;
    alertMsg.value =
      n > 0
        ? `Alert received. ${plural(n, "new emergency", "new emergencies")}: see below for what to do.`
        : already > 0
          ? "Alert received. There is already an emergency for this cargo, so no second one was opened."
          : alertType.value === "DELAY"
            ? "Alert received. The cargo still arrives in time, so there is no emergency."
            : "Alert received. The truck is not carrying anything, so there is no emergency.";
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
      <h2 id="inc-title" class="card-title">Report a problem with a truck</h2>
      <p class="text-sm text-slate-600">
        Normally the truck's own sensor does this. For the demo you can do it here. Try T-B-SICK, which is carrying vaccines.
      </p>
      <form class="flex flex-wrap items-end gap-3" @submit.prevent="sendAlert">
        <div class="w-full sm:w-64">
          <label for="alert-truck" class="label">Which truck?</label>
          <select id="alert-truck" v-model.number="alertTruckId" class="input" required :disabled="!zones.data.value">
            <option :value="null" disabled>{{ zones.data.value ? "Choose a truck" : "Loading…" }}</option>
            <option v-for="t in trucks" :key="t.id" :value="t.id">{{ t.code }} ({{ statusWords(t.status) }})</option>
          </select>
        </div>
        <div class="w-full sm:w-44">
          <label for="alert-type" class="label">What happened?</label>
          <select id="alert-type" v-model="alertType" class="input">
            <option value="COOLING_FAILURE">The cooling failed</option>
            <option value="DELAY">It is delayed</option>
          </select>
        </div>
        <div v-if="alertType === 'DELAY'" class="w-36">
          <label for="alert-delay" class="label">Delay (minutes)</label>
          <input id="alert-delay" v-model.number="delayMinutes" type="number" min="1" max="10080" class="input" required />
        </div>
        <button type="submit" class="btn btn-primary" :disabled="alertBusy || alertTruckId === null">
          {{ alertBusy ? "Sending…" : "Send the alert" }}
        </button>
      </form>
      <p v-if="alertMsg" role="status" class="text-sm text-emerald-700">{{ alertMsg }}</p>
      <ErrorBox v-if="alertError" :error="alertError" title="The alert was not accepted" />
    </div>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div class="card">
        <h2 class="card-title mb-2">Emergencies</h2>
        <AsyncState
          :loading="incidents.loading.value"
          :error="incidents.error.value"
          :has-data="incidents.data.value !== null"
          :empty="(incidents.data.value?.length ?? 0) === 0"
          empty-text="No emergencies. All cargo is fine."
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
                  <span class="font-medium text-slate-800">Truck {{ i.truckCode }}</span>
                  <StatusBadge :status="i.status" />
                </div>
                <p class="mt-0.5 text-xs text-slate-500">
                  Order {{ i.shipmentRef }} · {{ plural(i.pallets, "pallet") }}
                  <template v-if="i.status !== 'RESOLVED' && i.status !== 'DISMISSED'">
                    · <span :class="i.minutesRemaining < 60 ? 'font-semibold text-red-700' : ''">{{ duration(i.minutesRemaining) }} until it spoils</span>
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
      <div v-else class="card flex items-center justify-center text-sm text-slate-500">Choose an emergency to see what to do.</div>
    </div>
  </section>
</template>
