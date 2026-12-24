<script setup lang="ts">
import { ref } from "vue";
import AuditPanel from "./components/AuditPanel.vue";
import BookingPanel from "./components/BookingPanel.vue";
import CapacityBoard from "./components/CapacityBoard.vue";
import IncidentsPanel from "./components/IncidentsPanel.vue";
import ScenariosPanel from "./components/ScenariosPanel.vue";
import SimulatorsPanel from "./components/SimulatorsPanel.vue";
import TabNav, { type TabId } from "./components/TabNav.vue";
import TopBar from "./components/TopBar.vue";

const tabs: Array<{ id: TabId; label: string }> = [
  { id: "scenarios", label: "Start here" },
  { id: "capacity", label: "Trucks" },
  { id: "booking", label: "Book" },
  { id: "incidents", label: "Emergencies" },
  { id: "simulators", label: "Stress tests" },
  { id: "audit", label: "History" },
];
// Single page: the active screen is just a ref (no router). Only the active screen is
// mounted, so only its data is polled.
const tab = ref<TabId>("scenarios");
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
