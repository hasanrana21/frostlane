<script setup lang="ts">
import { tr, type Text } from "../composables/useLang";
import { computed, reactive, ref } from "vue";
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
type Line = { ok: boolean; text: Text };
type Id = "surge" | "duplicates" | "rescue" | "race";
type Card = { id: Id; title: string; problem: string; expect: string; button: string; tab: TabId; link: string };

const cards = computed<Card[]>(() => [
  {
    id: "surge",
    title: tr("1. Everyone books at the same time", "1. সবাই একসঙ্গে বুক করে"),
    problem: tr("50 warehouses try to book the last 10 places on one truck, in the same second.", "50টি গুদাম একই সেকেন্ডে এক ট্রাকের শেষ 10টি জায়গা বুক করতে চায়।"),
    expect: tr("Exactly 10 get a place and 40 are told it is full. A big order is booked completely or not at all.", "ঠিক 10টি জায়গা পাবে, 40টিকে বলা হবে ভর্তি। বড় অর্ডার হয় পুরোটা বুক হবে, নয়তো একটুও না।"),
    button: tr("Run the rush", "ভিড় শুরু করুন"),
    tab: "capacity",
    link: tr("See the trucks", "ট্রাকগুলো দেখুন"),
  },
  {
    id: "duplicates",
    title: tr("2. The same message arrives many times", "2. একই বার্তা বারবার আসে"),
    problem: tr("A customer's computer sends the same order 20 times, and a truck sensor repeats its alarm 40 times.", "গ্রাহকের কম্পিউটার একই অর্ডার 20 বার পাঠায়, আর ট্রাকের সেন্সর 40 বার সতর্ক করে।"),
    expect: tr("One booking and one emergency. The copies are recognised and ignored.", "একটি বুকিং আর একটি জরুরি সমস্যা। কপিগুলো চিনে বাদ দেওয়া হবে।"),
    button: tr("Send the copies", "কপিগুলো পাঠান"),
    tab: "incidents",
    link: tr("See the emergency", "জরুরি সমস্যাটি দেখুন"),
  },
  {
    id: "rescue",
    title: tr("3. A truck's cooling fails", "3. ট্রাকের কুলিং নষ্ট হয়"),
    problem: tr("Vaccines are on a truck that is getting warm. Which other truck can save them in time?", "একটি ট্রাকে টিকা আছে, আর ট্রাকটি গরম হয়ে যাচ্ছে। কোন ট্রাক সময়মতো সেগুলো বাঁচাতে পারবে?"),
    expect: tr("Bad advice from an AI is blocked. A safe truck is suggested, and a person makes the decision.", "AI-এর খারাপ পরামর্শ আটকে যাবে। একটি নিরাপদ ট্রাকের প্রস্তাব আসবে, আর সিদ্ধান্ত নেবেন একজন মানুষ।"),
    button: tr("Break the cooling", "কুলিং নষ্ট করুন"),
    tab: "incidents",
    link: tr("See the emergency", "জরুরি সমস্যাটি দেখুন"),
  },
  {
    id: "race",
    title: tr("4. Two managers decide at once", "4. দুই ম্যানেজার একসঙ্গে সিদ্ধান্ত নেন"),
    problem: tr("Two managers approve two different rescue trucks for the same cargo, in the same second.", "দুই ম্যানেজার একই সেকেন্ডে একই মালের জন্য দুটি আলাদা ট্রাক অনুমোদন দেন।"),
    expect: tr("Only one decision counts, so only one truck is sent. Both attempts are written in the history.", "শুধু একটি সিদ্ধান্ত গণ্য হবে, তাই একটি ট্রাকই যাবে। দুজনের চেষ্টাই ইতিহাসে লেখা থাকবে।"),
    button: tr("Let both approve", "দুজনকেই অনুমোদন দিতে দিন"),
    tab: "audit",
    link: tr("See the history", "ইতিহাস দেখুন"),
  },
]);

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
      text: () => tr(`${r.succeeded} booked, ${r.rejected} told "full".`, `${r.succeeded}টি জায়গা পেয়েছে, ${r.rejected}টিকে "ভর্তি" বলা হয়েছে।`),
    },
    {
      ok: !r.oversold,
      text: () =>
        r.oversold
          ? tr("The truck was overbooked!", "ট্রাকে জায়গার বেশি বুকিং হয়েছে!")
          : tr(
              `The truck holds ${r.zone.capacity} pallets and has ${r.zone.reservedAfter}. Not overbooked.`,
              `ট্রাকে জায়গা ${r.zone.capacity}টি প্যালেটের, বুক হয়েছে ${r.zone.reservedAfter}টি। জায়গার বেশি বুকিং হয়নি।`,
            ),
    },
    {
      ok: first.reduce((s, a) => s + a.pallets, 0) === 20,
      text: () =>
        tr(
          `A 20-pallet order was shared: ${first.map((a) => `${a.pallets} on ${a.truckCode}`).join(", ")}.`,
          `20 প্যালেটের একটি অর্ডার ভাগ হয়েছে: ${first.map((a) => `${a.truckCode}-এ ${a.pallets}টি`).join(", ")}।`,
        ),
    },
    {
      ok: refused && untouched,
      text: () => refused && untouched ? tr("A second 20-pallet order did not fit, so none of it was booked. Nothing is left half-booked.", "20 প্যালেটের আরেকটি অর্ডারের জায়গা হয়নি, তাই তার কিছুই বুক হয়নি। অর্ধেক বুকিং পড়ে নেই।")
          : tr("A second 20-pallet order was partly booked!", "20 প্যালেটের দ্বিতীয় অর্ডারটি আংশিক বুক হয়েছে!"),
    },
  ];
}

