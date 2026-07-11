/**
 * Is localStorage usable here? False in Node/vitest, and in a browser that has disabled
 * storage (where merely touching `localStorage` can throw).
 *
 * This exact function was copy-pasted into 21 modules. Most call sites also wrap the
 * access in try/catch — which already catches what this pre-empts — but not all of them
 * do (usePracticeSet reads without one), so the guard stays; only the duplication goes.
 */
export function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}
