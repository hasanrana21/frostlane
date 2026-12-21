// crypto.randomUUID only exists on secure origins (https or localhost),
// so fall back to a random string when the console is opened over plain http.
export function newKey(prefix = "ui"): string {
  const rnd =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${rnd}`;
}
