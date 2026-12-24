<script setup lang="ts">
import { tr } from "../composables/useLang";
import { computed, ref, type Ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { plural } from "../utils/words";
import type { AlertStormResult, FlashSurgeResult, RetryStormResult } from "../types";
import ErrorBox from "./ErrorBox.vue";
import TechDetails from "./TechDetails.vue";

const api = useApi();

/** State and run function of one simulator. */
function simulator<T>(path: string, input: Ref<Record<string, number>>) {
  const busy = ref(false);
  const result = ref(null) as Ref<T | null>;
  const error = ref<ApiError | null>(null);
  async function run() {
    busy.value = true;
    error.value = null;
    result.value = null;
    try {
      result.value = (await api.post<T>(path, input.value)).body;
    } catch (err) {
      error.value = toApiError(err);
    } finally {
      busy.value = false;
    }
  }
  return { busy, result, error, run };
}

const surgeInput = ref({ count: 30, pallets: 1 });
const { busy: surgeBusy, result: surge, error: surgeError, run: runSurge } = simulator<FlashSurgeResult>("/demo/flash-surge", surgeInput);

const stormInput = ref({ count: 20 });
const { busy: stormBusy, result: storm, error: stormError, run: runStorm } = simulator<RetryStormResult>("/demo/retry-storm", stormInput);

const alertInput = ref({ count: 20 });
const { busy: alertBusy, result: alerts, error: alertError, run: runAlerts } = simulator<AlertStormResult>("/demo/alert-storm", alertInput);

const errorTitle = (e: ApiError) => (e.status === 404 ? tr("Tests are switched off on this server", "এই সার্ভারে পরীক্ষা বন্ধ আছে") : tr("The test could not run", "পরীক্ষাটি চালানো যায়নি"));
const total = (o: Record<string, number>) => Object.values(o).reduce((s, n) => s + n, 0);

const otherAnswers = (n: number) => tr(`${n} got another answer (see details).`, `${n}টি অন্য উত্তর পেয়েছে (কারিগরি তথ্য দেখুন)।`);

const surgeWasFull = computed(() => !!surge.value && surge.value.zone.reservedBefore >= surge.value.zone.capacity);
// Route had no room: every request was a correct "full" answer, not a failure.
const stormWasFull = computed(
  () => !!storm.value && storm.value.bookingsCreated === 0 && storm.value.capacityRejected === storm.value.requests,
);
</script>

<template>
  <section aria-labelledby="sim-title" class="space-y-3">
    <div>
      <h2 id="sim-title" class="card-title">{{ tr("Stress tests", "কঠিন পরীক্ষা") }}</h2>
      <p class="text-sm text-slate-600">
        {{ tr("Try the difficult situations with your own numbers. These tests use the current demo data; if a truck is already full, press “Reset demo data” at the top.", "নিজের সংখ্যা দিয়ে কঠিন অবস্থাগুলো পরীক্ষা করুন। এগুলো এখনকার ডেমো তথ্য ব্যবহার করে; ট্রাক ভর্তি থাকলে উপরে “ডেমো নতুন করে শুরু” চাপুন।") }}
      </p>
    </div>

    <div class="grid gap-4 lg:grid-cols-3">
      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">{{ tr("Many customers, one truck", "অনেক গ্রাহক, এক ট্রাক") }}</h3>
        <p class="text-sm text-slate-600">
          {{ tr("They all book the 10 places on truck T-SURGE (Dhaka → Khulna) at the same moment. It must never be overbooked.", "সবাই একই মুহূর্তে T-SURGE ট্রাকের (ঢাকা → খুলনা) 10টি জায়গা বুক করতে চায়। জায়গার বেশি বুকিং কখনো হওয়া যাবে না।") }}
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runSurge">
          <div class="w-28">
            <label for="s-count" class="label">{{ tr("Customers", "গ্রাহক") }}</label>
            <input id="s-count" v-model.number="surgeInput.count" type="number" min="1" max="100" class="input" required />
          </div>
          <div class="w-28">
            <label for="s-pallets" class="label">{{ tr("Pallets each", "প্রতিজনের প্যালেট") }}</label>
            <input id="s-pallets" v-model.number="surgeInput.pallets" type="number" min="1" max="10" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="surgeBusy">{{ surgeBusy ? tr("Running…", "চলছে…") : tr("Start", "শুরু করুন") }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="surgeError" :error="surgeError" :title="errorTitle(surgeError)" />
          <template v-if="surge">
            <p v-if="surgeWasFull" class="rounded-md bg-amber-50 p-2 text-amber-900">
              {{ tr("The truck was already full, so everyone was told “full”. That is correct. Press “Reset demo data” to empty it.", "ট্রাক আগেই ভর্তি ছিল, তাই সবাইকে “ভর্তি” বলা হয়েছে। এটাই সঠিক। খালি করতে “ডেমো নতুন করে শুরু” চাপুন।") }}
            </p>
            <p class="font-medium text-slate-800">{{ tr(`${surge.succeeded} booked, ${surge.rejected} told “full”.`, `${surge.succeeded} জন জায়গা পেয়েছে, ${surge.rejected} জনকে “ভর্তি” বলা হয়েছে।`) }}</p>
            <p :class="surge.oversold ? 'text-red-700' : 'text-emerald-700'">
              {{ surge.oversold ? tr("✘ Overbooked!", "✘ জায়গার বেশি বুকিং হয়েছে!") : tr("✔ Not overbooked:", "✔ জায়গার বেশি বুকিং হয়নি:") }}
              {{
                tr(
                  `${surge.zone.reservedAfter} of ${surge.zone.capacity} places used.`,
                  `${surge.zone.capacity}টি জায়গার ${surge.zone.reservedAfter}টি ব্যবহার হয়েছে।`,
                )
              }}
            </p>
            <p v-if="!surge.invariants.ok" class="text-red-700">{{ tr("✘ A safety check failed. See the top of the page.", "✘ একটি নিরাপত্তা যাচাই ব্যর্থ হয়েছে। পেজের উপরে দেখুন।") }}</p>
            <p v-if="total(surge.errors)" class="text-amber-800">{{ otherAnswers(total(surge.errors)) }}</p>
            <TechDetails :items="{ ...surge, invariants: surge.invariants.ok ? 'ok' : 'broken' }" />
          </template>
        </div>
      </div>

      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">{{ tr("The same order, many times", "একই অর্ডার, বহুবার") }}</h3>
        <p class="text-sm text-slate-600">
          {{ tr("A customer's computer gets no quick answer and keeps sending the same order. It must be booked only once.", "গ্রাহকের কম্পিউটার দ্রুত উত্তর না পেয়ে একই অর্ডার বারবার পাঠায়। বুকিং হতে হবে মাত্র একবার।") }}
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runStorm">
          <div class="w-28">
            <label for="r-count" class="label">{{ tr("Times sent", "কতবার পাঠাবে") }}</label>
            <input id="r-count" v-model.number="stormInput.count" type="number" min="2" max="100" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="stormBusy">{{ stormBusy ? tr("Running…", "চলছে…") : tr("Start", "শুরু করুন") }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="stormError" :error="stormError" :title="errorTitle(stormError)" />
          <template v-if="storm">
            <p v-if="stormWasFull" class="rounded-md bg-amber-50 p-2 text-amber-900">
              {{ tr("There was no free space on this route, so nothing was booked. That is correct. Press “Reset demo data” to free the trucks and try again.", "এই পথে খালি জায়গা ছিল না, তাই কিছু বুক হয়নি। এটাই সঠিক। ট্রাক খালি করে আবার চেষ্টা করতে “ডেমো নতুন করে শুরু” চাপুন।") }}
            </p>
            <template v-else>
              <p :class="storm.bookingsCreated === 1 ? 'text-emerald-700' : 'text-red-700'">
                {{ storm.bookingsCreated === 1 ? "✔" : "✘" }} {{ tr(`Sent ${storm.requests} times, ${plural(storm.bookingsCreated, "booking")} made.`, `${storm.requests} বার পাঠানো হয়েছে, বুকিং হয়েছে ${storm.bookingsCreated}টি।`) }}
              </p>
              <p class="text-slate-700">{{
                  tr(
                    `${plural(storm.replays, "copy", "copies")} ignored; each got the same answer as the first.`,
                    `${storm.replays}টি কপি বাদ গেছে; প্রতিটি প্রথমটির মতো একই উত্তর পেয়েছে।`,
                  )
                }}</p>
              <p v-if="storm.distinctResponses !== 1" class="text-red-700">{{ tr("✘ The answers were not all the same.", "✘ সব উত্তর এক ছিল না।") }}</p>
              <p v-if="total(storm.otherStatuses)" class="text-amber-800">{{ otherAnswers(total(storm.otherStatuses)) }}</p>
            </template>
            <TechDetails :items="storm" />
          </template>
        </div>
      </div>

      <div class="card space-y-3">
        <h3 class="font-semibold text-slate-800">{{ tr("A sensor that keeps alarming", "সেন্সর বারবার সতর্ক করছে") }}</h3>
        <p class="text-sm text-slate-600">
          {{ tr("Truck T-B-SICK repeats one “cooling failed” alarm, then sends as many new ones. The team must see one emergency, not a flood.", "T-B-SICK ট্রাক “কুলিং নষ্ট” সতর্কবার্তা বারবার পাঠায়, তারপর ততগুলো নতুন বার্তা পাঠায়। দলকে একটি জরুরি সমস্যাই দেখতে হবে, বন্যার মতো অনেকগুলো নয়।") }}
        </p>
        <form class="flex flex-wrap items-end gap-3" @submit.prevent="runAlerts">
          <div class="w-28">
            <label for="a-count" class="label">{{ tr("Alarms", "সতর্কবার্তা") }}</label>
            <input id="a-count" v-model.number="alertInput.count" type="number" min="2" max="100" class="input" required />
          </div>
          <button type="submit" class="btn btn-primary" :disabled="alertBusy">{{ alertBusy ? tr("Running…", "চলছে…") : tr("Start", "শুরু করুন") }}</button>
        </form>
        <div aria-live="polite" class="space-y-2 text-sm">
          <ErrorBox v-if="alertError" :error="alertError" :title="errorTitle(alertError)" />
          <template v-if="alerts">
            <p v-if="alerts.shipmentsOnTruck === 0" class="rounded-md bg-amber-50 p-2 text-amber-900">
              {{ tr("This truck is empty because its cargo was already rescued, so there is no new emergency. Press “Reset demo data” to load it again.", "এই ট্রাকের মাল আগেই উদ্ধার হয়েছে, তাই ট্রাক খালি আর নতুন জরুরি সমস্যা নেই। আবার মাল তুলতে “ডেমো নতুন করে শুরু” চাপুন।") }}
            </p>
            <p :class="alerts.sameAlert.stored === 1 ? 'text-emerald-700' : 'text-red-700'">
              {{ alerts.sameAlert.stored === 1 ? "✔" : "✘" }} {{
                tr(
                  `Same alarm sent ${alerts.sameAlert.sent} times: ${alerts.sameAlert.stored} accepted, ${alerts.sameAlert.replayed} ignored.`,
                  `একই সতর্কবার্তা ${alerts.sameAlert.sent} বার এসেছে: ${alerts.sameAlert.stored}টি নেওয়া হয়েছে, ${alerts.sameAlert.replayed}টি বাদ গেছে।`,
                )
              }}
            </p>
            <p :class="alerts.openIncidentsAfter <= alerts.shipmentsOnTruck ? 'text-emerald-700' : 'text-red-700'">
              {{ alerts.openIncidentsAfter <= alerts.shipmentsOnTruck ? "✔" : "✘" }} {{
                tr(
                  `After ${alerts.differentAlerts.sent} more alarms: ${plural(alerts.openIncidentsAfter, "open emergency", "open emergencies")} for this truck.`,
                  `আরও ${alerts.differentAlerts.sent}টি সতর্কবার্তার পর এই ট্রাকের খোলা জরুরি সমস্যা: ${alerts.openIncidentsAfter}টি।`,
                )
              }}
            </p>
            <p v-if="total(alerts.sameAlert.errors) + total(alerts.differentAlerts.errors)" class="text-amber-800">
              {{ tr("Some alarms got another answer (see details).", "কিছু সতর্কবার্তা অন্য উত্তর পেয়েছে (কারিগরি তথ্য দেখুন)।") }}
            </p>
            <TechDetails :items="alerts" />
          </template>
        </div>
      </div>
    </div>
  </section>
</template>
