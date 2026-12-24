<script setup lang="ts">
import { reactive, ref } from "vue";
import { toApiError, useApi, type ApiError } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { newKey } from "../utils/id";
import { duration, plural, reasonWords } from "../utils/words";
import type {
  AlertStormResult,
  BookingResponse,
  DualApproveResult,
  FlashSurgeResult,
  Incident,
  IncidentDetail,
  Plan,
  RetryStormResult,
  Zone,
} from "../types";
import ErrorBox from "./ErrorBox.vue";
import type { TabId } from "./TabNav.vue";

const emit = defineEmits<{ open: [tab: TabId] }>();
const api = useApi();
const { operator } = useOperator();

// Every line is computed from what the backend answered; `ok` is false when the answer is
// not the expected one, so a broken guarantee shows up as ✘ and never as a fixed text.
type Line = { ok: boolean; text: string };
type Id = "surge" | "duplicates" | "rescue" | "race";
type Card = { id: Id; title: string; problem: string; expect: string; button: string; tab: TabId; link: string };

const CARDS: Card[] = [
  {
    id: "surge",
    title: "1. Everyone books at the same time",
    problem: "50 warehouses try to book the last 10 places on one truck, in the same second.",
    expect: "Exactly 10 get a place and 40 are told it is full. A big order is booked completely or not at all.",
    button: "Run the rush",
    tab: "capacity",
    link: "See the trucks",
  },
  {
    id: "duplicates",
    title: "2. The same message arrives many times",
    problem: "A customer's computer sends the same order 20 times, and a truck sensor repeats its alarm 40 times.",
    expect: "One booking and one emergency. The copies are recognised and ignored.",
    button: "Send the copies",
    tab: "incidents",
    link: "See the emergency",
  },
  {
    id: "rescue",
    title: "3. A truck's cooling fails",
    problem: "Vaccines are on a truck that is getting warm. Which other truck can save them in time?",
    expect: "Bad advice from an AI is blocked. A safe truck is suggested, and a person makes the decision.",
    button: "Break the cooling",
    tab: "incidents",
    link: "See the emergency",
  },
  {
    id: "race",
    title: "4. Two managers decide at once",
    problem: "Two managers approve two different rescue trucks for the same cargo, in the same second.",
    expect: "Only one decision counts, so only one truck is sent. Both attempts are written in the history.",
    button: "Let both approve",
    tab: "audit",
    link: "See the history",
  },
];

const running = ref<Id | null>(null);
const lines = reactive<Partial<Record<Id, Line[]>>>({});
const errors = reactive<Partial<Record<Id, ApiError>>>({});
const safePlan = ref<{ incident: IncidentDetail; plan: Plan; truck: string } | null>(null);

const zones = async () => (await api.get<{ zones: Zone[] }>("/admin/zones")).body.zones;

async function surge(): Promise<Line[]> {
  const r = (await api.post<FlashSurgeResult>("/demo/flash-surge", { count: 50, pallets: 1 })).body;

  // Split shipment: 20 pallets do not fit on one Dhaka -> Chattogram truck. Sent twice (two
  // different orders); the second one does not fit any more.
  const before = await zones();
  const route = before.find((z) => z.originCode === "DHK" && z.destinationCode === "CTG")!;
  const used = async () => (await zones()).reduce((s, z) => s + z.reserved, 0);
  const order = (ref: string) =>
    api.post<BookingResponse>(
      "/bookings",
      {
        partnerId: "demo-split", shipmentRef: ref, pallets: 20, reqTempMin: 2, reqTempMax: 8,
        spoilageWindowMinutes: 600, originHubId: route.originHubId, destinationHubId: route.destinationHubId,
      },
      { idempotencyKey: newKey("split") },
    );
  const first = (await order("BIG-1")).body.allocations;
  const usedBefore = await used();
  let refused = false;
  try {
    await order("BIG-2");
  } catch (err) {
    if (toApiError(err).code !== "INSUFFICIENT_CAPACITY") throw err;
    refused = true;
  }
  const untouched = (await used()) === usedBefore;

  return [
    {
      ok: r.succeeded === 10 && r.rejected === 40,
      text: `${r.succeeded} booked, ${r.rejected} told "full".`,
    },
    {
      ok: !r.oversold,
      text: r.oversold
        ? "The truck was overbooked!"
        : `The truck holds ${r.zone.capacity} pallets and has ${r.zone.reservedAfter}. Not overbooked.`,
    },
    {
      ok: first.reduce((s, a) => s + a.pallets, 0) === 20,
      text: `A 20-pallet order was shared: ${first.map((a) => `${a.pallets} on ${a.truckCode}`).join(", ")}.`,
    },
    {
      ok: refused && untouched,
      text:
        refused && untouched
          ? "A second 20-pallet order did not fit, so none of it was booked. Nothing is left half-booked."
          : "A second 20-pallet order was partly booked!",
    },
  ];
}

