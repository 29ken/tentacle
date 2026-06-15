/**
 * Thin wrapper over @capacitor/haptics. Every call is fire-and-forget and
 * guarded — haptics are a nicety, never worth an error — and they no-op
 * gracefully on the web (the plugin falls back to the Vibration API where it
 * exists, and to nothing where it doesn't).
 */
import { Haptics, ImpactStyle } from "@capacitor/haptics";

/** A firm tap — e.g. confirming a press-and-hold engaged. */
export function impactMedium(): void {
  void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
}

/** Begin a selection "scrub" (pairs with selectionChanged / selectionEnd). */
export function selectionStart(): void {
  void Haptics.selectionStart().catch(() => {});
}

/** A light tick as the highlighted selection moves to a new item. */
export function selectionChanged(): void {
  void Haptics.selectionChanged().catch(() => {});
}

/** Finish a selection scrub. */
export function selectionEnd(): void {
  void Haptics.selectionEnd().catch(() => {});
}
