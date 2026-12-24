import { ref, watch } from "vue";

const STORAGE_KEY = "frostlane.operator";
const DEFAULT_NAME = "Dispatcher 1"; // so a first-time user can approve without setup

// localStorage can throw (private mode, disabled storage): never let that break the app.
function load(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? DEFAULT_NAME;
  } catch {
    return DEFAULT_NAME;
  }
}

// Module-level ref: every component shares the same operator name.
const operator = ref(load());

watch(operator, (v) => {
  try {
    localStorage.setItem(STORAGE_KEY, v);
  } catch {
    // ignore: the name still works for this session
  }
});

export function useOperator() {
  return { operator };
}
