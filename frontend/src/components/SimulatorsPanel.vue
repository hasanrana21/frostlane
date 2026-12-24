<script setup lang="ts">
import { computed, ref, type Ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { plural } from "../utils/words";
import type { AlertStormResult, FlashSurgeResult, RetryStormResult } from "../types";
import ErrorBox from "./ErrorBox.vue";
import TechDetails from "./TechDetails.vue";

const api = useApi();

/** State and run function of one simulator. */
function simulator<T>(path: string, input: Ref<Record<string, number>>) {
  const busy = ref(false);
  const result = ref(null) as Ref<T | null>;
  const error = ref<ApiError | null>(null);
  async function run() {
    busy.value = true;
    error.value = null;
    result.value = null;
    try {
      result.value = (await api.post<T>(path, input.value)).body;
    } catch (err) {
      error.value = toApiError(err);
    } finally {
      busy.value = false;
    }
  }
  return { busy, result, error, run };
}

const surgeInput = ref({ count: 30, pallets: 1 });
const { busy: surgeBusy, result: surge, error: surgeError, run: runSurge } = simulator<FlashSurgeResult>("/demo/flash-surge", surgeInput);

const stormInput = ref({ count: 20 });
const { busy: stormBusy, result: storm, error: stormError, run: runStorm } = simulator<RetryStormResult>("/demo/retry-storm", stormInput);

const alertInput = ref({ count: 20 });
const { busy: alertBusy, result: alerts, error: alertError, run: runAlerts } = simulator<AlertStormResult>("/demo/alert-storm", alertInput);

const errorTitle = (e: ApiError) => (e.status === 404 ? "Tests are switched off on this server" : "The test could not run");
const total = (o: Record<string, number>) => Object.values(o).reduce((s, n) => s + n, 0);

const surgeWasFull = computed(() => !!surge.value && surge.value.zone.reservedBefore >= surge.value.zone.capacity);
// Route had no room: every request was a correct "full" answer, not a failure.
const stormWasFull = computed(
  () => !!storm.value && storm.value.bookingsCreated === 0 && storm.value.capacityRejected === storm.value.requests,
);
</script>

<template>
  <section aria-labelledby="sim-title" class="space-y-3">
    <div>
      <h2 id="sim-title" class="card-title">Stress tests</h2>
      <p class="text-sm text-slate-600">
        Try the difficult situations with your own numbers. These tests use the current demo data; if a truck is already
        full, press “Reset demo data” at the top.
      </p>
    </div>

    <div class="grid gap-4 lg:grid-cols-3">
      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">Many customers, one truck</h3>
        <p class="text-sm text-slate-600">
          They all book the 10 places on truck T-SURGE (Dhaka → Khulna) at the same moment. It must never be overbooked.
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runSurge">
          <div class="w-28">
            <label for="s-count" class="label">Customers</label>
            <input id="s-count" v-model.number="surgeInput.count" type="number" min="1" max="100" class="input" required />
          </div>
          <div class="w-28">
            <label for="s-pallets" class="label">Pallets each</label>
            <input id="s-pallets" v-model.number="surgeInput.pallets" type="number" min="1" max="10" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="surgeBusy">{{ surgeBusy ? "Running…" : "Start" }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="surgeError" :error="surgeError" :title="errorTitle(surgeError)" />
          <template v-if="surge">
            <p v-if="surgeWasFull" class="rounded-md bg-amber-50 p-2 text-amber-900">
              The truck was already full, so everyone was told “full”. That is correct. Press “Reset demo data” to empty it.
            </p>
            <p class="font-medium text-slate-800">{{ surge.succeeded }} booked, {{ surge.rejected }} told “full”.</p>
            <p :class="surge.oversold ? 'text-red-700' : 'text-emerald-700'">
              {{ surge.oversold ? "✘ Overbooked!" : "✔ Not overbooked:" }} {{ surge.zone.reservedAfter }} of
              {{ surge.zone.capacity }} places used.
            </p>
            <p v-if="!surge.invariants.ok" class="text-red-700">✘ A safety check failed. See the top of the page.</p>
            <p v-if="total(surge.errors)" class="text-amber-800">{{ total(surge.errors) }} got another answer (see details).</p>
            <TechDetails :items="{ ...surge, invariants: surge.invariants.ok ? 'ok' : 'broken' }" />
          </template>
        </div>
      </div>

      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">The same order, many times</h3>
        <p class="text-sm text-slate-600">
          A customer's computer gets no quick answer and keeps sending the same order. It must be booked only once.
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runStorm">
          <div class="w-28">
            <label for="r-count" class="label">Times sent</label>
            <input id="r-count" v-model.number="stormInput.count" type="number" min="2" max="100" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="stormBusy">{{ stormBusy ? "Running…" : "Start" }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="stormError" :error="stormError" :title="errorTitle(stormError)" />
          <template v-if="storm">
            <p v-if="stormWasFull" class="rounded-md bg-amber-50 p-2 text-amber-900">
              There was no free space on this route, so nothing was booked. That is correct. Press “Reset demo data” to
              free the trucks and try again.
            </p>
            <template v-else>
              <p :class="storm.bookingsCreated === 1 ? 'text-emerald-700' : 'text-red-700'">
                {{ storm.bookingsCreated === 1 ? "✔" : "✘" }} Sent {{ storm.requests }} times,
                {{ plural(storm.bookingsCreated, "booking") }} made.
              </p>
              <p class="text-slate-700">{{ plural(storm.replays, "copy", "copies") }} ignored; each got the same answer as the first.</p>
              <p v-if="storm.distinctResponses !== 1" class="text-red-700">✘ The answers were not all the same.</p>
              <p v-if="total(storm.otherStatuses)" class="text-amber-800">{{ total(storm.otherStatuses) }} got another answer (see details).</p>
            </template>
            <TechDetails :items="storm" />
          </template>
        </div>
      </div>

      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">A sensor that keeps alarming</h3>
        <p class="text-sm text-slate-600">
          Truck T-B-SICK repeats one “cooling failed” alarm, then sends as many new ones. The team must see one emergency,
          not a flood.
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runAlerts">
          <div class="w-28">
            <label for="a-count" class="label">Alarms</label>
            <input id="a-count" v-model.number="alertInput.count" type="number" min="2" max="100" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="alertBusy">{{ alertBusy ? "Running…" : "Start" }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="alertError" :error="alertError" :title="errorTitle(alertError)" />
          <template v-if="alerts">
            <p v-if="alerts.shipmentsOnTruck === 0" class="rounded-md bg-amber-50 p-2 text-amber-900">
              This truck is empty because its cargo was already rescued, so there is no new emergency. Press “Reset demo
              data” to load it again.
            </p>
            <p :class="alerts.sameAlert.stored === 1 ? 'text-emerald-700' : 'text-red-700'">
              {{ alerts.sameAlert.stored === 1 ? "✔" : "✘" }} Same alarm sent {{ alerts.sameAlert.sent }} times:
              {{ alerts.sameAlert.stored }} accepted, {{ alerts.sameAlert.replayed }} ignored.
            </p>
            <p :class="alerts.openIncidentsAfter <= alerts.shipmentsOnTruck ? 'text-emerald-700' : 'text-red-700'">
              {{ alerts.openIncidentsAfter <= alerts.shipmentsOnTruck ? "✔" : "✘" }} After {{ alerts.differentAlerts.sent }}
              more alarms: {{ plural(alerts.openIncidentsAfter, "open emergency", "open emergencies") }} for this truck.
            </p>
            <p v-if="total(alerts.sameAlert.errors) + total(alerts.differentAlerts.errors)" class="text-amber-800">
              Some alarms got another answer (see details).
            </p>
            <TechDetails :items="alerts" />
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
