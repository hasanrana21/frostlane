<script setup lang="ts">
import { tr, type Text } from "../composables/useLang";
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import { actorWords, alertWords, cityWords, duration, kindWords, palletWords, plural, reasonWords, tempRange } from "../utils/words";
import type { DualApproveResult, IncidentDetail, Plan, Zone } from "../types";
import AsyncState from "./AsyncState.vue";
import ErrorBox from "./ErrorBox.vue";
import StatusBadge from "./StatusBadge.vue";
import TechDetails from "./TechDetails.vue";

const props = defineProps<{ incidentId: number; zones: Zone[] }>();
const emit = defineEmits<{ changed: [] }>();

const api = useApi();
const { operator } = useOperator();
const hasOperator = computed(() => operator.value.trim().length > 0);

const detail = usePolling(async () => (await api.get<IncidentDetail>(`/incidents/${props.incidentId}`)).body);
const inc = computed(() => detail.data.value);
const closed = computed(() => inc.value?.status === "RESOLVED" || inc.value?.status === "DISMISSED");
const proposedCount = computed(() => inc.value?.plans.filter((p) => p.status === "PROPOSED").length ?? 0);

const zoneById = computed(() => new Map(props.zones.map((z) => [z.zoneId, z])));
const moveLabel = (m: Plan["moves"][number]) => {
  const z = zoneById.value.get(m.toZoneId);
  if (!z) return tr(`truck number ${m.toTruckId}`, `${m.toTruckId} নম্বর ট্রাক`);
  const kind = kindWords(z.kind).toLowerCase();
  return tr(`truck ${z.truckCode} (${kind} zone)`, `ট্রাক ${z.truckCode} (${kind} জোন)`);
};

/** Why a plan was not used: name the decision that replaced it. */
const supersededBy = computed(() => {
  const win = inc.value?.plans.find((p) => p.status === "APPROVED");
  if (!win) return tr("Not used.", "ব্যবহার হয়নি।");
  const who = actorWords(win.decidedBy ?? "");
  return tr(`Not used, because ${who} approved plan ${planNo(win)}.`, `ব্যবহার হয়নি, কারণ ${who} পরিকল্পনা ${planNo(win)} অনুমোদন করেছেন।`);
});
/** 1, 2, 3 within this emergency instead of the database id. */
const planNo = (p: Plan) => inc.value!.plans.findIndex((x) => x.id === p.id) + 1;
const planNoById = (id: unknown) => (inc.value?.plans.findIndex((x) => x.id === id) ?? -1) + 1 || "?";
const planSource = (p: Plan) =>
  p.source === "MANUAL"
    ? tr(`chosen by ${actorWords(p.createdBy)}`, `বেছেছেন ${actorWords(p.createdBy)}`)
    : p.validation.planner === "unsafe-ai"
      ? tr("from the careless AI (test)", "অসতর্ক AI-এর দেওয়া (পরীক্ষা)")
      : tr("from the rescue planner", "উদ্ধার পরিকল্পনাকারীর দেওয়া");

// One action at a time; `busy` names it so only that button shows "…".
const busy = ref<string | null>(null);
type Notice = { kind: "ok" | "warn" | "error"; title: Text; lines: Text[]; error?: ApiError; tech?: Record<string, unknown> };
const notice = ref<Notice | null>(null);

/** Turn an API error into a clear message. */
function explain(e: ApiError): Notice {
  const d = e.details ?? {};
  const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).map((r) => () => reasonWords(r)) : [];
  const tech = { status: e.status, code: e.code, message: e.message, ...d };
  if (e.code === "PLAN_STALE") {
    return {
      kind: "warn",
      title: () => tr("This plan is out of date, so nothing was moved", "পরিকল্পনাটি পুরোনো হয়ে গেছে, তাই কিছু সরানো হয়নি"),
      lines: [...reasons, () => tr("Press “Find a safe truck” to get a new plan.", "নতুন পরিকল্পনার জন্য “নিরাপদ ট্রাক খুঁজুন” চাপুন।")],
      tech,
    };
  }
  if (e.code === "REJECTED_CONFLICT") {
    return {
      kind: "warn",
      title: () => tr("Someone else was faster", "অন্য কেউ আগে সিদ্ধান্ত নিয়েছেন"),
      lines: [() => tr("This emergency changed before your decision arrived, so yours was not used. The page now shows the latest situation.", "আপনার সিদ্ধান্ত পৌঁছানোর আগেই অবস্থা বদলে গেছে, তাই সেটি ব্যবহার হয়নি। পেজে এখন সর্বশেষ অবস্থা দেখাচ্ছে।")],
      tech,
    };
  }
  if (e.code === "PLAN_INVALID") {
    return { kind: "warn", title: () => tr("The safety check blocked this truck. Nothing was moved.", "নিরাপত্তা যাচাই এই ট্রাকটি আটকেছে। কিছু সরানো হয়নি।"), lines: reasons, tech };
  }
  return { kind: "error", title: () => tr("This did not work", "কাজটি হয়নি"), lines: [], error: e };
}

