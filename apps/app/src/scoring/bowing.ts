/**
 * String-crossing hints from the graded score. First-position heuristic: a note
 * sits on the highest string of the player's instrument whose open pitch it
 * reaches (callers pass the open strings; violin is only the default); consecutive
 * sounding notes on different strings are a crossing, and a crossing that skips
 * a string is the genuinely awkward kind. Correlating crossings with the take's
 * misses turns decoration into coaching ("most of your misses land right after
 * a crossing"). Bow-direction (down/up) marks are deliberately NOT inferred:
 * the graded payload carries no slur data, and naive alternation would mislead.
 */
import type { NoteResult } from "../api/client.ts";

/** Violin open strings, low to high (G3 D4 A4 E5), as MIDI numbers. */
export const VIOLIN_OPENS = [55, 62, 69, 76];

/** Nearest MIDI note for a frequency (rounding absorbs A4 = 440-vs-442 drift). */
export function midiOf(hz: number): number | null {
  if (!(hz > 0)) return null;
  return Math.round(69 + 12 * Math.log2(hz / 440));
}

/** Index of the string a note defaults to (the highest string at/below the
 *  pitch — the first-position choice), or null below the instrument's range. */
export function stringFor(midi: number, opens: number[] = VIOLIN_OPENS): number | null {
  let idx: number | null = null;
  for (let i = 0; i < opens.length; i++) if (midi >= opens[i]) idx = i;
  return idx;
}

export interface CrossingHints {
  /** Sounding-note transitions that change string. */
  crossings: number;
  /** Crossings that skip at least one string. */
  hops: number;
  /** Off/missed notes landing right after a crossing. */
  missesAfterCrossing: number;
  totalMisses: number;
  /** Measures (deduped, ascending) where a crossing was followed by a miss. */
  troubleMeasures: number[];
}

/** Walk the take in score order and tally crossings and their fallout. Null for
 *  takes too short to say anything. String choice is a heuristic — position work
 *  can play the same pitch elsewhere — so hints are phrased as tendencies. */
export function crossingHints(
  notes: NoteResult[],
  opens: number[] = VIOLIN_OPENS,
): CrossingHints | null {
  const sounding = notes
    .filter((n) => n.pitch_name !== "rest" && n.beat_start != null)
    .sort((a, b) => (a.beat_start ?? 0) - (b.beat_start ?? 0));
  if (sounding.length < 4) return null;
  let prev: number | null = null;
  let crossings = 0;
  let hops = 0;
  let missesAfterCrossing = 0;
  let totalMisses = 0;
  const trouble = new Set<number>();
  for (const n of sounding) {
    const midi = midiOf(n.target_hz);
    const string = midi == null ? null : stringFor(midi, opens);
    const miss = n.grade === "yellow" || n.grade === "red" || n.grade === "missing";
    if (miss) totalMisses += 1;
    if (string != null && prev != null && string !== prev) {
      crossings += 1;
      if (Math.abs(string - prev) >= 2) hops += 1;
      if (miss) {
        missesAfterCrossing += 1;
        if (n.measure != null) trouble.add(n.measure);
      }
    }
    if (string != null) prev = string;
  }
  return {
    crossings,
    hops,
    missesAfterCrossing,
    totalMisses,
    troubleMeasures: [...trouble].sort((a, b) => a - b),
  };
}

/** True when the crossing↔miss correlation is strong enough to say out loud. */
export function crossingTrouble(h: CrossingHints): boolean {
  return h.totalMisses >= 3 && h.missesAfterCrossing >= 2 && h.missesAfterCrossing / h.totalMisses >= 0.4;
}
