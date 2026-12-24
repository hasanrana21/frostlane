<script setup lang="ts">
import { tr, useLang, type Text } from "../composables/useLang";
import { computed, ref } from "vue";
import { ApiError, toApiError, useApi } from "../composables/useApi";
import { useOperator } from "../composables/useOperator";
import { usePolling } from "../composables/usePolling";
import type { Invariants } from "../types";
import { checkWords, errorWords } from "../utils/words";

const api = useApi();
const { operator } = useOperator();
const { lang } = useLang();
const LANGS = [
  { id: "en", label: "English" },
  { id: "bn", label: "বাংলা" },
] as const;

const inv = usePolling(async () => (await api.get<Invariants>("/admin/invariants")).body);
const failing = computed(() => inv.data.value?.checks.filter((c) => !c.ok) ?? []);

const resetting = ref(false);
const resetMsg = ref<{ ok: boolean; text: Text } | null>(null);

async function demoReset() {
  if (!window.confirm(tr("Start again with fresh demo data? All bookings, alerts and rescue plans are removed. The history is kept.", "ডেমো নতুন করে শুরু করবেন? সব বুকিং, সতর্কবার্তা আর উদ্ধার পরিকল্পনা মুছে যাবে। ইতিহাস থেকে যাবে।"))) return;
  resetting.value = true;
  resetMsg.value = null;
  try {
    await api.post("/demo/reset");
    resetMsg.value = { ok: true, text: () => tr("Done. The demo data is fresh again.", "হয়ে গেছে। ডেমো আবার শুরু থেকে তৈরি।") };
    void inv.refresh();
  } catch (err) {
    const e: ApiError = toApiError(err);
    resetMsg.value = {
      ok: false,
      text: () =>
        e.status === 404
          ? tr("Reset is switched off on this server.", "এই সার্ভারে নতুন করে শুরু করার সুবিধা বন্ধ আছে।")
          : errorWords(e.code, `Reset did not work: ${e.message}`),
    };
  } finally {
    resetting.value = false;
  }
}
</script>

<template>
  <header class="border-b border-slate-200 bg-white">
    <div class="mx-auto flex max-w-6xl items-start justify-between gap-3 px-4 pt-3">
      <div>
        <h1 class="text-lg font-bold text-sky-800">Frostlane</h1>
        <p class="text-xs text-slate-500">{{ tr("Book space on refrigerated trucks, and rescue cargo when a truck fails", "ঠান্ডা ট্রাকে জায়গা বুক করুন, আর ট্রাক নষ্ট হলে মাল উদ্ধার করুন") }}</p>
      </div>

      <div role="group" aria-label="Language / ভাষা" class="flex shrink-0 overflow-hidden rounded-md border border-slate-300">
        <button
          v-for="l in LANGS"
          :key="l.id"
          type="button"
          :lang="l.id"
          :aria-pressed="lang === l.id"
          class="px-3 py-1.5 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sky-500"
          :class="lang === l.id ? 'bg-sky-700 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'"
          @click="lang = l.id"
        >
          {{ l.label }}
        </button>
      </div>
    </div>

    <div class="mx-auto flex max-w-6xl flex-wrap items-end gap-3 px-4 py-3 sm:justify-end">
      <div class="w-full sm:w-48">
        <label for="operator" class="label">{{ tr("Your name", "আপনার নাম") }}</label>
        <input id="operator" v-model.trim="operator" class="input" :placeholder="tr('e.g. Rana', 'যেমন: রানা')" maxlength="100" autocomplete="off" />
      </div>

      <div class="flex items-center gap-2">
        <details class="relative">
          <summary
            class="btn cursor-pointer list-none border"
            :class="
              inv.error.value
                ? 'border-slate-300 bg-slate-100 text-slate-600'
                : inv.data.value?.ok === false
                  ? 'border-red-300 bg-red-50 text-red-700'
                  : inv.data.value
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                    : 'border-slate-300 bg-white text-slate-500'
            "
          >
            <span v-if="inv.error.value">{{ tr("Safety checks: no answer", "নিরাপত্তা যাচাই: সাড়া নেই") }}</span>
            <span v-else-if="!inv.data.value">{{ tr("Safety checks…", "নিরাপত্তা যাচাই…") }}</span>
            <span v-else-if="inv.data.value.ok">{{ tr("✔ System checks OK", "✔ সিস্টেম ঠিক আছে") }}</span>
            <span v-else>⚠ {{ tr(`${failing.length} safety problem(s)`, `${failing.length}টি নিরাপত্তা সমস্যা`) }}</span>
          </summary>
          <div class="absolute left-0 z-10 sm:left-auto sm:right-0 mt-1 w-72 rounded-md border border-slate-200 bg-white p-3 text-xs shadow-lg">
            <p v-if="inv.error.value" class="text-red-700">{{ errorWords(inv.error.value.code, inv.error.value.message) }}</p>
            <ul v-else-if="inv.data.value" class="space-y-1">
              <li v-for="c in inv.data.value.checks" :key="c.name" class="flex justify-between gap-2">
                <span :title="c.name">{{ checkWords(c.name) }}</span>
                <span :class="c.ok ? 'text-emerald-700' : 'font-semibold text-red-700'">
                  {{ c.ok ? tr("✔ Yes", "✔ হ্যাঁ") : tr(`✘ ${c.violations.length} problem(s)`, `✘ ${c.violations.length}টি সমস্যা`) }}
                </span>
              </li>
            </ul>
          </div>
        </details>

        <button type="button" class="btn btn-danger" :disabled="resetting" @click="demoReset">
          {{ resetting ? tr("Resetting…", "শুরু হচ্ছে…") : tr("Reset demo data", "ডেমো নতুন করে শুরু") }}
        </button>
      </div>
    </div>
    <p
      v-if="resetMsg"
      role="status"
      class="mx-auto max-w-6xl px-4 pb-2 text-sm"
      :class="resetMsg.ok ? 'text-emerald-700' : 'text-red-700'"
    >
      {{ resetMsg.text() }}
    </p>
  </header>
</template>
