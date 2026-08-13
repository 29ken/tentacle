/**
 * What to actually DO about the note you're hearing.
 *
 * The meter answers "how wrong am I" — which is the right answer for a player
 * who already knows how to tune, and useless to a beginner. They can see they
 * are 30 cents flat and still not know which peg to touch or which way it goes.
 * This turns the same reading into an instruction.
 *
 * Two deliberate choices, both about not being confidently wrong:
 *
 * 1. It says TIGHTEN or LOOSEN, never "turn the peg clockwise". Which rotation
 *    raises the pitch depends on which side of the scroll the peg sits and how
 *    the string was wound, so a rotation instruction is right for half of them
 *    and backwards for the rest. Tighten/loosen is true for every peg on every
 *    one of the four instruments.
 *
 * 2. It sends small corrections to the FINE TUNER, not the peg. Nearly every
 *    school instrument has them, they are what they are for, and a beginner who
 *    reaches for a peg to fix 8 cents usually ends up further out than they
 *    started — or snaps the string.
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

export type TuneAction = "in-tune" | "tighten" | "loosen";
export type TuneTool = "peg" | "fine-tuner";

export interface TuneGuidance {
  action: TuneAction;
  /** Which control to reach for. Meaningless when already in tune. */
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

/** Strip the octave: the player thinks "the A string", not "A4". */
export function stringLabel(name: string): string {
  return name.replace(/\d+$/, "");
}

/**
 * The instruction for a reading. `cents` is signed: negative = flat (too low).
 */
export function guidance(cents: number, stringName: string): TuneGuidance {
  const label = stringLabel(stringName);
  const off = Math.abs(cents);

  if (off <= IN_TUNE_CENTS) {
    return { action: "in-tune", tool: "fine-tuner", label: `${label} is in tune`, cents };
  }

  const tool: TuneTool = off <= FINE_TUNER_CENTS ? "fine-tuner" : "peg";
  const where = tool === "fine-tuner" ? `${label} fine tuner` : `${label} peg`;

  // "A little" vs nothing: the size of the move matters more to a beginner than
  // the number does, and it's the difference between a nudge and a real turn.
  const amount = tool === "fine-tuner" ? " a little" : "";

  if (cents < 0) {
    return { action: "tighten", tool, label: `Too low — tighten the ${where}${amount}`, cents };
  }
  return { action: "loosen", tool, label: `Too high — loosen the ${where}${amount}`, cents };
}