async function duplicates(): Promise<Line[]> {
  const b = (await api.post<RetryStormResult>("/demo/retry-storm", { count: 20 })).body;
  const a = (await api.post<AlertStormResult>("/demo/alert-storm", { count: 20 })).body;
  return [
    {
      ok: b.bookingsCreated === 1 && b.replays === 19,
      text: () =>
        tr(
          `The same order came ${b.requests} times: ${plural(b.bookingsCreated, "booking")} made, ${plural(b.replays, "copy", "copies")} ignored.`,
          `একই অর্ডার ${b.requests} বার এসেছে: বুকিং হয়েছে ${b.bookingsCreated}টি, ${b.replays}টি কপি বাদ গেছে।`,
        ),
    },
    {
      ok: a.sameAlert.stored === 1 && a.sameAlert.replayed === 19,
      text: () =>
        tr(
          `The same alarm came ${a.sameAlert.sent} times: ${a.sameAlert.stored} accepted, ${plural(a.sameAlert.replayed, "copy", "copies")} ignored.`,
          `একই সতর্কবার্তা ${a.sameAlert.sent} বার এসেছে: ${a.sameAlert.stored}টি নেওয়া হয়েছে, ${a.sameAlert.replayed}টি কপি বাদ গেছে।`,
        ),
    },
    {
      ok: a.differentAlerts.stored === a.differentAlerts.sent && a.openIncidentsAfter === 1,
      text: () =>
        tr(
          `Then ${a.differentAlerts.sent} new alarms came from the same truck. The team still sees ${plural(a.openIncidentsAfter, "emergency", "emergencies")}, not ${a.differentAlerts.sent + 1}.`,
          `তারপর একই ট্রাক থেকে ${a.differentAlerts.sent}টি নতুন সতর্কবার্তা এসেছে। দল তবু ${a.openIncidentsAfter}টি জরুরি সমস্যাই দেখছে, ${a.differentAlerts.sent + 1}টি নয়।`,
        ),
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
      text: () =>
        tr(
          `Truck ${inc.truckCode} lost its cooling with ${inc.pallets} pallets on board. They spoil in ${duration(inc.minutesRemaining)}.`,
          `${inc.truckCode} ট্রাকের কুলিং নষ্ট হয়েছে, ভেতরে ${inc.pallets}টি প্যালেট। ${duration(inc.minutesRemaining)} পরে মাল নষ্ট হবে।`,
        ),
    },
    ...ai.map((p) => ({
      ok: p.status === "REJECTED",
      text: () => {
        const why = reasonWords(p.validation.reasons[0] ?? "");
        const blocked = p.status === "REJECTED";
        return tr(
          `A careless AI said "use ${truckOf(p)}". ${blocked ? "Blocked" : "NOT blocked"}: ${why}`,
          `অসতর্ক AI বলেছে "${truckOf(p)} নিন"। ${blocked ? "আটকানো হয়েছে" : "আটকানো হয়নি"}: ${why}`,
        );
      },
    })),
    {
      ok: !!safe,
      text: () =>
        safe
          ? tr(
              `The planner found a safe truck: ${truckOf(safe)}. Right destination and temperature, enough space, delivers in time.`,
              `নিরাপদ ট্রাক পাওয়া গেছে: ${truckOf(safe)}। গন্তব্য ও তাপমাত্রা ঠিক, যথেষ্ট জায়গা আছে, সময়মতো পৌঁছাবে।`,
            )
          : tr("No safe truck was found.", "নিরাপদ ট্রাক পাওয়া যায়নি।"),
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
      text: () => {
        const names = (xs: typeof winners) => xs.map((a) => a.operator).join(", ");
        return tr(
          `${names(winners) || "Nobody"} was first and got the approval. ${names(losers) || "Nobody"} was told that the decision was already made.`,
          `অনুমোদন পেয়েছেন যিনি আগে ছিলেন: ${names(winners) || "কেউ না"}। আগেই সিদ্ধান্ত হয়ে গেছে বলে জানানো হয়েছে: ${names(losers) || "কাউকে না"}।`,
        );
      },
    },
    { ok: approved === 1, text: () => tr(`${plural(approved, "rescue truck")} sent for this cargo.`, `এই মালের জন্য ${approved}টি উদ্ধারের ট্রাক পাঠানো হয়েছে।`) },
    {
      ok: r.auditRows.some((x) => x.outcome === "SUCCESS") && r.auditRows.some((x) => x.outcome === "REJECTED_CONFLICT"),
      text: () => tr(`Both attempts are in the history (${plural(r.auditRows.length, "new line")}).`, `দুজনের চেষ্টাই ইতিহাসে আছে (${r.auditRows.length}টি নতুন লাইন)।`),
    },
  ];
}

