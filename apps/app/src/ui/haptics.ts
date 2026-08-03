/**
 * Thin wrapper over @capacitor/haptics. Every call is fire-and-forget and
 * guarded — haptics are a nicety, never worth an error — and they no-op
 * gracefully on the web (the plugin falls back to the Vibration API where it
 * exists, and to nothing where it doesn't).
 *
 * The functions are named for *what happened*, not for how strong the buzz is,
 * so call sites read as intent and the strengths stay tunable in one place.
 * Pick by how often the interaction fires:
 *
 *  • `tapLight` — routine, high-frequency taps (a switch, a chip, a tab). Light
 *    on purpose: this is the one that fires hundreds of times a session, and a
 *    heavy tick here is what makes an app feel noisy rather than responsive.
 *  • `impactMedium` — a discrete commitment (a hold engaging, a destructive
 *    confirm). Rare enough to afford the weight.
 *  • `notifySuccess` / `notifyWarning` / `notifyError` — the *outcome* of
 *    something the user waited on. These are the distinctive multi-tap patterns
 *    iOS reserves for results, so never spend one on an ordinary press.
 *  • `selectionStart` / `selectionChanged` / `selectionEnd` — a continuous
 *    scrub across discrete options (the nav's slide-to-pick).
 */
import { Haptics, ImpactStyle, NotificationType } from "@capacitor/haptics";

/** A light tick — the default for an ordinary tap (switch, chip, tab). */
export function tapLight(): void {
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => {});
}

/** A firm tap — e.g. confirming a press-and-hold engaged. */
export function impactMedium(): void {
  void Haptics.impact({ style: ImpactStyle.Medium }).catch(() => {});
}

/** Something finished the way the user hoped (saved, graded, unlocked). */
export function notifySuccess(): void {
  void Haptics.notification({ type: NotificationType.Success }).catch(() => {});
}

/** Something needs attention but isn't a failure (offline, nothing to submit). */
export function notifyWarning(): void {
  void Haptics.notification({ type: NotificationType.Warning }).catch(() => {});
}

/** Something the user asked for failed. */
export function notifyError(): void {
  void Haptics.notification({ type: NotificationType.Error }).catch(() => {});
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
