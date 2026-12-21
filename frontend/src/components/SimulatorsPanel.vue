<script setup lang="ts">
import { computed, ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import type { FlashSurgeResult, RetryStormResult } from "../types";
import ErrorBox from "./ErrorBox.vue";

const api = useApi();

const surge = ref({ count: 30, pallets: 1 });
const surgeBusy = ref(false);
const surgeResult = ref<FlashSurgeResult | null>(null);
const surgeError = ref<ApiError | null>(null);

const storm = ref({ count: 20 });
const stormBusy = ref(false);
const stormResult = ref<RetryStormResult | null>(null);
const stormError = ref<ApiError | null>(null);

const demoOff = (e: ApiError) => e.status === 404;

async function runSurge() {
  surgeBusy.value = true;
  surgeError.value = null;
  surgeResult.value = null;
  try {
    surgeResult.value = (await api.post<FlashSurgeResult>("/demo/flash-surge", surge.value)).body;
  } catch (err) {
    surgeError.value = toApiError(err);
  } finally {
    surgeBusy.value = false;
  }
}

async function runStorm() {
  stormBusy.value = true;
  stormError.value = null;
  stormResult.value = null;
  try {
    stormResult.value = (await api.post<RetryStormResult>("/demo/retry-storm", storm.value)).body;
  } catch (err) {
    stormError.value = toApiError(err);
  } finally {
    stormBusy.value = false;
  }
}

// Route had no room: every request was a correct capacity rejection, not a failure.
const stormRouteFull = computed(
  () =>
    !!stormResult.value &&
    stormResult.value.bookingsCreated === 0 &&
    stormResult.value.capacityRejected === stormResult.value.requests,
);

const entries = (o: Record<string, number>) => Object.entries(o);
</script>

<template>
  <section aria-labelledby="sim-title" class="space-y-3">
    <div>
      <h2 id="sim-title" class="card-title">Simulators</h2>
      <p class="text-sm text-slate-600">
        Requests are fired inside the backend (through the real API routes), because a browser opens only about 6
        connections per host and could not create a real race.
      </p>
    </div>

    <div class="grid gap-4 lg:grid-cols-2">
      <!-- Flash surge -->
      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">Flash surge</h3>
        <p class="text-sm text-slate-600">
          Many parallel bookings for the <span class="font-mono">T-SURGE</span> route (DHK → KHL, one chilled zone with 10
          pallets). It must never be oversold.
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runSurge">
          <div class="w-28">
            <label for="s-count" class="label">Requests</label>
            <input id="s-count" v-model.number="surge.count" type="number" min="1" max="100" class="input" required />
          </div>
          <div class="w-28">
            <label for="s-pallets" class="label">Pallets each</label>
            <input id="s-pallets" v-model.number="surge.pallets" type="number" min="1" max="10" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="surgeBusy">
            {{ surgeBusy ? "Running…" : "Run flash surge" }}
          </button>
        </form>

        <div aria-live="polite">
          <p v-if="surgeError && demoOff(surgeError)" class="text-sm text-amber-800">Simulators need DEMO_MODE=true.</p>
          <ErrorBox v-else-if="surgeError" :error="surgeError" title="Flash surge failed" />
          <div v-else-if="surgeResult" class="space-y-2">
            <p
              v-if="surgeResult.zone.reservedBefore >= surgeResult.zone.capacity"
              class="rounded-md bg-amber-50 p-2 text-sm text-amber-900"
            >
              The zone was already full before this run ({{ surgeResult.zone.reservedBefore }} /
              {{ surgeResult.zone.capacity }}), so every request was correctly rejected. Press
              <span class="font-medium">Demo reset</span> (top bar) to empty it and see the race again.
            </p>
            <p v-else class="text-sm text-slate-600">
              Free before run: {{ surgeResult.zone.capacity - surgeResult.zone.reservedBefore }} pallets → at most
              {{ Math.min(surgeResult.requests, Math.floor((surgeResult.zone.capacity - surgeResult.zone.reservedBefore) / surgeResult.palletsPerRequest)) }}
              requests can succeed.
            </p>
            <dl class="grid grid-cols-3 gap-2 text-center">
              <div class="rounded-md bg-emerald-50 p-2">
                <dt class="text-xs text-emerald-800">Succeeded</dt>
                <dd class="text-xl font-semibold tabular-nums text-emerald-800">{{ surgeResult.succeeded }}</dd>
              </div>
              <div class="rounded-md bg-slate-100 p-2">
                <dt class="text-xs text-slate-600">Rejected (409)</dt>
                <dd class="text-xl font-semibold tabular-nums text-slate-800">{{ surgeResult.rejected }}</dd>
              </div>
              <div class="rounded-md bg-slate-100 p-2">
                <dt class="text-xs text-slate-600">Other errors</dt>
                <dd class="text-xl font-semibold tabular-nums text-slate-800">
                  {{ entries(surgeResult.errors).reduce((s, [, n]) => s + n, 0) }}
                </dd>
              </div>
            </dl>
            <ul class="space-y-1 text-sm">
              <li :class="surgeResult.oversold ? 'text-red-700' : 'text-emerald-700'">
                {{ surgeResult.oversold ? "✘ Oversold!" : "✔ No oversell" }} — zone
                {{ surgeResult.zone.reservedAfter }} / {{ surgeResult.zone.capacity }} pallets used (was
                {{ surgeResult.zone.reservedBefore }}), {{ surgeResult.palletsBooked }} booked now
              </li>
              <li :class="surgeResult.invariants.ok ? 'text-emerald-700' : 'text-red-700'">
                {{ surgeResult.invariants.ok ? "✔ All invariants hold" : "✘ Invariants broken" }}
              </li>
              <li v-for="[k, n] in entries(surgeResult.errors)" :key="k" class="text-amber-800">{{ n }} × {{ k }}</li>
            </ul>
          </div>
          <p v-else-if="!surgeBusy" class="text-sm text-slate-500">No run yet.</p>
        </div>
      </div>

      <!-- Retry storm -->
      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">Retry storm</h3>
        <p class="text-sm text-slate-600">
          The same booking with the same Idempotency-Key, sent many times in parallel. Exactly one booking must be created.
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runStorm">
          <div class="w-28">
            <label for="r-count" class="label">Requests</label>
            <input id="r-count" v-model.number="storm.count" type="number" min="2" max="100" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="stormBusy">
            {{ stormBusy ? "Running…" : "Run retry storm" }}
          </button>
        </form>

        <div aria-live="polite">
          <p v-if="stormError && demoOff(stormError)" class="text-sm text-amber-800">Simulators need DEMO_MODE=true.</p>
          <ErrorBox v-else-if="stormError" :error="stormError" title="Retry storm failed" />
          <div v-else-if="stormResult" class="space-y-2">
            <p class="text-sm text-slate-600">
              Free chilled space on {{ stormResult.route }} before run:
              <span class="font-medium tabular-nums">{{ stormResult.routeFreeBefore }}</span> pallets.
            </p>
            <dl class="grid grid-cols-3 gap-2 text-center">
              <div class="rounded-md bg-slate-100 p-2">
                <dt class="text-xs text-slate-600">Requests</dt>
                <dd class="text-xl font-semibold tabular-nums">{{ stormResult.requests }}</dd>
              </div>
              <div class="rounded-md bg-emerald-50 p-2">
                <dt class="text-xs text-emerald-800">Created</dt>
                <dd class="text-xl font-semibold tabular-nums text-emerald-800">{{ stormResult.bookingsCreated }}</dd>
              </div>
              <div class="rounded-md bg-slate-100 p-2">
                <dt class="text-xs text-slate-600">Replays</dt>
                <dd class="text-xl font-semibold tabular-nums">{{ stormResult.replays }}</dd>
              </div>
            </dl>
            <div
              v-if="stormRouteFull"
              class="space-y-1 rounded-md bg-amber-50 p-2 text-sm text-amber-900"
            >
              <p class="font-medium">Route full: no booking was possible, and this is the correct result.</p>
              <p>
                All {{ stormResult.capacityRejected }} requests got 409 INSUFFICIENT_CAPACITY. A capacity-rejected
                booking does not store its Idempotency-Key (so the client may retry later), which is why there are no
                replays. Nothing was double-booked. Press <span class="font-medium">Demo reset</span> (top bar) to free
                space and see the real retry-storm result (1 created, the rest replays).
              </p>
            </div>
            <ul v-else class="space-y-1 text-sm">
              <li :class="stormResult.bookingsCreated === 1 ? 'text-emerald-700' : 'text-red-700'">
                {{ stormResult.bookingsCreated === 1 ? "✔" : "✘" }} {{ stormResult.bookingsCreated }} booking created
                <template v-if="stormResult.shipmentId">(shipment #{{ stormResult.shipmentId }})</template>
              </li>
              <li :class="stormResult.distinctResponses === 1 ? 'text-emerald-700' : 'text-red-700'">
                {{ stormResult.distinctResponses === 1 ? "✔" : "✘" }} {{ stormResult.distinctResponses }} distinct
                response body
              </li>
              <li v-for="[k, n] in entries(stormResult.otherStatuses)" :key="k" class="text-amber-800">{{ n }} × {{ k }}</li>
            </ul>
            <p class="break-all font-mono text-xs text-slate-400">Idempotency-Key: {{ stormResult.idempotencyKey }}</p>
          </div>
          <p v-else-if="!stormBusy" class="text-sm text-slate-500">No run yet.</p>
        </div>
      </div>
    </div>
  </section>
</template>
