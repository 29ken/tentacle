/**
 * The studio shield — what happens when the player leaves Tentacle for another
 * app mid-session.
 *
 * iOS gives an ordinary app exactly two levers against a social-media detour,
 * and this file is the weaker, always-available one: notice the excursion, call
 * the player back, and account for the time on their return. The strong lever —
 * locking the phone to Tentacle outright — is `useSessionLock` /
 * PracticeLockPlugin, and it needs an entitlement Apple has not granted us (see
 * state/practiceLock.ts). Shielding *named* apps ("block Instagram, allow
 * Messages") is a third lever we cannot pull at all: that is Screen Time's
 * ManagedSettings, gated behind the Family Controls entitlement.
 *
 * The rule is a pure reducer so the awkward cases — iOS firing both
 * `appStateChange` and `visibilitychange` for one trip to the home screen, a
 * clock that moves backwards under us — are settled by a table instead of
 * inferred from a running phone. `useStudioShield` runs the effects.
 */

/** How long an excursion must run before the OS notification fires. Under a
 *  minute is a glance at a text, not a detour worth interrupting. */
export const NUDGE_AFTER_MS = 60_000;

/** …and the same line for reporting the trip on return, so a player who was
 *  nudged always learns why, and one who wasn't is never nagged. */
export const AWAY_NOTE_MS = 60_000;

export interface ShieldState {
  /** Epoch ms the app went to the background; null while we're on screen. */
  leftAt: number | null;
  /** The last excursion worth reporting, in ms. 0 = nothing to say. */
  awayMs: number;
}

export type ShieldEvent = { kind: "left"; at: number } | { kind: "returned"; at: number };

/** What the caller must do to the OS queue. The reducer never touches it itself. */
export type ShieldEffect = "schedule-nudge" | "cancel-nudge" | "none";

export function emptyShield(): ShieldState {
  return { leftAt: null, awayMs: 0 };
}

/**
 * Advance the shield by one event.
 *
 * Duplicate events are the whole reason this is a reducer. On iOS a single trip
 * to the home screen fires `appStateChange(false)` *and* `visibilitychange`, and
 * a naive handler would reschedule the nudge on the second one — pushing it a
 * further minute out every time the OS is chatty, so the notification that is
 * supposed to arrive a minute in never arrives at all. A repeat "left" is
 * therefore ignored outright, and a repeat "returned" keeps the excursion the
 * first one measured rather than blanking the banner it just raised.
 */
export function shieldStep(
  state: ShieldState,
  event: ShieldEvent,
): { state: ShieldState; effect: ShieldEffect } {
  if (event.kind === "left") {
    if (state.leftAt !== null) return { state, effect: "none" };
    return { state: { leftAt: event.at, awayMs: state.awayMs }, effect: "schedule-nudge" };
  }
  if (state.leftAt === null) return { state, effect: "none" };
  // A clock that jumped backwards (a manual time change, an NTP correction)
  // would otherwise report a negative span — or, once clamped, a suspiciously
  // round one. Anything that isn't a full minute forward reads as "nothing to
  // say", which is also what a genuine ten-second glance gets.
  const span = event.at - state.leftAt;
  const away = span >= AWAY_NOTE_MS ? span : 0;
  return { state: { leftAt: null, awayMs: away }, effect: "cancel-nudge" };
}

/** "4 min" / "1 h 12 min" — the shield's own short form, for one line of copy. */
export function awayLabel(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const rest = mins % 60;
  return rest === 0 ? `${h} h` : `${h} h ${rest} min`;
}