const RUN: Record<Id, () => Promise<Line[]>> = { surge, duplicates, rescue, race };

async function run(id: Id) {
  running.value = id;
  safePlan.value = null;
  for (const c of cards.value) {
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
  const who = operator.value.trim();

  try {
    await api.post(
      `/incidents/${incident.id}/plans/${plan.id}/approve`,
      { expectedVersion: incident.version },
      { idempotencyKey: newKey("approve") },
    );
    lines.rescue!.push({
      ok: true,
      text: () =>
        tr(
          `${who} approved. The ${incident.pallets} pallets now have a place on ${truck}. The cargo is rescued.`,
          `${who} অনুমোদন দিয়েছেন। ${incident.pallets}টি প্যালেট এখন ${truck} ট্রাকে জায়গা পেয়েছে। মাল উদ্ধার হয়েছে।`,
        ),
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
      <h2 id="start-title" class="text-lg font-semibold text-slate-800">{{ tr("What can go wrong, and what Frostlane does about it", "কী কী সমস্যা হতে পারে, আর Frostlane তখন কী করে") }}</h2>
      <p class="mt-1 max-w-3xl text-sm text-slate-600">
        {{
          tr(
            "This page is for testing, not for daily work. It creates four difficult situations with demo data, so you can see that the system handles them.",
            "এই পেজ দৈনিক কাজের জন্য নয়, পরীক্ষার জন্য। এখানে ডেমো তথ্য দিয়ে চারটি কঠিন অবস্থা তৈরি করা হয়, যাতে দেখা যায় সিস্টেম সেগুলো সামলাতে পারে।",
          )
        }}
        {{
          tr(
            "Customers book space for cold cargo such as vaccines and seafood. Pick a problem below and press its button to watch it being handled.",
            "গ্রাহকরা টিকা বা মাছের মতো ঠান্ডা মালের জন্য জায়গা বুক করেন। নিচের একটি সমস্যা বেছে বোতাম চাপুন, আর দেখুন কীভাবে সামলানো হয়।",
          )
        }}
        <span class="font-medium">{{
          tr("Each button first clears earlier demo bookings and starts fresh.", "প্রতিটি বোতাম আগের ডেমো বুকিং মুছে নতুন করে শুরু করে।")
        }}</span>
        {{ tr("You can press them in any order, as often as you like.", "যেকোনো ক্রমে, যতবার খুশি চাপতে পারেন।") }}
      </p>
    </div>

    <ul class="grid gap-4 lg:grid-cols-2">
      <li v-for="c in cards" :key="c.id" class="card flex flex-col gap-3">
        <h3 class="font-semibold text-slate-800">{{ c.title }}</h3>
        <p class="text-sm text-slate-700">{{ c.problem }}</p>
        <p class="text-sm text-slate-600"><span class="font-medium">{{ tr("What should happen:", "যা হওয়া উচিত:") }}</span> {{ c.expect }}</p>
        <div>
          <button type="button" class="btn btn-primary" :disabled="running !== null" @click="run(c.id)">
            {{ running === c.id ? tr("Working…", "চলছে…") : lines[c.id] ? tr("Run again", "আবার চালান") : c.button }}
          </button>
        </div>

        <div aria-live="polite" class="space-y-3">
          <ErrorBox v-if="errors[c.id]" :error="errors[c.id]!" :title="tr('The demo could not finish', 'ডেমোটি শেষ করা যায়নি')" />
          <div v-if="lines[c.id]" class="space-y-2 rounded-md border border-slate-200 bg-slate-50 p-3">
            <p class="text-sm font-semibold text-slate-800">{{ tr("What happened", "যা হয়েছে") }}</p>
            <ul class="space-y-1.5 text-sm">
              <li v-for="(l, i) in lines[c.id]" :key="i" class="flex gap-2">
                <span aria-hidden="true" :class="l.ok ? 'text-emerald-700' : 'text-red-700'">{{ l.ok ? "✔" : "✘" }}</span>
                <span :class="l.ok ? 'text-slate-800' : 'font-medium text-red-700'">
                  <span v-if="!l.ok" class="sr-only">{{ tr("Problem:", "সমস্যা:") }} </span>{{ l.text() }}
                </span>
              </li>
            </ul>
            <template v-if="c.id === 'rescue' && safePlan">
              <p class="text-sm font-medium text-slate-800">{{ tr("Nothing has moved yet. Your decision:", "এখনো কিছু সরানো হয়নি। আপনার সিদ্ধান্ত:") }}</p>
              <button type="button" class="btn btn-primary" :disabled="running !== null || !operator.trim()" @click="approveSafePlan">
                {{ tr(`Approve and move the cargo to ${safePlan.truck}`, `অনুমোদন দিন ও মাল ${safePlan.truck} ট্রাকে সরান`) }}
              </button>
              <p v-if="!operator.trim()" class="text-xs text-amber-800">{{ tr("Write your name at the top of the page first.", "আগে পেজের উপরে আপনার নাম লিখুন।") }}</p>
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
