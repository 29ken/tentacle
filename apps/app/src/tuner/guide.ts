/**
 * What to actually DO about the note you're hearing.
 *
 * The meter answers "how wrong am I" — the right answer for a player who
 * already knows how to tune, and useless to a beginner. They can see they are
 * 30 cents flat and still not know which peg to touch or which way it goes.
 * This turns the same reading into an instruction, rendered over a drawing of
 * the instrument (GuidedTune) with the control they need lit up.
 *
 * Direction is told two different ways, on purpose:
 *
 * * A FINE TUNER is a screw, so rotation is unambiguous: righty-tighty, for
 *   every fine tuner on every instrument. The label says "to the right".
 * * A PEG is not. Which rotation raises pitch depends on which side of the
 *   scroll it sits, so the label says TIGHTEN or LOOSEN — true for every peg —
 *   and the DRAWING carries the direction as an arrow on the correct side.
 *
 * Small corrections go to the fine tuner when the instrument has them: nearly
 * every school instrument does, they are what they are for, and a beginner who
 * reaches for a peg to fix 8 cents usually ends up further out than they
 * started — or snaps the string.
 */
import type { StringInstrument } from "../state/useInstrument.ts";

/** Within this, call it in tune and stop giving instructions. */
export const IN_TUNE_CENTS = 5;
/**
 * Under this, a fine tuner is the right tool; past it, the peg.
 *
 * A fine tuner's whole range is roughly a semitone on a violin E, much less on
 * the lower strings, so "a bit out" is exactly what it's for. 25 cents is about
 * where turning it stops being enough.
 */
export const FINE_TUNER_CENTS = 25;
/**
 * From here out, the note is more likely a DIFFERENT string than this one out
 * of tune, and no peg gets named.
 *
 * Adjacent open strings sit a fifth apart (a fourth on a bass), so a pinned E
 * with the A sounding — the wrong string under the bow, a double stop — reads
 * as 700 cents flat, and "tighten the E peg" is an instruction the reading will
 * never reward: the E is not the note being heard, so tightening it changes
 * nothing, and a beginner who keeps going snaps it. Under 400 the string can
 * still be the one pinned, just slack; past it, nothing here has earned the
 * right to point at a peg. The number is still shown, so a string that IS that
 * far out is not hidden — only unguided.
 */
export const FAR_OFF_CENTS = 400;

export type TuneAction = "in-tune" | "tighten" | "loosen" | "unsure";
export type TuneTool = "peg" | "fine-tuner";

export interface TuneGuidance {
  action: TuneAction;
  /** Which control to reach for. Meaningless when already in tune or unsure. */
  tool: TuneTool;
  /** One line, plain enough for an eleven-year-old. */
  label: string;
  /** How far out, for the meter that sits under the instruction. */
  cents: number;
}

/** The open string a heard pitch is nearest to, or null when it's nowhere near
 *  one — a player noodling mid-piece shouldn't drag the guide around. */
export function nearestString(
  midiHeard: number | null,
  instrument: StringInstrument,
): { name: string; midi: number } | null {
  if (midiHeard == null) return null;
  let best: { name: string; midi: number } | null = null;
  let bestGap = Infinity;
  for (const s of instrument.strings) {
    const gap = Math.abs(s.midi - midiHeard);
    if (gap < bestGap) {
      best = s;
      bestGap = gap;
    }
  }
  // A whole tone away is a stopped note, not a slack string, so say nothing
  // rather than point at the wrong peg. 1.5 still catches a string sitting a
  // semitone flat, which is normal out of a case.
  //
  // This is only the auto-pick: the player can tap the string they're tuning,
  // and that choice wins — which is what covers an instrument so far out that
  // nothing here would guess right.
  return best !== null && bestGap <= 1.5 ? best : null;
}

/**
 * The string the guide is actually tuning: a tap wins, else a note near enough
 * to an open string to name one (nearestString). Null when there is neither.
 *
 * The drawing still needs a string to light up and falls back to the lowest so
 * it is never empty — but a hum or a stopped note with nothing pinned has no
 * string behind it, and measuring it against that fallback is what produces a
 * confident "loosen the G peg" about a string nobody is playing.
 */
export function tuningTarget(
  midiHeard: number | null,
  pinnedMidi: number | null,
  instrument: StringInstrument,
): { name: string; midi: number } | null {
  return (
    instrument.strings.find((s) => s.midi === pinnedMidi) ??
    nearestString(midiHeard, instrument)
  );
}

/** Strip the octave: the player thinks "the A string", not "A4". */
export function stringLabel(name: string): string {
  return name.replace(/\d+$/, "");
}

/**
 * The instruction for a reading. `cents` is signed: negative = flat (too low).
 * `fineTuners` — whether this instrument has them (the player's own toggle);
 * without them every correction is a peg correction.
 */
export function guidance(
  cents: number,
  stringName: string,
  fineTuners = true,
  /** The E string keeps its fine tuner even when the toggle is off — a violin
   *  E is steel and virtually always carries one; many won't hold tune from the
   *  peg at all. VIOLIN-ONLY: the caller must pass false for anything else
   *  (a double bass's lowest string is also lettered E). */
  eStringAlways = false,
): TuneGuidance {
  const label = stringLabel(stringName);
  const off = Math.abs(cents);

  if (off <= IN_TUNE_CENTS) {
    return { action: "in-tune", tool: "fine-tuner", label: `${label} is in tune`, cents };
  }

  // Only a pinned string can be this far out (the auto-pick names nothing past
  // a semitone and a half), and a pin is a promise to grade whatever is heard
  // against that string — which is exactly wrong when it is another string.
  if (off >= FAR_OFF_CENTS) {
    return {
      action: "unsure",
      tool: "peg",
      label: `That doesn't sound like the ${label} string — bow the open ${label} by itself`,
      cents,
    };
  }

  const hasFineTuner = fineTuners || (eStringAlways && label === "E");
  const tool: TuneTool = hasFineTuner && off <= FINE_TUNER_CENTS ? "fine-tuner" : "peg";

  if (tool === "fine-tuner") {
    // A screw: rotation is safe to name, and "which way do I twist" is the
    // whole question. Righty-tighty raises pitch on every fine tuner made.
    return cents < 0
      ? {
          action: "tighten",
          tool,
          label: `Too low — turn the ${label} fine tuner to the right a little`,
          cents,
        }
      : {
          action: "loosen",
          tool,
          label: `Too high — turn the ${label} fine tuner to the left a little`,
          cents,
        };
  }

  // A peg: tighten/loosen only. The drawing shows the way with an arrow on the
  // correct side; naming a rotation here would be right for half the pegs on
  // the instrument and backwards for the rest.
  return cents < 0
    ? { action: "tighten", tool, label: `Too low — tighten the ${label} peg`, cents }
    : { action: "loosen", tool, label: `Too high — loosen the ${label} peg`, cents };
}
