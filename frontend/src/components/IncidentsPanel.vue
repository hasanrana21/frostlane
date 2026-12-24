<script setup lang="ts">
import { tr, type Text } from "../composables/useLang";
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import { duration, palletWords, plural, statusWords } from "../utils/words";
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
const alertMsg = ref<Text | null>(null);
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
    const delayed = alertType.value === "DELAY";
    alertMsg.value = () =>
      n > 0
        ? tr(
            `Alert received. ${plural(n, "new emergency", "new emergencies")}: see below for what to do.`,
            `সতর্কবার্তা পাওয়া গেছে। ${n}টি নতুন জরুরি সমস্যা: কী করতে হবে নিচে দেখুন।`,
          )
        : already > 0
          ? tr(
              "Alert received. There is already an emergency for this cargo, so no second one was opened.",
              "সতর্কবার্তা পাওয়া গেছে। এই মালের জন্য আগেই একটি জরুরি সমস্যা খোলা আছে, তাই আরেকটি খোলা হয়নি।",
            )
          : delayed
            ? tr(
                "Alert received. The cargo still arrives in time, so there is no emergency.",
                "সতর্কবার্তা পাওয়া গেছে। মাল তবু সময়মতো পৌঁছাবে, তাই জরুরি সমস্যা নেই।",
              )
            : tr(
                "Alert received. The truck is not carrying anything, so there is no emergency.",
                "সতর্কবার্তা পাওয়া গেছে। ট্রাকে কোনো মাল নেই, তাই জরুরি সমস্যা নেই।",
              );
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
      <h2 id="inc-title" class="card-title">{{ tr("Report a problem with a truck", "ট্রাকের সমস্যা জানান") }}</h2>
      <p class="text-sm text-slate-600">
        {{ tr("Normally the truck's own sensor does this. For the demo you can do it here. Try T-B-SICK, which is carrying vaccines.", "সাধারণত ট্রাকের সেন্সর নিজেই এটা করে। ডেমোর জন্য এখান থেকে করতে পারেন। T-B-SICK দিয়ে চেষ্টা করুন, এতে টিকা আছে।") }}
      </p>
      <form class="flex flex-wrap items-end gap-3" @submit.prevent="sendAlert">
        <div class="w-full sm:w-64">
          <label for="alert-truck" class="label">{{ tr("Which truck?", "কোন ট্রাক?") }}</label>
          <select id="alert-truck" v-model.number="alertTruckId" class="input" required :disabled="!zones.data.value">
            <option :value="null" disabled>{{ zones.data.value ? tr("Choose a truck", "একটি ট্রাক বাছুন") : tr("Loading…", "লোড হচ্ছে…") }}</option>
            <option v-for="t in trucks" :key="t.id" :value="t.id">{{ t.code }} ({{ statusWords(t.status) }})</option>
          </select>
        </div>
        <div class="w-full sm:w-44">
          <label for="alert-type" class="label">{{ tr("What happened?", "কী হয়েছে?") }}</label>
          <select id="alert-type" v-model="alertType" class="input">
            <option value="COOLING_FAILURE">{{ tr("The cooling failed", "কুলিং নষ্ট হয়েছে") }}</option>
            <option value="DELAY">{{ tr("It is delayed", "দেরি হচ্ছে") }}</option>
          </select>
        </div>
        <div v-if="alertType === 'DELAY'" class="w-36">
          <label for="alert-delay" class="label">{{ tr("Delay (minutes)", "কত মিনিট দেরি") }}</label>
          <input id="alert-delay" v-model.number="delayMinutes" type="number" min="1" max="10080" class="input" required />
        </div>
        <button type="submit" class="btn btn-primary" :disabled="alertBusy || alertTruckId === null">
          {{ alertBusy ? tr("Sending…", "পাঠানো হচ্ছে…") : tr("Send the alert", "সতর্কবার্তা পাঠান") }}
        </button>
      </form>
      <p v-if="alertMsg" role="status" class="text-sm text-emerald-700">{{ alertMsg() }}</p>
      <ErrorBox v-if="alertError" :error="alertError" :title="tr('The alert was not accepted', 'সতর্কবার্তাটি নেওয়া হয়নি')" />
    </div>

    <div class="grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div class="card">
        <h2 class="card-title mb-2">{{ tr("Emergencies", "জরুরি সমস্যা") }}</h2>
        <AsyncState
          :loading="incidents.loading.value"
          :error="incidents.error.value"
          :has-data="incidents.data.value !== null"
          :empty="(incidents.data.value?.length ?? 0) === 0"
          :empty-text="tr('No emergencies. All cargo is fine.', 'কোনো জরুরি সমস্যা নেই। সব মাল ঠিক আছে।')"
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
                  <span class="font-medium text-slate-800">{{ tr("Truck", "ট্রাক") }} {{ i.truckCode }}</span>
                  <StatusBadge :status="i.status" />
                </div>
                <p class="mt-0.5 text-xs text-slate-500">
                  {{ tr("Order", "অর্ডার") }} {{ i.shipmentRef }} · {{ palletWords(i.pallets) }}
                  <template v-if="i.status !== 'RESOLVED' && i.status !== 'DISMISSED'">
                    · <span :class="i.minutesRemaining < 60 ? 'font-semibold text-red-700' : ''">{{ tr(`${duration(i.minutesRemaining)} until it spoils`, `নষ্ট হতে বাকি ${duration(i.minutesRemaining)}`) }}</span>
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
      <div v-else class="card flex items-center justify-center text-sm text-slate-500">{{ tr("Choose an emergency to see what to do.", "কী করতে হবে দেখতে একটি জরুরি সমস্যা বাছুন।") }}</div>
    </div>
  </section>
</template>
