<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { newKey } from "../utils/id";
import { duration, kindWords, plural } from "../utils/words";
import type { BookingResponse, Zone } from "../types";
import ErrorBox from "./ErrorBox.vue";
import TechDetails from "./TechDetails.vue";

const api = useApi();

// There is no /hubs endpoint: the cities are taken from the routes in /admin/zones.
const zones = ref<Zone[]>([]);
const hubs = ref<Array<{ id: number; name: string }>>([]);
const hubsError = ref<ApiError | null>(null);
const hubsLoading = ref(true);

async function loadHubs() {
  hubsLoading.value = true;
  hubsError.value = null;
  try {
    zones.value = (await api.get<{ zones: Zone[] }>("/admin/zones")).body.zones;
    const map = new Map<number, string>();
    for (const z of zones.value) {
      map.set(z.originHubId, z.originName);
      map.set(z.destinationHubId, z.destinationName);
    }
    hubs.value = [...map].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    const byName = (n: string) => hubs.value.find((h) => h.name === n)?.id ?? null;
    form.originHubId ??= byName("Dhaka") ?? hubs.value[0]?.id ?? null;
    form.destinationHubId ??= byName("Chattogram") ?? hubs.value[1]?.id ?? null;
  } catch (err) {
    hubsError.value = toApiError(err);
  } finally {
    hubsLoading.value = false;
  }
}
onMounted(loadHubs);

const newRef = () => `PO-${Math.floor(1000 + Math.random() * 9000)}`;

const TEMPS = {
  chilled: { label: "Chilled, 2 to 8 °C (vaccines, fresh food)", min: 2, max: 8 },
  frozen: { label: "Frozen, −25 to −18 °C (seafood, ice cream)", min: -25, max: -18 },
} as const;
type Temp = keyof typeof TEMPS | "custom";

const form = reactive({
  partnerId: "acme",
  shipmentRef: newRef(),
  pallets: 20,
  temp: "chilled" as Temp,
  customMin: 2,
  customMax: 8,
  freshHours: 10,
  originHubId: null as number | null,
  destinationHubId: null as number | null,
});

const body = computed(() => ({
  partnerId: form.partnerId,
  shipmentRef: form.shipmentRef,
  pallets: form.pallets,
  reqTempMin: form.temp === "custom" ? form.customMin : TEMPS[form.temp].min,
  reqTempMax: form.temp === "custom" ? form.customMax : TEMPS[form.temp].max,
  spoilageWindowMinutes: Math.round(form.freshHours * 60),
  originHubId: form.originHubId,
  destinationHubId: form.destinationHubId,
}));
type Body = typeof body.value;

const submitting = ref(false);
const result = ref<{ key: string; status: number; sent: Body; body: BookingResponse } | null>(null);
const error = ref<{ key: string; sent: Body; err: ApiError } | null>(null);

const replayed = computed(() => result.value?.status === 200);
const trucksUsed = computed(() => new Set(result.value?.body.allocations.map((a) => a.truckId)).size);
const sectionOf = (zoneId: number) => kindWords(zones.value.find((z) => z.zoneId === zoneId)?.kind ?? "");
const hubName = (id: number | null) => hubs.value.find((h) => h.id === id)?.name ?? "";

// Same form contents -> same request key, so a second press (or a retry after a timeout) is
// recognised as the same order. Changing anything makes it a new request.
let last = { json: "", key: "" };
function keyFor(b: Body): string {
  const json = JSON.stringify(b);
  if (json !== last.json) last = { json, key: newKey("book") };
  return last.key;
}

