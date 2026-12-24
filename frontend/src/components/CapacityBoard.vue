<script setup lang="ts">
import { computed } from "vue";
import { useApi } from "../composables/useApi";
import { usePolling } from "../composables/usePolling";
import type { TruckAllocation, Zone } from "../types";
import { kindWords, plural, tempRange } from "../utils/words";
import AsyncState from "./AsyncState.vue";
import StatusBadge from "./StatusBadge.vue";

const api = useApi();
const zones = usePolling(async () => (await api.get<{ zones: Zone[] }>("/admin/zones")).body.zones);
const loads = usePolling(
  async () => (await api.get<{ allocations: TruckAllocation[] }>("/admin/allocations")).body.allocations,
);

const loadsByTruck = computed(() => {
  const m = new Map<number, TruckAllocation[]>();
  for (const a of loads.data.value ?? []) {
    const list = m.get(a.truckId) ?? [];
    list.push(a);
    m.set(a.truckId, list);
  }
  return m;
});

const trucks = computed(() => {
  const byTruck = new Map<number, { id: number; code: string; status: string; route: string; inTransit: boolean; zones: Zone[] }>();
  for (const z of zones.data.value ?? []) {
    let t = byTruck.get(z.truckId);
    if (!t) {
      t = {
        id: z.truckId,
        code: z.truckCode,
        status: z.truckStatus,
        route: `${z.originName} → ${z.destinationName}`,
        inTransit: z.currentHubId === null,
        zones: [],
      };
      byTruck.set(z.truckId, t);
    }
    t.zones.push(z);
  }
  return [...byTruck.values()].map((t) => ({
    ...t,
    full: t.zones.every((z) => z.free <= 0),
    load: loadsByTruck.value.get(t.id) ?? [],
  }));
});

const sectionOf = (zs: Zone[], id: number) => kindWords(zs.find((z) => z.zoneId === id)?.kind ?? "");

const pct = (z: Zone) => (z.capacity > 0 ? Math.round((z.reserved / z.capacity) * 100) : 0);
const barColor = (z: Zone) => (z.reserved > z.capacity ? "bg-red-600" : pct(z) >= 100 ? "bg-amber-500" : "bg-sky-600");
</script>

<template>
  <section aria-labelledby="capacity-title" class="space-y-3">
    <div class="flex items-baseline justify-between">
      <h2 id="capacity-title" class="card-title">Trucks and free space</h2>
      <p class="text-xs text-slate-500" aria-live="off">
        <template v-if="zones.lastUpdated.value">Updated {{ zones.lastUpdated.value.toLocaleTimeString() }}</template>
      </p>
    </div>

    <p class="text-sm text-slate-600">
      Each card is one truck. The bar shows how much of its space is booked, counted in pallets.
    </p>

    <AsyncState
      :loading="zones.loading.value"
      :error="zones.error.value"
      :has-data="zones.data.value !== null"
      :empty="trucks.length === 0"
      empty-text="No trucks found."
    >
      <ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <li v-for="t in trucks" :key="t.id" class="card">
          <div class="flex items-start justify-between gap-2">
            <div>
              <h3 class="font-semibold text-slate-800">{{ t.code }}</h3>
              <p class="text-xs text-slate-500">
                {{ t.route }}<span v-if="t.inTransit"> · on the road</span>
              </p>
            </div>
            <div class="flex shrink-0 flex-col items-end gap-1">
              <StatusBadge :status="t.status" />
              <span
                v-if="t.full"
                class="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-semibold text-amber-900"
              >Full</span>
            </div>
          </div>
          <ul class="mt-3 space-y-3">
            <li v-for="z in t.zones" :key="z.zoneId">
              <div class="flex justify-between text-xs">
                <span class="font-medium text-slate-700">
                  {{ kindWords(z.kind) }} ({{ tempRange(z.tempMin, z.tempMax) }})
                </span>
                <span class="tabular-nums text-slate-600">{{ z.reserved }} of {{ z.capacity }} booked</span>
              </div>
              <div
                class="mt-1 h-2 overflow-hidden rounded bg-slate-100"
                role="meter"
                :aria-label="`${t.code} ${kindWords(z.kind)}: pallets booked`"
                :aria-valuenow="z.reserved"
                aria-valuemin="0"
                :aria-valuemax="z.capacity"
              >
                <div class="h-full rounded" :class="barColor(z)" :style="{ width: `${Math.min(100, pct(z))}%` }" />
              </div>
              <p class="mt-0.5 text-xs" :class="z.free <= 0 ? 'font-medium text-amber-800' : 'text-slate-500'">
                {{ z.free <= 0 ? "Full" : `${plural(z.free, "pallet")} free` }}
              </p>
            </li>
          </ul>
          <details class="mt-3 border-t border-slate-100 pt-2 text-xs">
            <summary class="cursor-pointer rounded font-medium text-sky-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
              On board: {{ plural(t.load.length, "shipment") }}
            </summary>
            <p v-if="loads.error.value" class="mt-2 text-red-700">Could not load shipment list.</p>
            <p v-else-if="t.load.length === 0" class="mt-2 text-slate-500">Nothing loaded on this truck.</p>
            <table v-else class="mt-2 w-full">
              <thead>
                <tr class="text-left text-slate-500">
                  <th scope="col" class="py-1 pr-2 font-medium">Customer / order</th>
                  <th scope="col" class="py-1 pr-2 font-medium">Section</th>
                  <th scope="col" class="py-1 text-right font-medium">Pallets</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="a in t.load" :key="a.allocationId" class="border-t border-slate-100 align-top">
                  <td class="py-1 pr-2 break-all">
                    <span class="font-medium text-slate-700">{{ a.partnerId }}</span> / {{ a.shipmentRef }}
                    <span v-if="a.shipmentStatus !== 'BOOKED'" class="ml-1"><StatusBadge :status="a.shipmentStatus" /></span>
                    <span v-if="a.pallets !== a.shipmentPallets" class="block text-slate-500">
                      part of {{ a.shipmentPallets }} pallets, split over several trucks
                    </span>
                  </td>
                  <td class="py-1 pr-2">{{ sectionOf(t.zones, a.zoneId) }}</td>
                  <td class="py-1 text-right tabular-nums">{{ a.pallets }}</td>
                </tr>
              </tbody>
            </table>
          </details>
        </li>
      </ul>
    </AsyncState>
  </section>
</template>
