<script setup lang="ts">
import { computed } from "vue";
import { statusWords } from "../utils/words";

const props = defineProps<{ status: string }>();

const GREEN = "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
const AMBER = "bg-amber-50 text-amber-800 ring-amber-600/30";
const RED = "bg-red-50 text-red-700 ring-red-600/20";
const BLUE = "bg-sky-50 text-sky-700 ring-sky-600/20";
const GREY = "bg-slate-100 text-slate-600 ring-slate-500/20";

const COLORS: Record<string, string> = {
  // trucks
  ACTIVE: GREEN,
  DEGRADED: RED,
  MAINTENANCE: AMBER,
  DISABLED: GREY,
  // incidents
  OPEN: RED,
  PLAN_PROPOSED: BLUE,
  ESCALATED: AMBER,
  RESOLVED: GREEN,
  DISMISSED: GREY,
  // plans
  PROPOSED: BLUE,
  APPROVED: GREEN,
  REJECTED: RED,
  SUPERSEDED: GREY,
  // shipments
  BOOKED: GREEN,
  AT_RISK: RED,
  RESCUED: GREEN,
  // audit outcomes
  SUCCESS: GREEN,
  FAILED: RED,
  CONFLICT: AMBER,
  REJECTED_CONFLICT: AMBER,
  PLAN_STALE: AMBER,
};

const cls = computed(() => COLORS[props.status] ?? GREY);
</script>

<template>
  <span
    class="inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset"
    :class="cls"
    :title="status"
    >{{ statusWords(status) }}</span
  >
</template>
