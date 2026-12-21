<script setup lang="ts">
import { ref } from "vue";
import AuditPanel from "./components/AuditPanel.vue";
import BookingPanel from "./components/BookingPanel.vue";
import CapacityBoard from "./components/CapacityBoard.vue";
import IncidentsPanel from "./components/IncidentsPanel.vue";
import SimulatorsPanel from "./components/SimulatorsPanel.vue";
import TabNav, { type TabId } from "./components/TabNav.vue";
import TopBar from "./components/TopBar.vue";

const tabs: Array<{ id: TabId; label: string }> = [
  { id: "capacity", label: "Capacity" },
  { id: "booking", label: "Booking" },
  { id: "simulators", label: "Simulators" },
  { id: "incidents", label: "Incidents" },
  { id: "audit", label: "Audit" },
];
// Single page: the active screen is just a ref (no router). Only the active screen is
// mounted, so only its data is polled.
const tab = ref<TabId>("capacity");
</script>

<template>
  <div class="min-h-screen bg-slate-50 text-slate-900">
    <TopBar />
    <TabNav v-model="tab" :tabs="tabs" />
    <main :id="`panel-${tab}`" role="tabpanel" :aria-labelledby="`tab-${tab}`" class="mx-auto max-w-6xl px-4 py-4">
      <CapacityBoard v-if="tab === 'capacity'" />
      <BookingPanel v-else-if="tab === 'booking'" />
      <SimulatorsPanel v-else-if="tab === 'simulators'" />
      <IncidentsPanel v-else-if="tab === 'incidents'" />
      <AuditPanel v-else />
    </main>
  </div>
</template>