async function duplicates(): Promise<Line[]> {
  const b = (await api.post<RetryStormResult>("/demo/retry-storm", { count: 20 })).body;
  const a = (await api.post<AlertStormResult>("/demo/alert-storm", { count: 20 })).body;
  return [
    {
      ok: b.bookingsCreated === 1 && b.replays === 19,
      text: `The same order came ${b.requests} times: ${plural(b.bookingsCreated, "booking")} made, ${plural(b.replays, "copy", "copies")} ignored.`,
    },
    {
      ok: a.sameAlert.stored === 1 && a.sameAlert.replayed === 19,
      text: `The same alarm came ${a.sameAlert.sent} times: ${a.sameAlert.stored} accepted, ${plural(a.sameAlert.replayed, "copy", "copies")} ignored.`,
    },
    {
      ok: a.differentAlerts.stored === a.differentAlerts.sent && a.openIncidentsAfter === 1,
      text: `Then ${a.differentAlerts.sent} new alarms came from the same truck. The team still sees ${plural(a.openIncidentsAfter, "emergency", "emergencies")}, not ${a.differentAlerts.sent + 1}.`,
    },
  ];
}

async function rescue(): Promise<Line[]> {
  const sick = (await zones()).find((z) => z.truckCode === "T-B-SICK")!;
  const alert = await api.post<{ createdIncidentIds: number[] }>("/alerts", {
    eventId: newKey("demo-alert"), truckId: sick.truckId, type: "COOLING_FAILURE",
  });
  const id = alert.body.createdIncidentIds[0]!;
  await api.post(`/incidents/${id}/propose?planner=unsafe-ai`);
  await api.post(`/incidents/${id}/propose?planner=local`);
  const inc = (await api.get<IncidentDetail>(`/incidents/${id}`)).body;
  const fleet = await zones();
  const truckOf = (p: Plan) => fleet.find((z) => z.zoneId === p.moves[0]?.toZoneId)?.truckCode ?? "?";

  const ai = inc.plans.filter((p) => p.validation.planner === "unsafe-ai");
  const safe = inc.plans.find((p) => p.status === "PROPOSED");
  if (safe) safePlan.value = { incident: inc, plan: safe, truck: truckOf(safe) };
  return [
    {
      ok: true,
      text: `Truck ${inc.truckCode} lost its cooling with ${inc.pallets} pallets on board. They spoil in ${duration(inc.minutesRemaining)}.`,
    },
    ...ai.map((p) => ({
      ok: p.status === "REJECTED",
      text: `A careless AI said "use ${truckOf(p)}". ${p.status === "REJECTED" ? "Blocked" : "NOT blocked"}: ${reasonWords(p.validation.reasons[0] ?? "")}`,
    })),
    {
      ok: !!safe,
      text: safe
        ? `The planner found a safe truck: ${truckOf(safe)}. Right temperature, enough space, arrives in time.`
        : "No safe truck was found.",
    },
  ];
}

async function race(): Promise<Line[]> {
  const list = (await api.get<{ incidents: Incident[] }>("/incidents")).body.incidents;
  const inc = list.find((i) => i.truckCode === "T-C-SICK")!;
  const r = (await api.post<DualApproveResult>("/demo/dual-approve", { incidentId: inc.id })).body;
  const after = (await api.get<IncidentDetail>(`/incidents/${inc.id}`)).body;
  const winners = r.attempts.filter((a) => a.status === 200);
  const losers = r.attempts.filter((a) => a.status === 409);
  const approved = after.plans.filter((p) => p.status === "APPROVED").length;
  return [
    {
      ok: winners.length === 1 && losers.length === 1,
      text: `${winners.map((a) => a.operator).join(", ") || "Nobody"} was first and got the approval. ${losers.map((a) => a.operator).join(", ") || "Nobody"} was told that the decision was already made.`,
    },
    { ok: approved === 1, text: `${plural(approved, "rescue truck")} sent for this cargo.` },
    {
      ok: r.auditRows.some((x) => x.outcome === "SUCCESS") && r.auditRows.some((x) => x.outcome === "REJECTED_CONFLICT"),
      text: `Both attempts are in the history (${plural(r.auditRows.length, "new line")}).`,
    },
  ];
}

