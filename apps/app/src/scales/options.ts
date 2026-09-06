/**
 * The Fundamentals dropdown vocabulary — which exercise families are offered, which
 * base scale/arpeggio types each one accepts, and what to call them.
 *
 * Lifted out of `ScalePractice` so the sheet builder can show the SAME set of
 * choices without a second, silently diverging copy. `setups.ts` already had to
 * mirror this list by hand to validate stored set-ups, and a family that appears in
 * one place but not another restores a dropdown with nothing selected — so there is
 * one list, and it lives here.
 */
import { SCALE_TYPES } from "./scales.ts";
import type { Root } from "./scales.ts";
import type { DoubleStopInterval, ExerciseFamily, ShiftPattern } from "./exercises.ts";

// Scale/mode types stay grouped for the dropdown's section headings; arpeggios are
// their own flat list; the derived technique families run over a major/minor base.
const ARP_GROUP = "Arpeggios";
const GROUPS = [...new Set(SCALE_TYPES.map((t) => t.group))];
export const SCALE_OPTIONS = GROUPS.filter((g) => g !== ARP_GROUP).flatMap((g) =>
  SCALE_TYPES.filter((t) => t.group === g).map((t) => ({ value: t.id, label: t.name, group: g })),
);
export const ARP_OPTIONS = SCALE_TYPES.filter((t) => t.group === ARP_GROUP).map((t) => ({
  value: t.id,
  label: t.name,
}));
// Double stops / broken 3rds / shifting are generated from a diatonic base — the
// major & minor scales only (thirds/sixths/octaves are undefined on chromatic sets).
export const DIATONIC_OPTIONS = SCALE_TYPES.filter(
  (t) => t.group === "Major" || t.group === "Minor",
).map((t) => ({ value: t.id, label: t.name }));
export const DEFAULT_SCALE_TYPE = "ionian";
export const DEFAULT_ARP_TYPE = ARP_OPTIONS[0]?.value ?? "major-arp";

/** The generated Fundamentals families, in the order they're offered. */
export const FAMILY_OPTIONS: { value: ExerciseFamily; label: string }[] = [
  { value: "scales", label: "Scales" },
  { value: "arpeggios", label: "Arpeggios" },
  { value: "doubleStops", label: "Double stops" },
  { value: "brokenThirds", label: "Broken 3rds" },
  { value: "shifting", label: "Shifting" },
  { value: "stringCrossing", label: "String crossing" },
  { value: "pulse", label: "Open-string pulse" },
];
export const INTERVAL_OPTIONS: { value: DoubleStopInterval; label: string }[] = [
  { value: "thirds", label: "Thirds" },
  { value: "sixths", label: "Sixths" },
  { value: "octaves", label: "Octaves" },
];
export const SHIFT_OPTIONS: { value: ShiftPattern; label: string }[] = [
  { value: "shiftReturn", label: "Shift & return" },
  { value: "oneFinger", label: "One-finger scale" },
];

/** Base scale/arpeggio dropdown options for a family. */
export function typeOptionsFor(family: ExerciseFamily) {
  if (family === "arpeggios") return ARP_OPTIONS;
  if (family === "scales") return SCALE_OPTIONS;
  return DIATONIC_OPTIONS;
}

/** Label for the base-type dropdown, per family. */
export function baseTypeLabel(family: ExerciseFamily): string {
  if (family === "arpeggios") return "Arpeggio";
  if (family === "scales") return "Scale / mode";
  return "Base scale";
}

/** A valid default base type when switching into a family. */
export function defaultTypeFor(family: ExerciseFamily): string {
  return family === "arpeggios" ? DEFAULT_ARP_TYPE : DEFAULT_SCALE_TYPE;
}

// Root pitch class, to pick a musical open-string pedal for string crossing.
const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
function rootPc(root: Root): number {
  return (((LETTER_PC[root.letter] + root.alter) % 12) + 12) % 12;
}

/** Default string-crossing pedal: the highest open string that's a tonic or
 *  dominant of the key (a chord tone), else the 2nd-lowest string. Shared with the
 *  sheet builder for the same reason the dropdowns above are: the pedal has to be an
 *  OPEN string or the drill contains no crossing at all, and a second copy of that
 *  rule was exactly the divergence this file exists to prevent. */
export function defaultPedal(strings: readonly { midi: number }[], root: Root): number {
  const pc = rootPc(root);
  const chordTone = [...strings]
    .reverse()
    .find((s) => s.midi % 12 === pc || s.midi % 12 === (pc + 7) % 12);
  return chordTone?.midi ?? strings[Math.min(1, strings.length - 1)]?.midi ?? 55;
}
