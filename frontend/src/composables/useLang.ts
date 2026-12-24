import { ref, watch } from "vue";

export type Lang = "en" | "bn";

const STORAGE_KEY = "frostlane.lang";

// First visit: follow the browser's language. localStorage can throw (private mode).
function load(): Lang {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === "en" || saved === "bn") return saved;
  } catch {
    // ignore: use the browser's language
  }
  return navigator.language.toLowerCase().startsWith("bn") ? "bn" : "en";
}

// Module-level ref: the whole page shares one language.
const lang = ref<Lang>(load());

watch(
  lang,
  (v) => {
    document.documentElement.lang = v; // screen readers and fonts depend on it
    try {
      localStorage.setItem(STORAGE_KEY, v);
    } catch {
      // ignore: the choice still works for this session
    }
  },
  { immediate: true },
);

/**
 * Both languages side by side, so neither can be forgotten: tr("Book", "বুক করুন").
 * It reads the shared ref, so anything rendered with it changes when the language does.
 */
export const tr = (en: string, bn: string): string => (lang.value === "bn" ? bn : en);

/** Text that is kept in state (results, notices): a function, so it can still switch language. */
export type Text = () => string;

export function useLang() {
  return { lang };
}
