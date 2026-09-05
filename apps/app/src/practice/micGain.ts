/**
 * The input gain bow control uses on THIS device.
 *
 * A mic gain describes the phone, the room and how close the player stands — not
 * the person and not their account, so this is deliberately device-local and NOT
 * account-scoped: signing in on the same phone should keep it, and carrying it to a
 * different phone would be actively wrong. Guarded localStorage, like the other
 * small practice stores (useFoundation, dailyTarget).
 *
 * It is measured once on the first take (see BowCheck's pre-roll) and refreshed at
 * the end of every take, so a player who moves the phone converges after one run.
 */
import { canStore } from "../state/canStore.ts";
import { CAL_MAX_GAIN } from "./bowScore.ts";

const KEY = "tentacle.bow.micGain.v1";

/** The stored gain, or null when this device has never been measured. */
export function loadMicGain(): number | null {
  if (!canStore()) return null;
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const n = Number(raw);
    // A stored value out of range means a changed constant or a corrupted entry;
    // treating it as "never measured" re-runs the pre-roll, which is the safe read.
    return Number.isFinite(n) && n >= 1 && n <= CAL_MAX_GAIN ? n : null;
  } catch {
    return null;
  }
}

export function saveMicGain(gain: number): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(KEY, String(gain));
  } catch {
    /* private mode — this take is still calibrated, the next one re-measures */
  }
}
