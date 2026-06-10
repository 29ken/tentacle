/**
 * Practice drill + exercise definitions (Phase 3).
 *
 * Note sequences are plain scientific note names; target frequencies are derived
 * from the player's A4 via pitch/notes. The same sequences feed both the
 * self-paced practice drills and the tempo-driven live scorer.
 */

export type DrillKind = "sequence" | "sustain";

export interface Drill {
  id: string;
  name: string;
  kind: DrillKind;
  /** Ordered note names, e.g. ["D4","E4",...]. */
  notes: string[];
  /** For "sustain" drills: seconds to hold the (single) note in tune. */
  holdSeconds?: number;
  /** Suggested tempo (used by the live scorer). */
  bpm: number;
  description: string;
}

// One- and two-octave scales in common violin/viola-friendly keys, plus a
// held-note intonation drill. All within the open-string range.
export const DRILLS: Drill[] = [
  {
    id: "dmaj-1oct",
    name: "D major scale (1 octave)",
    kind: "sequence",
    notes: ["D4", "E4", "F#4", "G4", "A4", "B4", "C#5", "D5"],
    bpm: 80,
    description: "The first scale most string players learn. Bottom string territory.",
  },
  {
    id: "gmaj-1oct",
    name: "G major scale (1 octave)",
    kind: "sequence",
    notes: ["G3", "A3", "B3", "C4", "D4", "E4", "F#4", "G4"],
    bpm: 80,
    description: "Starts on the violin's lowest open string (G3).",
  },
  {
    id: "amaj-1oct",
    name: "A major scale (1 octave)",
    kind: "sequence",
    notes: ["A3", "B3", "C#4", "D4", "E4", "F#4", "G#4", "A4"],
    bpm: 80,
    description: "Three sharps; good half-step placement practice.",
  },
  {
    id: "gmaj-2oct",
    name: "G major scale (2 octaves)",
    kind: "sequence",
    notes: [
      "G3", "A3", "B3", "C4", "D4", "E4", "F#4", "G4",
      "A4", "B4", "C5", "D5", "E5", "F#5", "G5",
    ],
    bpm: 90,
    description: "Crosses all four strings — shifting and string crossings.",
  },
  {
    id: "hold-a4",
    name: "Hold A4 in tune",
    kind: "sustain",
    notes: ["A4"],
    holdSeconds: 5,
    bpm: 60,
    description: "Sustain the tuning A (440) dead-center for 5 seconds.",
  },
  {
    id: "hold-d4",
    name: "Hold D4 in tune",
    kind: "sustain",
    notes: ["D4"],
    holdSeconds: 5,
    bpm: 60,
    description: "Long-tone control on the open D.",
  },
];

export function drillById(id: string): Drill | undefined {
  return DRILLS.find((d) => d.id === id);
}
