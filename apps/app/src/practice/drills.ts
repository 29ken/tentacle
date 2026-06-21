/**
 * Practice drill + exercise definitions (Phase 3).
 *
 * Drills are generated per instrument from its open strings: a one-octave major
 * scale rooted on each lower string, a two-octave scale from the lowest string,
 * and long-tone holds on the middle strings — so a cellist gets cello-register
 * scales, a bassist gets bass ones, not the violin set everyone used to share.
 * Note sequences are plain scientific note names; target frequencies are derived
 * from the player's A4 via pitch/notes. The same sequences feed both the
 * self-paced practice drills and the tempo-driven live scorer.
 */
import {
  STRING_INSTRUMENTS,
  instrumentSpec,
  type StringInstrument,
} from "../state/useInstrument.ts";
import { buildScale, rootByName, scaleTypeById } from "../scales/scales.ts";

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

const MAJOR = scaleTypeById("ionian");

/** A built scale note → a parseable scientific name (e.g. "F#4"). Major scales
 *  only ever need a single sharp/flat, which pitch/notes.midiFromName accepts. */
function sciName(n: { step: string; alter: number; octave: number }): string {
  const acc = n.alter > 0 ? "#".repeat(n.alter) : n.alter < 0 ? "b".repeat(-n.alter) : "";
  return `${n.step}${acc}${n.octave}`;
}

/** Major scale note names from `rootName` at `startOctave`, over `octaves`. */
function majorScale(rootName: string, startOctave: number, octaves: number): string[] {
  return buildScale(rootByName(rootName), MAJOR, startOctave, octaves, "up").map(sciName);
}

/** Open-string name (always a natural, e.g. "G3") → root letter + octave. */
function parseString(name: string): { root: string; octave: number } {
  const m = /^([A-G])(\d+)$/.exec(name);
  return m ? { root: m[1], octave: Number(m[2]) } : { root: "A", octave: 4 };
}

/** Build the drill set for one instrument from its open strings. */
function buildDrills(inst: StringInstrument): Drill[] {
  const drills: Drill[] = [];
  const strings = inst.strings;

  // One-octave major scale rooted on each of the three lower strings.
  for (const s of strings.slice(0, 3)) {
    const { root, octave } = parseString(s.name);
    drills.push({
      id: `${inst.id}-${root.toLowerCase()}maj-1oct`,
      name: `${root} major scale (1 octave)`,
      kind: "sequence",
      notes: majorScale(root, octave, 1),
      bpm: 80,
      description: `One octave from the open ${s.name} string.`,
    });
  }

  // Two-octave scale from the lowest string — string crossings and shifting.
  const lowest = strings[0];
  const low = parseString(lowest.name);
  drills.push({
    id: `${inst.id}-${low.root.toLowerCase()}maj-2oct`,
    name: `${low.root} major scale (2 octaves)`,
    kind: "sequence",
    notes: majorScale(low.root, low.octave, 2),
    bpm: 90,
    description: `Two octaves from the lowest string (${lowest.name}) — crosses all four strings.`,
  });

  // Long-tone holds on the two middle strings (bow + intonation control).
  for (const s of [strings[1], strings[2]]) {
    drills.push({
      id: `${inst.id}-hold-${s.name.toLowerCase()}`,
      name: `Hold ${s.name} in tune`,
      kind: "sustain",
      notes: [s.name],
      holdSeconds: 5,
      bpm: 60,
      description: `Long-tone control on the open ${s.name}.`,
    });
  }

  return drills;
}

const DRILLS_BY_INSTRUMENT: Record<string, Drill[]> = Object.fromEntries(
  STRING_INSTRUMENTS.map((inst) => [inst.id, buildDrills(inst)]),
);

/** The drills for an instrument id (falls back to violin for an unknown id). */
export function drillsForInstrument(id: string): Drill[] {
  return DRILLS_BY_INSTRUMENT[id] ?? DRILLS_BY_INSTRUMENT[instrumentSpec(id).id];
}

/** Violin drills — the back-compatible default export for non-instrument callers. */
export const DRILLS: Drill[] = drillsForInstrument("violin");

/** Resolve a drill by id across every instrument's set. */
export function drillById(id: string): Drill | undefined {
  for (const list of Object.values(DRILLS_BY_INSTRUMENT)) {
    const found = list.find((d) => d.id === id);
    if (found) return found;
  }
  return undefined;
}
