<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import { ALERT_WORDS, actorWords, duration, kindWords, plural, reasonWords, tempRange } from "../utils/words";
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
  return z ? `truck ${z.truckCode} (${kindWords(z.kind).toLowerCase()} section)` : `truck number ${m.toTruckId}`;
};

/** Why a plan was not used: name the decision that replaced it. */
const supersededBy = computed(() => {
  const win = inc.value?.plans.find((p) => p.status === "APPROVED");
  return win ? `Not used, because ${actorWords(win.decidedBy ?? "")} approved plan ${planNo(win)}.` : "Not used.";
});
/** 1, 2, 3 within this emergency instead of the database id. */
const planNo = (p: Plan) => inc.value!.plans.findIndex((x) => x.id === p.id) + 1;
const planNoById = (id: unknown) => (inc.value?.plans.findIndex((x) => x.id === id) ?? -1) + 1 || "?";
const planSource = (p: Plan) =>
  p.source === "MANUAL"
    ? `chosen by ${actorWords(p.createdBy)}`
    : p.validation.planner === "unsafe-ai"
      ? "from the careless AI (test)"
      : "from the rescue planner";

// One action at a time; `busy` names it so only that button shows "…".
const busy = ref<string | null>(null);
type Notice = { kind: "ok" | "warn" | "error"; title: string; lines: string[]; error?: ApiError; tech?: Record<string, unknown> };
const notice = ref<Notice | null>(null);

/** Turn an API error into a clear message. */
function explain(e: ApiError): Notice {
  const d = e.details ?? {};
  const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).map(reasonWords) : [];
  const tech = { status: e.status, code: e.code, message: e.message, ...d };
  if (e.code === "PLAN_STALE") {
    return {
      kind: "warn",
      title: "This plan is out of date, so nothing was moved",
      lines: [...reasons, "Press “Find a safe truck” to get a new plan."],
      tech,
    };
  }
  if (e.code === "REJECTED_CONFLICT") {
    return {
      kind: "warn",
      title: "Someone else was faster",
      lines: ["This emergency changed before your decision arrived, so yours was not used. The page now shows the latest situation."],
      tech,
    };
  }
  if (e.code === "PLAN_INVALID") {
    return { kind: "warn", title: "The safety check blocked this truck. Nothing was moved.", lines: reasons, tech };
  }
  return { kind: "error", title: "This did not work", lines: [], error: e };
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
        ? { kind: "ok", title: `The careless AI made ${plural(blocked, "bad plan")}. The safety check blocked all of them.`, lines: ["The reasons are below. Nothing was moved."] }
        : { kind: "warn", title: `${plural(ok, "AI plan")} passed the safety check, ${blocked} blocked.`, lines: [] };
    }
    return ok > 0
      ? { kind: "ok", title: "A safe truck was found", lines: ["Nothing has moved yet. Check the plan below and approve it."] }
      : { kind: "warn", title: "No safe truck was found", lines: ["You can choose a truck yourself below, or try again later."] };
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
      title: "Approved. The cargo is rescued.",
      lines: [`Its place is now on ${p.moves.map(moveLabel).join(" and ")}.`],
    };
  });
};

