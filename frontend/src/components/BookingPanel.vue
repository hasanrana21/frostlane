<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { newKey } from "../utils/id";
import type { BookingResponse, Zone } from "../types";
import ErrorBox from "./ErrorBox.vue";

const api = useApi();

// There is no /hubs endpoint: hubs are taken from the routes in /admin/zones.
const hubs = ref<Array<{ id: number; code: string }>>([]);
const hubsError = ref<ApiError | null>(null);
const hubsLoading = ref(true);

async function loadHubs() {
  hubsLoading.value = true;
  hubsError.value = null;
  try {
    const zones = (await api.get<{ zones: Zone[] }>("/admin/zones")).body.zones;
    const map = new Map<number, string>();
    for (const z of zones) {
      map.set(z.originHubId, z.originCode);
      map.set(z.destinationHubId, z.destinationCode);
    }
    hubs.value = [...map].map(([id, code]) => ({ id, code })).sort((a, b) => a.code.localeCompare(b.code));
    const byCode = (c: string) => hubs.value.find((h) => h.code === c)?.id ?? null;
    form.originHubId ??= byCode("DHK") ?? hubs.value[0]?.id ?? null;
    form.destinationHubId ??= byCode("CTG") ?? hubs.value[1]?.id ?? null;
  } catch (err) {
    hubsError.value = toApiError(err);
  } finally {
    hubsLoading.value = false;
  }
}
onMounted(loadHubs);

const newRef = () => `PO-${Math.floor(1000 + Math.random() * 9000)}`;

const form = reactive({
  partnerId: "acme",
  shipmentRef: newRef(),
  pallets: 20,
  reqTempMin: 2,
  reqTempMax: 8,
  spoilageWindowMinutes: 600,
  originHubId: null as number | null,
  destinationHubId: null as number | null,
});

const submitting = ref(false);
const result = ref<{ key: string; status: number; body: BookingResponse } | null>(null);
const error = ref<{ key: string; err: ApiError } | null>(null);

const trucksUsed = computed(() => new Set(result.value?.body.allocations.map((a) => a.truckId)).size);

const ERROR_HINTS: Record<string, string> = {
  INSUFFICIENT_CAPACITY: "Not enough compatible free pallets on this route. Nothing was booked; you can retry later.",
  DUPLICATE_SHIPMENT_REF: "This partner already has a shipment with this reference. Use a new shipment ref.",
  IDEMPOTENCY_KEY_REUSED: "The Idempotency-Key was already used with a different body.",
  VALIDATION_ERROR: "The request is invalid. Check the fields below.",
  BUSY: "The system is busy. Please retry in a moment.",
};

async function submit() {
  if (form.originHubId === null || form.destinationHubId === null) return;
  const key = newKey("book"); // one key per submit
  submitting.value = true;
  result.value = null;
  error.value = null;
  try {
    const r = await api.post<BookingResponse>("/bookings", { ...form }, { idempotencyKey: key });
    result.value = { key, status: r.status, body: r.body };
  } catch (err) {
    error.value = { key, err: toApiError(err) };
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section aria-labelledby="booking-title" class="grid gap-4 lg:grid-cols-2">
    <form class="card space-y-3" @submit.prevent="submit">
      <h2 id="booking-title" class="card-title">New booking</h2>

      <ErrorBox v-if="hubsError" :error="hubsError" title="Could not load hubs" />

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label for="b-partner" class="label">Partner ID</label>
          <input id="b-partner" v-model.trim="form.partnerId" class="input" required maxlength="100" />
        </div>
        <div>
          <label for="b-ref" class="label">Shipment ref</label>
          <div class="flex gap-1">
            <input id="b-ref" v-model.trim="form.shipmentRef" class="input" required maxlength="100" />
            <button type="button" class="btn btn-secondary" title="Generate a new ref" @click="form.shipmentRef = newRef()">
              New
            </button>
          </div>
        </div>
        <div>
          <label for="b-pallets" class="label">Pallets</label>
          <input id="b-pallets" v-model.number="form.pallets" type="number" min="1" max="1000" class="input" required />
        </div>
        <div>
          <label for="b-spoil" class="label">Spoilage window (minutes)</label>
          <input id="b-spoil" v-model.number="form.spoilageWindowMinutes" type="number" min="1" class="input" required />
        </div>
        <div>
          <label for="b-tmin" class="label">Required temp min (°C)</label>
          <input id="b-tmin" v-model.number="form.reqTempMin" type="number" min="-60" max="30" class="input" required />
        </div>
        <div>
          <label for="b-tmax" class="label">Required temp max (°C)</label>
          <input id="b-tmax" v-model.number="form.reqTempMax" type="number" min="-60" max="30" class="input" required />
        </div>
        <div>
          <label for="b-origin" class="label">Origin hub</label>
          <select id="b-origin" v-model.number="form.originHubId" class="input" required :disabled="hubsLoading">
            <option v-if="hubsLoading" :value="null">Loading…</option>
            <option v-for="h in hubs" :key="h.id" :value="h.id">{{ h.code }}</option>
          </select>
        </div>
        <div>
          <label for="b-dest" class="label">Destination hub</label>
          <select id="b-dest" v-model.number="form.destinationHubId" class="input" required :disabled="hubsLoading">
            <option v-if="hubsLoading" :value="null">Loading…</option>
            <option v-for="h in hubs" :key="h.id" :value="h.id">{{ h.code }}</option>
          </select>
        </div>
      </div>
      <p class="text-xs text-slate-500">Presets: chilled 2…8 °C, frozen −25…−18 °C. A new Idempotency-Key is generated for every submit.</p>
      <button type="submit" class="btn btn-primary w-full sm:w-auto" :disabled="submitting || hubsLoading">
        {{ submitting ? "Booking…" : "Book" }}
      </button>
    </form>

    <div class="card space-y-3" aria-live="polite">
      <h2 class="card-title">Result</h2>
      <p v-if="submitting" class="text-sm text-slate-500">Sending booking…</p>
      <p v-else-if="!result && !error" class="text-sm text-slate-500">Submit a booking to see where the pallets go.</p>

      <template v-if="result">
        <p class="text-sm">
          <span class="font-semibold text-emerald-700">Booked</span>
          (HTTP {{ result.status }}) · shipment #{{ result.body.shipmentId }} · {{ result.body.pallets }} pallets
        </p>
        <p v-if="trucksUsed > 1" class="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-800">
          Split across {{ trucksUsed }} trucks ({{ result.body.allocations.length }} zones).
        </p>
        <div class="overflow-x-auto">
          <table class="min-w-full divide-y divide-slate-200">
            <thead>
              <tr>
                <th scope="col" class="th">Truck</th>
                <th scope="col" class="th">Zone</th>
                <th scope="col" class="th text-right">Pallets</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-slate-100">
              <tr v-for="a in result.body.allocations" :key="a.zoneId">
                <td class="td font-medium">{{ a.truckCode }}</td>
                <td class="td">{{ a.zoneCode }}</td>
                <td class="td text-right tabular-nums">{{ a.pallets }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p class="break-all font-mono text-xs text-slate-400">Idempotency-Key: {{ result.key }}</p>
      </template>

      <template v-if="error">
        <p v-if="ERROR_HINTS[error.err.code]" class="text-sm font-medium text-slate-800">{{ ERROR_HINTS[error.err.code] }}</p>
        <ErrorBox :error="error.err" title="Booking rejected" />
        <p class="break-all font-mono text-xs text-slate-400">Idempotency-Key: {{ error.key }}</p>
      </template>
    </div>
  </section>
</template>