async function submit() {
  if (form.originHubId === null || form.destinationHubId === null) return;
  const sent = body.value;
  const key = keyFor(sent);
  submitting.value = true;
  result.value = null;
  error.value = null;
  try {
    const r = await api.post<BookingResponse>("/bookings", sent, { idempotencyKey: key });
    result.value = { key, sent, status: r.status, body: r.body };
  } catch (err) {
    error.value = { key, sent, err: toApiError(err) };
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <section aria-labelledby="booking-title" class="grid gap-4 lg:grid-cols-2">
    <form class="card space-y-3" @submit.prevent="submit">
      <h2 id="booking-title" class="card-title">Book space for a shipment</h2>
      <p class="text-sm text-slate-600">The form is filled in with an example. Change what you need, then press Book.</p>

      <ErrorBox v-if="hubsError" :error="hubsError" title="Could not load the cities" />

      <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div>
          <label for="b-origin" class="label">From</label>
          <select id="b-origin" v-model.number="form.originHubId" class="input" required :disabled="hubsLoading">
            <option v-if="hubsLoading" :value="null">Loading…</option>
            <option v-for="h in hubs" :key="h.id" :value="h.id" :disabled="h.id === form.destinationHubId">{{ h.name }}</option>
          </select>
        </div>
        <div>
          <label for="b-dest" class="label">To</label>
          <select id="b-dest" v-model.number="form.destinationHubId" class="input" required :disabled="hubsLoading">
            <option v-if="hubsLoading" :value="null">Loading…</option>
            <option v-for="h in hubs" :key="h.id" :value="h.id" :disabled="h.id === form.originHubId">{{ h.name }}</option>
          </select>
        </div>
        <div>
          <label for="b-pallets" class="label">How many pallets?</label>
          <input id="b-pallets" v-model.number="form.pallets" type="number" min="1" max="1000" class="input" required />
        </div>
        <div>
          <label for="b-fresh" class="label">Stays fresh for (hours)</label>
          <input id="b-fresh" v-model.number="form.freshHours" type="number" min="0.5" max="336" step="0.5" class="input" required />
        </div>
        <div class="sm:col-span-2">
          <label for="b-temp" class="label">Temperature</label>
          <select id="b-temp" v-model="form.temp" class="input">
            <option v-for="(t, k) in TEMPS" :key="k" :value="k">{{ t.label }}</option>
            <option value="custom">Other…</option>
          </select>
        </div>
        <template v-if="form.temp === 'custom'">
          <div>
            <label for="b-tmin" class="label">Coldest allowed (°C)</label>
            <input id="b-tmin" v-model.number="form.customMin" type="number" min="-60" max="30" class="input" required />
          </div>
          <div>
            <label for="b-tmax" class="label">Warmest allowed (°C)</label>
            <input id="b-tmax" v-model.number="form.customMax" type="number" min="-60" max="30" class="input" required />
          </div>
        </template>
        <div>
          <label for="b-partner" class="label">Customer</label>
          <input id="b-partner" v-model.trim="form.partnerId" class="input" required maxlength="100" />
        </div>
        <div>
          <label for="b-ref" class="label">Order number</label>
          <div class="flex gap-1">
            <input id="b-ref" v-model.trim="form.shipmentRef" class="input" required maxlength="100" />
            <button type="button" class="btn btn-secondary" aria-label="New order number" @click="form.shipmentRef = newRef()">
              New
            </button>
          </div>
        </div>
      </div>
      <button type="submit" class="btn btn-primary w-full sm:w-auto" :disabled="submitting || hubsLoading">
        {{ submitting ? "Booking…" : "Book" }}
      </button>
    </form>

    <div class="card space-y-3" aria-live="polite">
      <h2 class="card-title">Result</h2>
      <p v-if="submitting" class="text-sm text-slate-500">Looking for space…</p>
      <p v-else-if="!result && !error" class="text-sm text-slate-500">
        After you press Book, you will see here which truck takes your pallets.
      </p>

      <template v-if="result">
        <p v-if="replayed" class="rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-900">
          <span class="font-semibold">This order was already booked.</span> Nothing was booked a second time. This is the
          booking you already have:
        </p>
        <p v-else class="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900">
          <span class="font-semibold">✔ Booked.</span> All {{ result.body.pallets }} pallets of order
          {{ result.body.shipmentRef }} have a place, {{ hubName(result.sent.originHubId) }} →
          {{ hubName(result.sent.destinationHubId) }}.
        </p>
        <p v-if="trucksUsed > 1" class="text-sm text-slate-700">
          No single truck had enough room, so the order is shared by {{ trucksUsed }} trucks.
        </p>
        <table class="min-w-full divide-y divide-slate-200">
          <thead>
            <tr>
              <th scope="col" class="th">Truck</th>
              <th scope="col" class="th">Section</th>
              <th scope="col" class="th text-right">Pallets</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-slate-100">
            <tr v-for="a in result.body.allocations" :key="a.zoneId">
              <td class="td font-medium">{{ a.truckCode }}</td>
              <td class="td">{{ sectionOf(a.zoneId) }}</td>
              <td class="td text-right tabular-nums">{{ a.pallets }}</td>
            </tr>
          </tbody>
        </table>
        <p v-if="!replayed" class="text-xs text-slate-500">
          Pressing Book again with the same details is safe: the order is not booked twice.
        </p>
        <TechDetails :items="{ status: result.status, shipmentId: result.body.shipmentId, 'Idempotency-Key': result.key }" />
      </template>

      <template v-if="error">
        <ErrorBox :error="error.err" title="Not booked" />
        <p v-if="error.err.code === 'INSUFFICIENT_CAPACITY'" class="text-sm text-slate-700">
          You asked for {{ plural(Number(error.err.details?.requested), "pallet") }};
          {{ Number(error.err.details?.available) }} can be booked now. Try fewer pallets, or try again later.
        </p>
        <p v-else-if="error.err.code === 'ARRIVES_TOO_LATE'" class="text-sm text-slate-700">
          Your cargo stays fresh for {{ duration(error.sent.spoilageWindowMinutes) }}. {{
            Number(error.err.details?.available) === 0
              ? "No truck on this route arrives in that time."
              : `Trucks that arrive in that time have room for ${plural(Number(error.err.details?.available), "pallet")}, and you need ${Number(error.err.details?.requested)}.`
          }}
        </p>
      </template>
    </div>
  </section>
</template>