const RUN: Record<Id, () => Promise<Line[]>> = { surge, duplicates, rescue, race };

async function run(id: Id) {
  running.value = id;
  safePlan.value = null;
  for (const c of CARDS) {
    // The reset below wipes what the earlier results describe.
    delete lines[c.id];
    delete errors[c.id];
  }
  try {
    await api.post("/demo/reset");
    lines[id] = await RUN[id]();
  } catch (err) {
    errors[id] = toApiError(err);
  } finally {
    running.value = null;
  }
}

async function approveSafePlan() {
  const { incident, plan, truck } = safePlan.value!;
  running.value = "rescue";
  try {
    await api.post(
      `/incidents/${incident.id}/plans/${plan.id}/approve`,
      { expectedVersion: incident.version },
      { idempotencyKey: newKey("approve") },
    );
    lines.rescue!.push({
      ok: true,
      text: `${operator.value.trim()} approved. The ${incident.pallets} pallets now have a place on ${truck}. The cargo is rescued.`,
    });
    safePlan.value = null;
  } catch (err) {
    errors.rescue = toApiError(err);
  } finally {
    running.value = null;
  }
}
</script>

<template>
  <section aria-labelledby="start-title" class="space-y-4">
    <div>
      <h2 id="start-title" class="text-lg font-semibold text-slate-800">What can go wrong, and what Frostlane does about it</h2>
      <p class="mt-1 max-w-3xl text-sm text-slate-600">
        Customers book space for cold cargo such as vaccines and seafood. Pick a problem below and press its button to
        watch it being handled. Each button first
        <span class="font-medium">clears earlier demo bookings and starts fresh</span>, so you can press them in any order
        and as often as you like.
      </p>
    </div>

    <ul class="grid gap-4 lg:grid-cols-2">
      <li v-for="c in CARDS" :key="c.id" class="card flex flex-col gap-3">
        <h3 class="font-semibold text-slate-800">{{ c.title }}</h3>
        <p class="text-sm text-slate-700">{{ c.problem }}</p>
        <p class="text-sm text-slate-600"><span class="font-medium">What should happen:</span> {{ c.expect }}</p>
        <div>
          <button type="button" class="btn btn-primary" :disabled="running !== null" @click="run(c.id)">
            {{ running === c.id ? "Working…" : lines[c.id] ? "Run again" : c.button }}
          </button>
        </div>

        <div aria-live="polite" class="space-y-3">
          <ErrorBox v-if="errors[c.id]" :error="errors[c.id]!" title="The demo could not finish" />
          <div v-if="lines[c.id]" class="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
            <p class="text-sm font-semibold text-slate-800">What happened</p>
            <ul class="space-y-1.5 text-sm">
              <li v-for="(l, i) in lines[c.id]" :key="i" class="flex gap-2">
                <span aria-hidden="true" :class="l.ok ? 'text-emerald-700' : 'text-red-700'">{{ l.ok ? "✔" : "✘" }}</span>
                <span :class="l.ok ? 'text-slate-800' : 'font-medium text-red-700'">
                  <span v-if="!l.ok" class="sr-only">Problem: </span>{{ l.text }}
                </span>
              </li>
            </ul>
            <template v-if="c.id === 'rescue' && safePlan">
              <p class="text-sm font-medium text-slate-800">Nothing has moved yet. Your decision:</p>
              <button type="button" class="btn btn-primary" :disabled="running !== null || !operator.trim()" @click="approveSafePlan">
                Approve and move the cargo to {{ safePlan.truck }}
              </button>
              <p v-if="!operator.trim()" class="text-xs text-amber-800">Write your name at the top of the page first.</p>
            </template>
            <button
              type="button"
              class="block rounded text-sm font-medium text-sky-700 underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500"
              @click="emit('open', c.tab)"
            >
              {{ c.link }}
            </button>
          </div>
        </div>
      </li>
    </ul>
  </section>
</template>
