<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { usePolling } from "../composables/usePolling";
import { newKey } from "../utils/id";
import type { DualApproveResult, IncidentDetail, Plan, Zone } from "../types";
import AsyncState from "./AsyncState.vue";
import ErrorBox from "./ErrorBox.vue";
import StatusBadge from "./StatusBadge.vue";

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
  return z ? `${z.truckCode} / ${z.zoneCode}` : `truck #${m.toTruckId} / zone #${m.toZoneId}`;
};

// One action at a time; `busy` names it so only that button shows "…".
const busy = ref<string | null>(null);
type Notice = { kind: "ok" | "warn" | "error"; title: string; lines: string[]; error?: ApiError };
const notice = ref<Notice | null>(null);

/** Turn an API error into a clear message; 409s get their own wording. */
function explain(e: ApiError, action: string): Notice {
  const d = e.details ?? {};
  if (e.code === "PLAN_STALE") {
    const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).join(", ") : "";
    return {
      kind: "warn",
      title: "409 PLAN_STALE — the plan is no longer valid",
      lines: [`The data changed since the plan was proposed. Reasons: ${reasons || "n/a"}. Propose again.`],
    };
  }
  if (e.code === "REJECTED_CONFLICT") {
    return {
      kind: "warn",
      title: "409 Conflict — someone else changed this incident first",
      lines: [
        e.message,
        `Now: status ${String(d.currentStatus ?? "?")}, version ${String(d.currentVersion ?? "?")}` +
          (d.approvedPlanId ? `, approved plan #${String(d.approvedPlanId)}` : ""),
        "The view has been refreshed.",
      ],
    };
  }
  if (e.code === "PLAN_INVALID") {
    const reasons = Array.isArray(d.reasons) ? (d.reasons as string[]).join(", ") : "";
    return { kind: "error", title: `422 Override rejected by the validator: ${reasons}`, lines: [], error: e };
  }
  return { kind: "error", title: `${action} failed`, lines: [], error: e };
}

async function run(name: string, label: string, fn: () => Promise<Notice>) {
  busy.value = name;
  notice.value = null;
  try {
    notice.value = await fn();
  } catch (err) {
    notice.value = explain(toApiError(err), label);
  } finally {
    busy.value = null;
    void detail.refresh();
    emit("changed");
  }
}

// ---- Propose ----
const planner = ref<"local" | "unsafe-ai">("local");
const propose = () =>
  run("propose", "Propose", async () => {
    const r = await api.post<{ plans: Array<{ status: string }>; incidentStatus: string; escalationReason: string | null }>(
      `/incidents/${props.incidentId}/propose?planner=${planner.value}`,
    );
    const ok = r.body.plans.filter((p) => p.status === "PROPOSED").length;
    const rej = r.body.plans.length - ok;
    return {
      kind: rej > 0 || r.body.escalationReason ? "warn" : "ok",
      title: `Planner "${planner.value}": ${ok} valid, ${rej} rejected plan(s)`,
      lines: [
        `Incident is now ${r.body.incidentStatus}.`,
        ...(r.body.escalationReason ? [`Escalated: ${r.body.escalationReason}`] : []),
      ],
    };
  });

// ---- Approve (optimistic: sends the version this screen shows) ----
const approve = (p: Plan) => {
  const expectedVersion = inc.value!.version;
  return run(`approve-${p.id}`, "Approve", async () => {
    const r = await api.post<{ incidentVersion: number }>(
      `/incidents/${props.incidentId}/plans/${p.id}/approve`,
      { expectedVersion },
      { idempotencyKey: newKey("approve") },
    );
    return {
      kind: "ok",
      title: `Plan #${p.id} approved`,
      lines: [`Incident resolved (version ${expectedVersion} → ${r.body.incidentVersion}). Pallets moved.`],
    };
  });
};

// ---- Manual override ----
const ovZoneId = ref<number | null>(null);
const ovPallets = ref<number | null>(null);
// The validator only accepts moving ALL at-risk pallets, so prefill that number.
watch(
  () => inc.value?.pallets,
  (n) => {
    if (n !== undefined && ovPallets.value === null) ovPallets.value = n;
  },
  { immediate: true },
);
// Client-side hint only (the server validator decides): active truck, temperature fits,
// enough free space for every at-risk pallet. Travel time vs deadline is checked on submit.
const zoneFits = (z: Zone) =>
  !!inc.value &&
  z.truckId !== inc.value.truckId &&
  z.truckStatus === "ACTIVE" &&
  z.tempMin >= inc.value.reqTempMin &&
  z.tempMax <= inc.value.reqTempMax &&
  z.free >= inc.value.pallets;
