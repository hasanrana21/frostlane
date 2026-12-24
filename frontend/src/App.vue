<script setup lang="ts">
import { computed, ref } from "vue";
import { tr } from "./composables/useLang";
import AuditPanel from "./components/AuditPanel.vue";
import BookingPanel from "./components/BookingPanel.vue";
import CapacityBoard from "./components/CapacityBoard.vue";
import IncidentsPanel from "./components/IncidentsPanel.vue";
import ScenariosPanel from "./components/ScenariosPanel.vue";
import SimulatorsPanel from "./components/SimulatorsPanel.vue";
import TabNav, { type TabId } from "./components/TabNav.vue";
import TopBar from "./components/TopBar.vue";

const tabs = computed<Array<{ id: TabId; label: string }>>(() => [
  { id: "capacity", label: tr("Trucks", "ট্রাক") },
  { id: "booking", label: tr("Book", "বুকিং") },
  { id: "incidents", label: tr("Emergencies", "জরুরি সমস্যা") },
  { id: "audit", label: tr("History", "ইতিহাস") },
  // Not daily work: these two prove that the hard situations are handled.
  { id: "scenarios", label: tr("Problem demos", "সমস্যার ডেমো") },
  { id: "simulators", label: tr("Stress tests", "কঠিন পরীক্ষা") },
]);
// Single page: the active screen is just a ref (no router). Only the active screen is
// mounted, so only its data is polled.
const tab = ref<TabId>("capacity");
</script>

<template>
  <div class="min-h-screen bg-slate-50 text-slate-900">
    <TopBar />
    <TabNav v-model="tab" :tabs="tabs" />
    <main :id="`panel-${tab}`" role="tabpanel" :aria-labelledby="`tab-${tab}`" class="mx-auto max-w-6xl px-4 py-4">
      <ScenariosPanel v-if="tab === 'scenarios'" @open="tab = $event" />
      <CapacityBoard v-else-if="tab === 'capacity'" />
      <BookingPanel v-else-if="tab === 'booking'" />
      <SimulatorsPanel v-else-if="tab === 'simulators'" />
      <IncidentsPanel v-else-if="tab === 'incidents'" />
      <AuditPanel v-else />
    </main>
  </div>
</template>
