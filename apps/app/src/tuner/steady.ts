/**
 * Tuner display deadband.
 *
 * Even after the pitch hook's median + One-Euro smoothing, the cents value still
 * drifts a cent or two frame-to-frame, which makes the needle/number twitch and
 * reads as "too sensitive". This holds the *displayed* reading steady until it
 * moves past a small threshold — so a held note sits still — while a real note
 * change (different pitch) always snaps through immediately. Display-only, so it
 * never affects scoring; the underlying reading is untouched.
 */
import type { NoteReading } from "../pitch/notes.ts";

/** Cents the reading must move (within the same note) before the readout updates. */
export const TUNER_DEADBAND_CENTS = 2;

/**
 * Decide what the tuner should show next. Returns `prev` unchanged (same object,
 * so React skips the re-render) when the new reading is within the deadband of
 * the current one and on the same note.
 */
export function nextDisplayReading(
  prev: NoteReading | null,
  next: NoteReading | null,
  deadband = TUNER_DEADBAND_CENTS,
): NoteReading | null {
  if (next === null) return null; // gated out -> blank
  if (prev === null) return next; // first reading -> show it
  if (prev.midi !== next.midi) return next; // changed note -> snap
  if (Math.abs(next.cents - prev.cents) >= deadband) return next; // moved enough
  return prev; // within deadband -> hold steady
}
