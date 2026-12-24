<script setup lang="ts">
import { computed, ref } from "vue";
import { tr } from "../composables/useLang";
import type { Zone } from "../types";
import { takesBookings } from "../utils/truck";
import { cityWords, kindWords, palletWords, tempRange } from "../utils/words";

// "How much space is free from A to B?"
const props = defineProps<{ zones: Zone[] }>();

const cities = computed(() => {
  const m = new Map<number, string>();
  for (const z of props.zones) {
    m.set(z.originHubId, z.originName);
    m.set(z.destinationHubId, z.destinationName);
  }
  return [...m].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
});
const cityName = (id: number) => cityWords(cities.value.find((c) => c.id === id)?.name ?? "");

const from = ref<number | null>(null);
const to = ref<number | null>(null);
const searched = ref<{ from: number; to: number } | null>(null);
// Many zones must not push the truck list down: show a few, the rest on request.
const FEW = 6;
const showAll = ref(false);
function search() {
  if (from.value !== null && to.value !== null) searched.value = { from: from.value, to: to.value };
  showAll.value = false;
}

// Computed from the polled list, so the answer stays correct after a booking.
const onRoute = computed(() =>
  props.zones.filter(
    (z) => z.truckStatus !== "STANDBY" && z.originHubId === searched.value?.from && z.destinationHubId === searched.value?.to,
  ),
);
const withSpace = computed(() => onRoute.value.filter((z) => takesBookings(z) && z.free > 0).sort((a, b) => b.free - a.free));
const shown = computed(() => (showAll.value ? withSpace.value : withSpace.value.slice(0, FEW)));
const freeOf = (zs: Zone[]) => zs.reduce((s, z) => s + z.free, 0);
const truckCount = computed(() => new Set(withSpace.value.map((z) => z.truckId)).size);
const kinds = computed(() =>
  ["CHILLED", "FROZEN"]
    .map((kind) => ({ kind, free: freeOf(withSpace.value.filter((z) => z.kind === kind)) }))
    .filter((k) => k.free > 0)
    .map((k) => tr(`${kindWords(k.kind)} ${k.free}`, `${kindWords(k.kind)} ${k.free}টি`))
    .join(", "),
);
</script>

<template>
  <div class="card !p-3">
    <div class="mb-2 flex flex-wrap items-baseline gap-x-3">
      <h2 class="card-title">{{ tr("Find free space", "খালি জায়গা খুঁজুন") }}</h2>
      <p class="text-xs text-slate-500">
        {{ tr("Choose two cities to see which trucks still have room.", "দুটি শহর বাছুন, কোন ট্রাকে কত জায়গা আছে দেখাবে।") }}
      </p>
    </div>
    <form class="grid grid-cols-[1fr_auto_1fr_auto] items-center gap-2 sm:max-w-xl" @submit.prevent="search">
      <select v-model.number="from" class="input" required :aria-label="tr('From', 'কোথা থেকে')">
        <option :value="null" disabled>{{ tr("From", "কোথা থেকে") }}</option>
        <option v-for="c in cities" :key="c.id" :value="c.id" :disabled="c.id === to">{{ cityWords(c.name) }}</option>
      </select>
      <span class="text-slate-400" aria-hidden="true">→</span>
      <select v-model.number="to" class="input" required :aria-label="tr('To', 'কোথায়')">
        <option :value="null" disabled>{{ tr("To", "কোথায়") }}</option>
        <option v-for="c in cities" :key="c.id" :value="c.id" :disabled="c.id === from">{{ cityWords(c.name) }}</option>
      </select>
      <button type="submit" class="btn btn-primary" :disabled="from === null || to === null">
        {{ tr("Search", "খুঁজুন") }}
      </button>
    </form>

    <div v-if="searched" aria-live="polite" class="mt-2 text-sm">
      <template v-if="withSpace.length">
        <p class="text-slate-600">
          {{ cityName(searched.from) }} → {{ cityName(searched.to) }}:
          <strong class="text-base text-sky-800">{{ tr(`${palletWords(freeOf(withSpace))} free`, `${palletWords(freeOf(withSpace))} খালি`) }}</strong>
          {{
            tr(
              `in ${withSpace.length} ${withSpace.length === 1 ? "zone" : "zones"} on ${truckCount} ${truckCount === 1 ? "truck" : "trucks"} (${kinds})`,
              `· ${truckCount}টি ট্রাকের ${withSpace.length}টি জোনে (${kinds})`,
            )
          }}
        </p>
        <ul class="mt-1.5 flex flex-wrap gap-1.5">
          <li
            v-for="z in shown"
            :key="z.zoneId"
            class="rounded-md bg-slate-100 px-2 py-0.5 text-xs text-slate-700"
          >
            <strong>{{ z.truckCode }}</strong> · {{ kindWords(z.kind) }}, {{ tempRange(z.tempMin, z.tempMax) }} ·
            <strong class="tabular-nums">{{ tr(`${z.free} of ${z.capacity} free`, `${z.capacity}টির ${z.free}টি খালি`) }}</strong>
          </li>
          <li v-if="withSpace.length > FEW">
            <button type="button" class="px-1 py-0.5 text-xs font-medium text-sky-700 hover:underline" :aria-expanded="showAll" @click="showAll = !showAll">
              {{ showAll ? tr("Show less", "কম দেখান") : tr(`+${withSpace.length - FEW} more`, `আরও ${withSpace.length - FEW}টি`) }}
            </button>
          </li>
        </ul>
      </template>
      <p v-else class="text-amber-800">
        {{
          onRoute.length
            ? tr("No free space now: these trucks are full, on the road or out of service.", "এখন খালি জায়গা নেই: ট্রাকগুলো ভর্তি, পথে বা নষ্ট।")
            : tr("No truck runs on this route.", "এই পথে কোনো ট্রাক চলে না।")
        }}
      </p>
    </div>
  </div>
</template>