// ---- Manual override ----
const ovZoneId = ref<number | null>(null);
// Client-side hint only (the server validator decides): active truck, temperature fits,
// enough free space for every at-risk pallet. Travel time vs deadline is checked on submit.
const zoneFits = (z: Zone) =>
  !!inc.value &&
  z.truckId !== inc.value.truckId &&
  z.truckStatus === "ACTIVE" &&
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
    return { kind: "ok", title: "Done. The cargo is rescued.", lines: ["Its place is now on the truck you chose."] };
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
      title: w ? `${w.operator} was first. Only that decision counts.` : "Nobody could approve.",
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
            <h2 class="card-title">{{ ALERT_WORDS[inc.alertType] ?? inc.alertType }}: truck {{ inc.truckCode }}</h2>
            <StatusBadge :status="inc.status" />
          </div>
          <p class="text-sm text-slate-700">
            {{ plural(inc.pallets, "pallet") }} of order {{ inc.shipmentRef }} must stay at
            {{ tempRange(inc.reqTempMin, inc.reqTempMax) }}.
            <template v-if="!closed">
              Time left before the cargo spoils:
              <span class="font-semibold" :class="inc.minutesRemaining < 60 ? 'text-red-700' : ''">{{ duration(inc.minutesRemaining) }}</span>.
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
          <ErrorBox v-if="notice.kind === 'error' && notice.error" :error="notice.error" :title="notice.title" />
          <div
            v-else
            class="space-y-1 rounded-md border p-3 text-sm"
            :class="notice.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'"
          >
            <p class="font-semibold">{{ notice.title }}</p>
            <p v-for="(l, i) in notice.lines" :key="i">{{ l }}</p>
            <TechDetails v-if="notice.tech" :items="notice.tech" />
          </div>
        </div>

        <p v-if="inc.status === 'ESCALATED'" class="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          The planner found no truck that has the right temperature, has enough space and arrives in time. A person has to
          solve this one.
        </p>

        <!-- Step 1 -->
        <div v-if="!closed" class="space-y-2 border-t border-slate-100 pt-3">
          <h3 class="text-sm font-semibold text-slate-800">Step 1: find a truck that can take the cargo</h3>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="btn btn-primary" :disabled="busy !== null" @click="propose('local')">
              {{ busy === "propose-local" ? "Searching…" : "Find a safe truck" }}
            </button>
            <button type="button" class="btn btn-secondary" :disabled="busy !== null" @click="propose('unsafe-ai')">
              {{ busy === "propose-unsafe-ai" ? "Asking…" : "Test: ask a careless AI" }}
            </button>
          </div>
          <p class="text-xs text-slate-500">
            Every plan, from anyone, goes through the same safety check: temperature, free space, arrival time. The careless
            AI gives bad advice on purpose, to show that it gets blocked.
          </p>
        </div>

        <!-- Step 2 -->
        <div class="space-y-2" :class="closed ? 'border-t border-slate-100 pt-3' : ''">
          <h3 class="text-sm font-semibold text-slate-800">{{ closed ? "What was decided" : "Step 2: check the plan and approve it" }}</h3>
          <p v-if="inc.plans.length === 0" class="text-sm text-slate-500">No plans yet. Do step 1 first.</p>
          <p v-if="!hasOperator && !closed" class="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            Write your name at the top of the page first, so the history shows who decided.
          </p>
          <ul v-if="inc.plans.length" class="space-y-2">
            <li
              v-for="p in inc.plans"
              :key="p.id"
              class="space-y-1 rounded-md border p-3"
              :class="p.status === 'REJECTED' ? 'border-red-200 bg-red-50/50' : p.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-sm font-medium text-slate-800">Plan {{ planNo(p) }}, {{ planSource(p) }}</span>
                <StatusBadge :status="p.status" />
              </div>
              <p v-for="(m, i) in p.moves" :key="i" class="text-sm text-slate-700">
                Move {{ plural(m.pallets, "pallet") }} to {{ moveLabel(m) }}.
              </p>
              <ul v-if="p.validation.reasons?.length" class="list-disc pl-5 text-sm text-red-800">
                <li v-for="r in p.validation.reasons" :key="r">{{ reasonWords(r) }}</li>
              </ul>
              <p v-if="p.status === 'APPROVED'" class="text-xs text-slate-600">Approved by {{ actorWords(p.decidedBy ?? "") }}.</p>
              <p v-else-if="p.status === 'SUPERSEDED'" class="text-xs text-slate-600">{{ supersededBy }}</p>
              <button
                v-if="p.status === 'PROPOSED' && inc.status === 'PLAN_PROPOSED'"
                type="button"
                class="btn btn-primary mt-1"
                :disabled="busy !== null || !hasOperator"
                @click="approve(p)"
              >
                {{ busy === `approve-${p.id}` ? "Approving…" : "Approve and move the cargo" }}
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
              {{ busy === "dual" ? "Running…" : "Test: two managers approve at once" }}
            </button>
            <p class="mt-1 text-xs text-slate-500">
              Two pretend managers, ops-A and ops-B, approve different plans in the same second.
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
            <p class="font-medium">{{ a.operator }} chose plan {{ planNoById(a.planId) }}</p>
            <p>{{ a.status === 200 ? "✔ Approved" : a.status === 409 ? "Told that it was already decided" : "Did not work" }}</p>
            <TechDetails :items="{ status: a.status, code: a.body.error, expectedVersion: dual.expectedVersion }" />
          </li>
        </ul>

        <!-- Manual choice -->
        <details v-if="!closed" class="border-t border-slate-100 pt-3">
          <summary class="cursor-pointer rounded text-sm font-semibold text-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500">
            Or choose a truck yourself
          </summary>
          <form class="mt-2 space-y-2" @submit.prevent="override">
            <p :id="`ov-hint-${inc.id}`" class="text-xs text-slate-600">
              All {{ inc.pallets }} pallets go to one truck. The safety check runs when you press the button; it also checks
              if the truck can get there in time.
            </p>
            <p v-if="fitting.length === 0" class="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
              No working truck has the right temperature and room for all {{ inc.pallets }} pallets right now.
            </p>
            <label class="flex items-center gap-2 text-xs text-slate-700">
              <input v-model="showAll" type="checkbox" class="h-4 w-4 rounded border-slate-300 focus-visible:ring-2 focus-visible:ring-sky-500" />
              Also show trucks that do not fit (to test the safety check)
            </label>
            <div class="flex flex-wrap items-end gap-3">
              <div class="w-full sm:w-80">
                <label :for="`ov-zone-${inc.id}`" class="label">Truck</label>
                <select :id="`ov-zone-${inc.id}`" v-model.number="ovZoneId" class="input" required :aria-describedby="`ov-hint-${inc.id}`">
                  <option :value="null" disabled>Choose a truck</option>
                  <option v-for="z in choices" :key="z.zoneId" :value="z.zoneId">
                    {{ z.truckCode }}, {{ kindWords(z.kind).toLowerCase() }}, {{ z.free }} free{{ zoneFits(z) ? "" : " (does not fit)" }}
                  </option>
                </select>
              </div>
              <button type="submit" class="btn btn-secondary" :disabled="busy !== null || !hasOperator || ovZoneId === null">
                {{ busy === "override" ? "Checking…" : "Move the cargo to this truck" }}
              </button>
            </div>
          </form>
        </details>
      </div>
    </AsyncState>
  </div>
</template>
