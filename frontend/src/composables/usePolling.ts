import { onMounted, onUnmounted, ref, shallowRef, type Ref } from "vue";
import { toApiError, type ApiError } from "./useApi";

/**
 * Call `fn` now and then every `intervalMs` while the component is mounted.
 * - setTimeout chain: the next call is scheduled only after the previous one finished,
 *   so a slow backend never gets overlapping requests.
 * - Pauses while the browser tab is hidden and fetches at once when it is visible again.
 * - Everything is cleaned up on unmount.
 */
export function usePolling<T>(fn: () => Promise<T>, intervalMs = 2000) {
  const data = shallowRef<T | null>(null) as Ref<T | null>;
  const error = ref<ApiError | null>(null);
  const loading = ref(false); // true only until the first result (or error) arrives
  const lastUpdated = ref<Date | null>(null);

  let timer: ReturnType<typeof setTimeout> | null = null;
  let running = false;
  let stopped = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const schedule = () => {
    clear();
    if (stopped || document.hidden) return;
    timer = setTimeout(tick, intervalMs);
  };

  async function tick(): Promise<void> {
    if (running || stopped) return;
    running = true;
    if (data.value === null && error.value === null) loading.value = true;
    try {
      data.value = await fn();
      error.value = null;
      lastUpdated.value = new Date();
    } catch (err) {
      error.value = toApiError(err);
    } finally {
      running = false;
      loading.value = false;
      schedule();
    }
  }

  const onVisibility = () => {
    if (document.hidden) clear();
    else void tick();
  };

  onMounted(() => {
    document.addEventListener("visibilitychange", onVisibility);
    void tick();
  });

  onUnmounted(() => {
    stopped = true;
    clear();
    document.removeEventListener("visibilitychange", onVisibility);
  });

  /** Fetch now (e.g. right after an action), then continue the normal interval. */
  const refresh = () => {
    clear();
    return tick();
  };

  return { data, error, loading, lastUpdated, refresh };
}