async function run(name: string, fn: () => Promise<Notice>) {
  busy.value = name;
  notice.value = null;
  try {
    notice.value = await fn();
  } catch (err) {
    notice.value = explain(toApiError(err));
  } finally {
    busy.value = null;
    void detail.refresh();
    emit("changed");
  }
}

// ---- Find a rescue truck ----
const propose = (planner: "local" | "unsafe-ai") =>
  run(`propose-${planner}`, async () => {
    const r = await api.post<{ plans: Array<{ status: string }>; incidentStatus: string; escalationReason: string | null }>(
      `/incidents/${props.incidentId}/propose?planner=${planner}`,
    );
    const ok = r.body.plans.filter((p) => p.status === "PROPOSED").length;
    const blocked = r.body.plans.length - ok;
    if (planner === "unsafe-ai") {
      return ok === 0
        ? { kind: "ok", title: () => tr(`The careless AI made ${plural(blocked, "bad plan")}. The safety check blocked all of them.`, `অসতর্ক AI ${blocked}টি খারাপ পরিকল্পনা দিয়েছে। নিরাপত্তা যাচাই সবগুলো আটকেছে।`), lines: [() => tr("The reasons are below. Nothing was moved.", "কারণ নিচে লেখা আছে। কিছু সরানো হয়নি।")] }
        : { kind: "warn", title: () => tr(`${plural(ok, "AI plan")} passed the safety check, ${blocked} blocked.`, `AI-এর ${ok}টি পরিকল্পনা নিরাপত্তা যাচাইয়ে টিকেছে, ${blocked}টি আটকেছে।`), lines: [] };
    }
    return ok > 0
      ? { kind: "ok", title: () => tr("A safe truck was found", "নিরাপদ ট্রাক পাওয়া গেছে"), lines: [() => tr("Nothing has moved yet. Check the plan below and approve it.", "এখনো কিছু সরানো হয়নি। নিচের পরিকল্পনা দেখে অনুমোদন দিন।")] }
      : { kind: "warn", title: () => tr("No safe truck was found", "নিরাপদ ট্রাক পাওয়া যায়নি"), lines: [() => tr("You can choose a truck yourself below, or try again later.", "নিচে নিজে ট্রাক বেছে নিতে পারেন, বা পরে আবার চেষ্টা করুন।")] };
  });

// ---- Approve (optimistic: sends the version this screen shows) ----
const approve = (p: Plan) => {
  const expectedVersion = inc.value!.version;
  return run(`approve-${p.id}`, async () => {
    await api.post(
      `/incidents/${props.incidentId}/plans/${p.id}/approve`,
      { expectedVersion },
      { idempotencyKey: newKey("approve") },
    );
    return {
      kind: "ok",
      title: () => tr("Approved. The cargo is rescued.", "অনুমোদন হয়েছে। মাল উদ্ধার হয়েছে।"),
      lines: [
        () => {
          const to = p.moves.map(moveLabel);
          return tr(`Its place is now on ${to.join(" and ")}. The rescue has started.`, `মাল যাবে: ${to.join(" ও ")}। উদ্ধারের জন্য রওনা হয়েছে।`);
        },
      ],
    };
  });
};

// ---- Manual override ----
const ovZoneId = ref<number | null>(null);
// Client-side hint only (the server validator decides): active truck, same destination
// (a standby truck takes over the route), temperature fits, enough free space for every
// at-risk pallet. Travel time vs deadline is checked on submit.
const zoneFits = (z: Zone) =>
  !!inc.value &&
  z.truckId !== inc.value.truckId &&
  (z.truckStatus === "ACTIVE" || z.truckStatus === "STANDBY") &&
  (z.truckStatus === "STANDBY" || z.destinationHubId === inc.value.destinationHubId) &&
  z.tempMin >= inc.value.reqTempMin &&
  z.tempMax <= inc.value.reqTempMax &&
  z.free >= inc.value.pallets;