const fittingZones = computed(() => props.zones.filter(zoneFits).length);
const override = () => {
  const expectedVersion = inc.value!.version;
  return run("override", "Override", async () => {
    await api.post(`/incidents/${props.incidentId}/override`, {
      expectedVersion,
      targetTruckZoneId: ovZoneId.value,
      pallets: ovPallets.value ?? inc.value!.pallets,
    });
    return { kind: "ok", title: "Manual override approved", lines: ["The pallets were moved to the chosen zone."] };
  });
};

// ---- Dual-dispatcher demo ----
const dual = ref<DualApproveResult | null>(null);
const dualDemo = () =>
  run("dual", "Dual-dispatcher demo", async () => {
    dual.value = null;
    dual.value = (await api.post<DualApproveResult>("/demo/dual-approve", { incidentId: props.incidentId })).body;
    const w = dual.value.winner;
    return {
      kind: "ok",
      title: w ? `Dual approve: ${w.operator} won (plan #${w.planId})` : "Dual approve: nobody won",
      lines: dual.value.attempts.map((a) => `${a.operator} → plan #${a.planId}: HTTP ${a.status} ${String(a.body.error ?? "")}`),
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
      <template v-if="inc">
        <div class="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 class="card-title">Incident #{{ inc.id }}</h2>
            <p class="text-xs text-slate-500">
              {{ inc.alertType }} on {{ inc.truckCode }} / {{ inc.zoneCode }} · {{ inc.partnerId }}/{{ inc.shipmentRef }} ·
              {{ inc.pallets }} pallets · {{ inc.reqTempMin }}…{{ inc.reqTempMax }} °C
            </p>
            <p class="text-xs text-slate-500">
              Version <span class="font-mono">{{ inc.version }}</span> · shipment {{ inc.shipmentStatus }}
              <template v-if="!closed"> · {{ inc.minutesRemaining }} min until spoilage deadline</template>
            </p>
          </div>
          <StatusBadge :status="inc.status" />
        </div>
        <p v-if="inc.escalationReason" class="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {{ inc.escalationReason }}
        </p>

        <p v-if="!hasOperator && !closed" class="rounded-md bg-slate-100 px-3 py-2 text-sm text-slate-700">
          Enter your operator name in the top bar to approve or override (sent as X-Operator-Id).
        </p>

        <!-- Notice from the last action -->
        <div v-if="notice" role="status" aria-live="polite">
          <ErrorBox v-if="notice.kind === 'error' && notice.error" :error="notice.error" :title="notice.title" />
          <div
            v-else
            class="rounded-md border p-3 text-sm"
            :class="notice.kind === 'ok' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : 'border-amber-300 bg-amber-50 text-amber-900'"
          >
            <p class="font-semibold">{{ notice.title }}</p>
            <p v-for="(l, i) in notice.lines" :key="i">{{ l }}</p>
          </div>
        </div>

        <!-- Actions -->
        <div v-if="!closed" class="flex flex-wrap items-end gap-3 border-t border-slate-100 pt-3">
          <div>
            <label :for="`planner-${inc.id}`" class="label">Planner</label>
            <select :id="`planner-${inc.id}`" v-model="planner" class="input">
              <option value="local">local</option>
              <option value="unsafe-ai">unsafe-ai</option>
            </select>
          </div>
          <button type="button" class="btn btn-primary" :disabled="busy !== null" @click="propose">
            {{ busy === "propose" ? "Proposing…" : "Propose plans" }}
          </button>
          <button
            type="button"
            class="btn btn-secondary"
            :disabled="busy !== null || proposedCount < 2"
            :aria-describedby="`dual-hint-${inc.id}`"
            @click="dualDemo"
          >
            {{ busy === "dual" ? "Racing…" : "Dual-dispatcher demo" }}
          </button>
          <p :id="`dual-hint-${inc.id}`" class="w-full text-xs text-slate-500">
            {{
              proposedCount < 2
                ? "Dual-dispatcher demo needs at least two PROPOSED plans."
                : "Dual-dispatcher demo: ops-A and ops-B approve different plans at the same time."
            }}
          </p>
        </div>

        <!-- Plans -->
        <div>
          <h3 class="mb-2 text-sm font-semibold text-slate-700">Plans</h3>
          <p v-if="inc.plans.length === 0" class="text-sm text-slate-500">No plans yet. Run a planner.</p>
          <ul v-else class="space-y-2">
            <li
              v-for="p in inc.plans"
              :key="p.id"
              class="rounded-md border p-3"
              :class="p.status === 'REJECTED' ? 'border-red-200 bg-red-50/50' : p.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50/50' : 'border-slate-200'"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-sm font-medium text-slate-800">
                  Plan #{{ p.id }} · {{ p.source === "MANUAL" ? "manual" : p.validation.planner ?? "planner" }}
                </span>
                <StatusBadge :status="p.status" />
              </div>
              <ul class="mt-1 text-sm text-slate-700">
                <li v-for="(m, i) in p.moves" :key="i">→ {{ moveLabel(m) }}: {{ m.pallets }} pallets</li>
              </ul>
              <div v-if="p.validation.reasons?.length" class="mt-2 flex flex-wrap gap-1">
                <span
                  v-for="r in p.validation.reasons"
                  :key="r"
                  class="rounded bg-red-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-red-800"
                  >{{ r }}</span
                >
              </div>
              <ul v-if="p.validation.details?.length" class="mt-1 list-disc pl-5 text-xs text-red-800">
                <li v-for="(d, i) in p.validation.details" :key="i">{{ d.message }}</li>
              </ul>
              <p v-if="p.decidedBy" class="mt-1 text-xs text-slate-500">Decided by {{ p.decidedBy }}</p>
              <button
                v-if="p.status === 'PROPOSED' && inc.status === 'PLAN_PROPOSED'"
                type="button"
                class="btn btn-primary mt-2"
                :disabled="busy !== null || !hasOperator"
                @click="approve(p)"
              >
                {{ busy === `approve-${p.id}` ? "Approving…" : `Approve (v${inc.version})` }}
              </button>
            </li>
          </ul>
        </div>

        <!-- Manual override -->
        <form v-if="!closed" class="space-y-2 border-t border-slate-100 pt-3" @submit.prevent="override">
          <h3 class="text-sm font-semibold text-slate-700">Manual override</h3>
          <p :id="`ov-hint-${inc.id}`" class="text-xs text-slate-600">
            Rule: all {{ inc.pallets }} at-risk pallets must move into <span class="font-medium">one</span> zone of an
            ACTIVE truck whose range fits {{ inc.reqTempMin }}…{{ inc.reqTempMax }} °C, before the deadline. Zones marked
            "✓ fits" pass the temperature, status and space checks; the travel time is checked when you submit.
          </p>
          <p v-if="fittingZones === 0" class="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
            No single zone can take all {{ inc.pallets }} pallets right now, so an override will be rejected. Splitting
            one incident across several trucks is not supported in this prototype.
          </p>
          <div class="flex flex-wrap items-end gap-3">
            <div class="w-full sm:w-64">
              <label :for="`ov-zone-${inc.id}`" class="label">Target zone</label>
              <select
                :id="`ov-zone-${inc.id}`"
                v-model.number="ovZoneId"
                class="input"
                required
                :aria-describedby="`ov-hint-${inc.id}`"
              >
                <option :value="null" disabled>Pick a zone</option>
                <option v-for="z in zones" :key="z.zoneId" :value="z.zoneId" :disabled="z.truckId === inc.truckId">
                  {{ z.truckCode }} / {{ z.zoneCode }} · {{ z.kind }} {{ z.tempMin }}…{{ z.tempMax }} °C · {{ z.free }} free{{ zoneFits(z) ? " · ✓ fits" : "" }}
                </option>
              </select>
            </div>
            <div class="w-28">
              <label :for="`ov-pallets-${inc.id}`" class="label">Pallets</label>
              <input
                :id="`ov-pallets-${inc.id}`"
                v-model.number="ovPallets"
                type="number"
                min="1"
                class="input"
                :placeholder="String(inc.pallets)"
                :aria-describedby="`ov-hint-${inc.id}`"
              />
            </div>
            <button type="submit" class="btn btn-secondary" :disabled="busy !== null || !hasOperator || ovZoneId === null">
              {{ busy === "override" ? "Overriding…" : `Override (v${inc.version})` }}
            </button>
          </div>
        </form>

        <!-- Dual demo result -->
        <div v-if="dual" class="space-y-2 border-t border-slate-100 pt-3">
          <h3 class="text-sm font-semibold text-slate-700">Dual-dispatcher result (both sent version {{ dual.expectedVersion }})</h3>
          <ul class="grid gap-2 sm:grid-cols-2">
            <li
              v-for="a in dual.attempts"
              :key="a.operator"
              class="rounded-md border p-2 text-sm"
              :class="a.status === 200 ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'"
            >
              <p class="font-medium">{{ a.operator }} → plan #{{ a.planId }}</p>
              <p>HTTP {{ a.status }} {{ a.status === 200 ? "— winner" : String(a.body.error ?? "") }}</p>
            </li>
          </ul>
          <p class="text-xs font-semibold text-slate-600">Audit rows written</p>
          <ul class="space-y-1 text-xs">
            <li v-for="r in dual.auditRows" :key="r.id" class="flex flex-wrap items-center gap-2">
              <StatusBadge :status="r.outcome" />
              <span class="font-mono">{{ r.operator }}</span>
              <span>{{ r.action }}</span>
            </li>
          </ul>
        </div>
      </template>
    </AsyncState>
  </div>
</template>
