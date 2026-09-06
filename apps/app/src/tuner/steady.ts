/**
 * Tuner display deadband.
 *
 * Even after the pitch hook's median + One-Euro smoothing, the cents value still
 * drifts a cent or two frame-to-frame, which makes the needle/number twitch and
 * reads as "too sensitive". This holds the *displayed* reading steady until it
 * moves past a small threshold — so a held note sits still — while a real note
 * change (different pitch) always snaps through immediately. Display-only, so it
 * never affects scoring; the underlying reading is untouched.
 *
 * Every function here returns `prev` UNCHANGED (the same object, the same
 * number) when nothing visible moved, which is what lets usePitch write its
 * display state through them and have React skip the render entirely.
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

/** Clarity (0-1) the signal bar must move before the readout updates. The bar is
 *  a rounded percentage, and the detector's clarity wobbles a fraction of a
 *  percent on every hop — without a step of its own it alone would re-render the
 *  view at the frame rate however still the note is held. */
export const CLARITY_DEADBAND = 0.02;

/** The deadband for the clarity bar. Same contract as nextDisplayReading: `prev`
 *  back until the value moves a step the bar could actually show. */
export function nextDisplayClarity(prev: number, next: number, deadband = CLARITY_DEADBAND): number {
  return Math.abs(next - prev) < deadband ? prev : next;
}