const fitting = computed(() => props.zones.filter(zoneFits));
const showAll = ref(false);
const choices = computed(() => (showAll.value ? props.zones.filter((z) => z.truckId !== inc.value?.truckId) : fitting.value));
watch(showAll, () => (ovZoneId.value = null));
const override = () => {
  const expectedVersion = inc.value!.version;
  return run("override", async () => {
    await api.post(`/incidents/${props.incidentId}/override`, {
      expectedVersion,
      targetTruckZoneId: ovZoneId.value,
      pallets: inc.value!.pallets, // the safety check only accepts moving all of them
    });
    return { kind: "ok", title: () => tr("Done. The cargo is rescued.", "হয়ে গেছে। মাল উদ্ধার হয়েছে।"), lines: [() => tr("Its place is now on the truck you chose.", "মালের জায়গা এখন আপনার বাছা ট্রাকে।")] };
  });
};

// ---- No truck can help: the cargo went to a cold store ----
const dismiss = () => {
  const { version, pallets, truckCode } = inc.value!;
  const sure = window.confirm(
    tr(
      `Was the cargo really taken to a cold store? ${palletWords(pallets)} will be taken off truck ${truckCode} and this emergency will be closed. This cannot be undone.`,
      `মাল কি সত্যিই হিমাগারে নেওয়া হয়েছে? ${truckCode} ট্রাক থেকে ${palletWords(pallets)} বাদ যাবে আর এই জরুরি সমস্যা বন্ধ হবে। এটি আর ফেরানো যাবে না।`,
    ),
  );
  if (!sure) return;
  return run("dismiss", async () => {
    await api.post(`/incidents/${props.incidentId}/dismiss`, { expectedVersion: version });
    return { kind: "ok", title: () => tr("Closed. The cargo is in a cold store.", "বন্ধ হয়েছে। মাল হিমাগারে আছে।"), lines: [] };
  });
};

// ---- Two managers at once ----
const dual = ref<DualApproveResult | null>(null);
const dualDemo = () =>
  run("dual", async () => {
    dual.value = null;
    dual.value = (await api.post<DualApproveResult>("/demo/dual-approve", { incidentId: props.incidentId })).body;
    const w = dual.value.winner;
    return {
      kind: "ok",
      title: () =>
        w
          ? tr(`${w.operator} was first. Only that decision counts.`, `${w.operator} আগে ছিলেন। শুধু সেই সিদ্ধান্তই গণ্য হয়েছে।`)
          : tr("Nobody could approve.", "কেউ অনুমোদন দিতে পারেননি।"),
      lines: [],
    };
  });
</script>

<template>
  <div class="card space-y-4">
    <AsyncState
      :loading="detail.loading.value"
      :error="detail.error.value"
      :has-data="inc != null"
      :empty="false"
    >
      <div v-if="inc" class="space-y-4">
        <div class="space-y-1">
          <div class="flex flex-wrap items-start justify-between gap-2">
            <h2 class="card-title">{{ alertWords(inc.alertType) }}: {{ tr("truck", "ট্রাক") }} {{ inc.truckCode }}</h2>
            <StatusBadge :status="inc.status" />
          </div>
          <p class="text-sm text-slate-700">
            {{
              tr(
                `${palletWords(inc.pallets)} of order ${inc.shipmentRef} must stay at ${tempRange(inc.reqTempMin, inc.reqTempMax)}.`,
                `অর্ডার ${inc.shipmentRef}-এর ${palletWords(inc.pallets)} ${tempRange(inc.reqTempMin, inc.reqTempMax)} তাপমাত্রায় রাখতে হবে।`,
              )
            }}
            <template v-if="!closed">
              {{ tr("Time left before the cargo spoils:", "মাল নষ্ট হতে সময় বাকি:") }}
              <span class="font-semibold" :class="inc.minutesRemaining < 60 ? 'text-red-700' : ''">{{ duration(inc.minutesRemaining) }}</span>{{ tr(".", "।") }}
            </template>
          </p>
          <TechDetails
            :items="{
              incidentId: inc.id, status: inc.status, version: inc.version, shipmentStatus: inc.shipmentStatus,
              partnerId: inc.partnerId, zone: inc.zoneCode, eventId: inc.eventId, escalationReason: inc.escalationReason,
            }"
          />
        </div>

        <!-- What the last action did -->
        <div v-if="notice" role="status" aria-live="polite">
          <ErrorBox v-if="notice.kind === 'error' && notice.error" :error="notice.error" :title="notice.title()" />
          <div
            v-else
            class="space-y-1 rounded-md border p-3 text-sm"
            :class="notice.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'"
          >
            <p class="font-semibold">{{ notice.title() }}</p>
            <p v-for="(l, i) in notice.lines" :key="i">{{ l() }}</p>
            <TechDetails v-if="notice.tech" :items="notice.tech" />
          </div>
        </div>

        <div v-if="inc.status === 'ESCALATED'" class="space-y-2 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          <p>
            {{
              tr(
                "One truck, several trucks together and the standby truck were all checked. None can take the cargo in time.",
                "একটি ট্রাক, কয়েকটি ট্রাক মিলে আর জরুরি ট্রাক, সবই দেখা হয়েছে। কোনোটিই সময়মতো মাল নিতে পারবে না।",
              )
            }}
          </p>
          <p class="font-semibold">{{ tr("What to do now:", "এখন যা করবেন:") }}</p>
          <ul class="list-disc space-y-1 pl-5">
            <li>
              {{
                tr(
                  `Phone a cold store near ${cityWords(inc.hubName)} and take the cargo there. You have ${duration(inc.minutesRemaining)}.`,
                  `${cityWords(inc.hubName)} শহরের কাছের কোনো হিমাগারে ফোন করে মাল সেখানে নিন। সময় আছে ${duration(inc.minutesRemaining)}।`,
                )
              }}
            </li>
            <li>
              {{
                tr(
                  "The system searches again every 30 seconds. If a truck gets free, a plan appears here by itself.",
                  "সিস্টেম প্রতি 30 সেকেন্ডে নিজেই আবার খুঁজছে। কোনো ট্রাক খালি হলে এখানে পরিকল্পনা চলে আসবে।",
                )
              }}
            </li>
          </ul>
        </div>

        <!-- Step 1 -->
        <div v-if="!closed" class="space-y-2 border-t border-slate-100 pt-3">
          <h3 class="text-sm font-semibold text-slate-800">{{ tr("Step 1: find a truck that can take the cargo", "ধাপ 1: মাল নিতে পারবে এমন ট্রাক খুঁজুন") }}</h3>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="btn btn-primary" :disabled="busy !== null" @click="propose('local')">
              {{ busy === "propose-local" ? tr("Searching…", "খোঁজা হচ্ছে…") : tr("Find a safe truck", "নিরাপদ ট্রাক খুঁজুন") }}
            </button>
            <button type="button" class="btn btn-secondary" :disabled="busy !== null" @click="propose('unsafe-ai')">
              {{ busy === "propose-unsafe-ai" ? tr("Asking…", "জিজ্ঞেস করা হচ্ছে…") : tr("Test: ask a careless AI", "পরীক্ষা: অসতর্ক AI-কে জিজ্ঞেস করুন") }}
            </button>
          </div>
          <p class="text-xs text-slate-500">
            {{ tr("Every plan, from anyone, goes through the same safety check: destination, temperature, free space, delivery time. The careless AI gives bad advice on purpose, to show that it gets blocked.", "যে-ই পরিকল্পনা দিক, একই নিরাপত্তা যাচাই হয়: গন্তব্য, তাপমাত্রা, খালি জায়গা, পৌঁছানোর সময়। অসতর্ক AI ইচ্ছা করেই খারাপ পরামর্শ দেয়, যাতে দেখা যায় সেটি আটকে যায়।") }}
          </p>
        </div>

        <!-- Step 2 -->
        <div class="space-y-2" :class="closed ? 'border-t border-slate-100 pt-3' : ''">
          <h3 class="text-sm font-semibold text-slate-800">{{ closed ? tr("What was decided", "কী সিদ্ধান্ত হয়েছে") : tr("Step 2: check the plan and approve it", "ধাপ 2: পরিকল্পনা দেখে অনুমোদন দিন") }}</h3>
          <p v-if="inc.status === 'DISMISSED'" class="text-sm text-slate-700">{{ tr("The cargo was taken to a cold store. No rescue truck was sent.", "মাল হিমাগারে নেওয়া হয়েছে। উদ্ধারের ট্রাক পাঠানো হয়নি।") }}</p>
          <p v-else-if="inc.plans.length === 0" class="text-sm text-slate-500">{{ tr("No plans yet. Do step 1 first.", "এখনো কোনো পরিকল্পনা নেই। আগে ধাপ 1 করুন।") }}</p>
          <p v-if="!hasOperator && !closed" class="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {{ tr("Write your name at the top of the page first, so the history shows who decided.", "আগে পেজের উপরে আপনার নাম লিখুন, যাতে ইতিহাসে দেখা যায় কে সিদ্ধান্ত নিয়েছেন।") }}
          </p>
          <ul v-if="inc.plans.length" class="space-y-2">
            <li
              v-for="p in inc.plans"
              :key="p.id"
              class="space-y-1 rounded-md border p-3"
              :class="p.status === 'REJECTED' ? 'border-red-200 bg-red-50/50' : p.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-sm font-medium text-slate-800">{{ tr("Plan", "পরিকল্পনা") }} {{ planNo(p) }}, {{ planSource(p) }}</span>
                <StatusBadge :status="p.status" />
              </div>
              <p v-if="p.moves.length > 1" class="text-sm text-slate-700">
                {{ tr("No single truck has enough room, so the cargo is shared:", "একটি ট্রাকে সব মালের জায়গা নেই, তাই ভাগ করা হয়েছে:") }}
              </p>
              <p v-for="(m, i) in p.moves" :key="i" class="text-sm text-slate-700">
                {{ tr(`Move ${palletWords(m.pallets)} to ${moveLabel(m)}.`, `${palletWords(m.pallets)} যাবে: ${moveLabel(m)}।`) }}
              </p>
              <ul v-if="p.validation.reasons?.length" class="list-disc pl-5 text-sm text-red-800">
                <li v-for="r in p.validation.reasons" :key="r">{{ reasonWords(r) }}</li>
              </ul>
              <p v-if="p.status === 'APPROVED'" class="text-xs text-slate-600">{{ tr(`Approved by ${actorWords(p.decidedBy ?? "")}.`, `অনুমোদন দিয়েছেন ${actorWords(p.decidedBy ?? "")}।`) }}</p>
              <p v-else-if="p.status === 'SUPERSEDED'" class="text-xs text-slate-600">{{ supersededBy }}</p>
              <button
                v-if="p.status === 'PROPOSED' && inc.status === 'PLAN_PROPOSED'"
                type="button"
                class="btn btn-primary mt-1"
                :disabled="busy !== null || !hasOperator"
                @click="approve(p)"
              >
                {{ busy === `approve-${p.id}` ? tr("Approving…", "অনুমোদন হচ্ছে…") : tr("Approve and move the cargo", "অনুমোদন দিন ও মাল সরান") }}
              </button>
              <TechDetails
                :items="{
                  planId: p.id, status: p.status, reasons: p.validation.reasons?.join(', '),
                  checks: p.validation.details?.map((d) => d.message).join('; '), planner: p.validation.planner,
                  rationale: p.validation.rationale, decidedBy: p.decidedBy,
                }"
              />
            </li>
          </ul>
          <div v-if="!closed && proposedCount >= 2" class="rounded-md bg-slate-50 p-3">
            <button type="button" class="btn btn-secondary" :disabled="busy !== null" @click="dualDemo">
              {{ busy === "dual" ? tr("Running…", "চলছে…") : tr("Test: two managers approve at once", "পরীক্ষা: দুই ম্যানেজার একসঙ্গে অনুমোদন দেন") }}
            </button>
            <p class="mt-1 text-xs text-slate-500">
              {{ tr("Two pretend managers, ops-A and ops-B, approve different plans in the same second.", "দুজন কাল্পনিক ম্যানেজার, ops-A ও ops-B, একই সেকেন্ডে আলাদা পরিকল্পনা অনুমোদন দেন।") }}
            </p>
          </div>
        </div>

        <!-- Result of the two-managers test -->
        <ul v-if="dual" class="grid gap-2 sm:grid-cols-2">
          <li
            v-for="a in dual.attempts"
            :key="a.operator"
            class="rounded-md border p-2 text-sm"
            :class="a.status === 200 ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'"
          >
            <p class="font-medium">{{ tr(`${a.operator} chose plan ${planNoById(a.planId)}`, `${a.operator} বেছেছেন পরিকল্পনা ${planNoById(a.planId)}`) }}</p>
            <p>{{ a.status === 200 ? tr("✔ Approved", "✔ অনুমোদন হয়েছে") : a.status === 409 ? tr("Told that it was already decided", "জানানো হয়েছে, আগেই সিদ্ধান্ত হয়ে গেছে") : tr("Did not work", "কাজ হয়নি") }}</p>
            <TechDetails :items="{ status: a.status, code: a.body.error, expectedVersion: dual.expectedVersion }" />
          </li>
        </ul>

        <!-- Manual choice -->
        <details v-if="!closed" class="border-t border-slate-100 pt-3">
          <summary class="cursor-pointer rounded text-sm font-semibold text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
            {{ tr("Or choose a truck yourself", "অথবা নিজে ট্রাক বাছুন") }}
          </summary>
          <form class="mt-2 space-y-2" @submit.prevent="override">
            <p :id="`ov-hint-${inc.id}`" class="text-xs text-slate-600">
              {{
                tr(
                  `All ${inc.pallets} pallets go to one truck. The safety check runs when you press the button; it also checks if the truck can deliver the cargo in time.`,
                  `${inc.pallets}টি প্যালেটই এক ট্রাকে যাবে। বোতাম চাপলে নিরাপত্তা যাচাই হবে; ট্রাক সময়মতো মাল পৌঁছে দিতে পারবে কি না, সেটিও দেখা হবে।`,
                )
              }}
            </p>
            <p v-if="fitting.length === 0" class="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              {{
                tr(
                  `No working truck to the same city has the right temperature and room for all ${inc.pallets} pallets right now.`,
                  `এই মুহূর্তে একই গন্তব্যে যায় এবং সঠিক তাপমাত্রায় ${inc.pallets}টি প্যালেটের জায়গা আছে এমন সচল ট্রাক নেই।`,
                )
              }}
            </p>
            <label class="flex items-center gap-2 text-xs text-slate-700">
              <input v-model="showAll" type="checkbox" class="h-4 w-4 rounded border-slate-300 focus-visible:ring-2 focus-visible:ring-sky-500" />
              {{ tr("Also show trucks that do not fit (to test the safety check)", "যেগুলো উপযুক্ত নয় সেগুলোও দেখান (নিরাপত্তা যাচাই পরীক্ষার জন্য)") }}
            </label>
            <div class="flex flex-wrap items-end gap-3">
              <div class="w-full sm:w-80">
                <label :for="`ov-zone-${inc.id}`" class="label">{{ tr("Truck", "ট্রাক") }}</label>
                <select :id="`ov-zone-${inc.id}`" v-model.number="ovZoneId" class="input" required :aria-describedby="`ov-hint-${inc.id}`">
                  <option :value="null" disabled>{{ tr("Choose a truck", "একটি ট্রাক বাছুন") }}</option>
                  <option v-for="z in choices" :key="z.zoneId" :value="z.zoneId">
                    {{ z.truckCode }}, {{ kindWords(z.kind).toLowerCase() }}, {{ tr(`${z.free} free`, `${z.free}টি খালি`) }}{{ zoneFits(z) ? "" : tr(" (does not fit)", " (উপযুক্ত নয়)") }}
                  </option>
                </select>
              </div>
              <button type="submit" class="btn btn-secondary" :disabled="busy !== null || !hasOperator || ovZoneId === null">
                {{ busy === "override" ? tr("Checking…", "যাচাই হচ্ছে…") : tr("Move the cargo to this truck", "মাল এই ট্রাকে সরান") }}
              </button>
            </div>
          </form>
        </details>

        <!-- Close without a truck -->
        <div v-if="!closed" class="space-y-1 border-t border-slate-100 pt-3">
          <h3 class="text-sm font-semibold text-slate-800">{{ tr("Did the cargo go to a cold store instead?", "মাল কি হিমাগারে নেওয়া হয়েছে?") }}</h3>
          <p class="text-xs text-slate-600">{{ tr("Use this only when no truck could help and the cargo is already safe there.", "শুধু তখনই চাপুন, যখন কোনো ট্রাক পাওয়া যায়নি আর মাল হিমাগারে পৌঁছে গেছে।") }}</p>
          <button type="button" class="btn btn-secondary" :disabled="busy !== null || !hasOperator" @click="dismiss">
            {{ busy === "dismiss" ? tr("Closing…", "বন্ধ হচ্ছে…") : tr("Close this emergency", "এই জরুরি সমস্যা বন্ধ করুন") }}
          </button>
        </div>
      </div>
    </AsyncState>
  </div>
</template>
