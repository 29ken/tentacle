/**
 * The WHAT half of Fundamentals — a finite, named corpus of exercises you can look up.
 *
 * THE PROBLEM WITH SEARCHING A GENERATOR. `exercises.ts` can build roughly
 * 7 families × 18 types × 12 roots × octaves × register × direction. Putting a search
 * box in front of that space does not make it browsable — there is nothing to browse,
 * because no point in it has a name until you have already specified it. A search box
 * over a parameter space is just a form with extra steps, and the builder is already
 * that form.
 *
 * SO THIS MODULE ENUMERATES A CORPUS INSTEAD. It walks the parameter space ONCE, keeps
 * the combinations a teacher actually assigns, drops every one that does not physically
 * fit the player's instrument, and gives each survivor a name and a bag of search tags.
 * The result is ~500 named exercises per instrument — small enough to scan in a list,
 * big enough to contain what anyone will ask for, and each entry is a complete
 * `SheetExercise` rather than a hint you then have to configure.
 *
 * WHAT IS DELIBERATELY NOT HERE. The corpus is all *what* and no *how*: every entry is
 * the plain run, unshaped. Rhythm, bowing, note order and repeats come from
 * `shaping.ts` and are applied to whatever you picked — which is the whole point of
 * the split. Searching for "G major slurred in fours" would mean enumerating the
 * shaping space too, and that is the combinatorial explosion this module exists to
 * avoid. You find the exercise, then you shape it.
 *
 * Built lazily and memoised per instrument: nothing is computed until someone opens
 * the search, and a cellist never pays for the violin corpus.
 */
import type { ExerciseFamily } from "./exercises.ts";
import type { SheetExercise } from "./sheet.ts";
import { exerciseTitle } from "./sheet.ts";
import {
  ROOTS,
  SCALE_TYPES,
  buildScale,
  instrumentById,
  playableStartOctaves,
  type Instrument,
  type Root,
  type ScaleType,
} from "./scales.ts";
import { instrumentSpec } from "../state/useInstrument.ts";

/** One exercise you can find by name. */
export interface CatalogueEntry {
  /** Stable within a corpus — the exercise spec, flattened. */
  id: string;
  /** What it is called, e.g. "G Major · 3 oct". */
  name: string;
  /** The heading it files under, and the filter chip it answers to. */
  group: CatalogueGroup;
  family: ExerciseFamily;
  exercise: SheetExercise;
  /** A sensible starting tempo for this kind of exercise. */
  bpm: number;
  /** Normalised search tokens (see `normalise`). */
  tags: string[];
}

export type CatalogueGroup =
  | "Scales"
  | "Minor scales"
  | "Modes"
  | "Pentatonic & blues"
  | "Arpeggios"
  | "Double stops"
  | "Broken 3rds"
  | "Shifting"
  | "String crossing";

/** Filter chips, in the order they are offered. */
export const CATALOGUE_GROUPS: readonly CatalogueGroup[] = [
  "Scales",
  "Minor scales",
  "Modes",
  "Pentatonic & blues",
  "Arpeggios",
  "Double stops",
  "Broken 3rds",
  "Shifting",
  "String crossing",
];

/** Starting tempo by family — a double stop is not learned at scale tempo. */
const BPM: Partial<Record<ExerciseFamily, number>> = {
  scales: 80,
  arpeggios: 76,
  doubleStops: 56,
  brokenThirds: 72,
  shifting: 60,
  stringCrossing: 72,
};

/**
 * Fold a string into search tokens: accidental glyphs become the characters people
 * type ("F♯" → "f#", "B♭" → "bb"), everything else lowercases and splits on
 * punctuation. `#` survives tokenising because it is part of a note name.
 */
export function normalise(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/♯/g, "#")
    .replace(/♭/g, "b")
    .split(/[^a-z0-9#]+/)
    .filter(Boolean);
}

/** The other way to spell each black note, so "gb" finds F♯ and "d#" finds E♭. */
const ENHARMONIC: Record<string, string> = {
  "c#": "db",
  db: "c#",
  "d#": "eb",
  eb: "d#",
  "f#": "gb",
  gb: "f#",
  "g#": "ab",
  ab: "g#",
  "a#": "bb",
  bb: "a#",
};

/** Extra words that should find a type nobody spells out in full. */
const TYPE_ALIASES: Record<string, string[]> = {
  ionian: ["maj"],
  aeolian: ["min", "nat"],
  "harmonic-minor": ["min", "harm"],
  "melodic-minor": ["min", "mel"],
  "major-arp": ["maj", "triad"],
  "minor-arp": ["min", "triad"],
  "dominant7-arp": ["dom", "seventh", "7"],
  "diminished7-arp": ["dim", "seventh", "7"],
  "major-pentatonic": ["maj", "pent"],
  "minor-pentatonic": ["min", "pent"],
};

/** Words that should find a family. */
const FAMILY_WORDS: Record<ExerciseFamily, string[]> = {
  scales: ["scale", "scales"],
  arpeggios: ["arpeggio", "arpeggios", "arp", "broken", "chord"],
  doubleStops: ["double", "stop", "stops", "dbl"],
  brokenThirds: ["broken", "3rds", "thirds", "agility"],
  shifting: ["shift", "shifting", "position", "positions"],
  stringCrossing: ["string", "crossing", "crossings", "bariolage", "pedal"],
  pulse: ["pulse", "open"],
  foundation: ["foundation", "beginner", "first"],
};

const typeById = (id: string): ScaleType =>
  SCALE_TYPES.find((t) => t.id === id) ?? SCALE_TYPES[0];

/**
 * The lowest register this exercise actually fits on this instrument, or null when it
 * does not fit at all.
 *
 * Checked against the GENERATED notes rather than arithmetic on the root, because the
 * run is what has to be playable — `playableStartOctaves` falls back to "the root is
 * in range" when nothing fits, which would otherwise let a 3-octave cello scale into a
 * violinist's corpus.
 */
function lowestFittingOctave(
  root: Root,
  type: ScaleType,
  octaves: number,
  inst: Instrument,
): number | null {
  for (const start of playableStartOctaves(root, octaves, inst)) {
    const notes = buildScale(root, type, start, octaves, "up");
    if (notes.length === 0) continue;
    let lo = Infinity;
    let hi = -Infinity;
    for (const n of notes) {
      if (n.midi < lo) lo = n.midi;
      if (n.midi > hi) hi = n.midi;
    }
    if (lo >= inst.low && hi <= inst.high) return start;
  }
  return null;
}

function tagsFor(entry: Omit<CatalogueEntry, "tags">): string[] {
  const ex = entry.exercise;
  const type = typeById(ex.typeId);
  const tags = new Set<string>();
  for (const t of normalise(ex.rootName)) {
    tags.add(t);
    const alt = ENHARMONIC[t];
    if (alt) tags.add(alt);
  }
  for (const t of normalise(type.name)) tags.add(t);
  for (const t of TYPE_ALIASES[type.id] ?? []) tags.add(t);
  for (const t of FAMILY_WORDS[ex.family] ?? []) tags.add(t);
  for (const t of normalise(entry.group)) tags.add(t);
  tags.add(String(ex.octaves));
  tags.add("oct");
  tags.add("octave");
  tags.add("octaves");
  if (ex.interval) for (const t of normalise(ex.interval)) tags.add(t);
  if (ex.shiftPattern === "oneFinger") for (const t of ["one", "finger", "1"]) tags.add(t);
  if (ex.shiftPattern === "shiftReturn") for (const t of ["return"]) tags.add(t);
  return [...tags];
}

function entryId(ex: SheetExercise): string {
  return [
    ex.family,
    ex.rootName,
    ex.typeId,
    ex.octaves,
    ex.startOctave,
    ex.direction,
    ex.interval ?? "",
    ex.shiftPattern ?? "",
    ex.pedalMidi ?? "",
  ].join("|");
}

/** The named corpus for one instrument. */
function buildCatalogue(instrumentId: string): CatalogueEntry[] {
  const inst = instrumentById(instrumentId);
  const strings = instrumentSpec(instrumentId).strings;
  const out: CatalogueEntry[] = [];

  const add = (
    group: CatalogueGroup,
    family: ExerciseFamily,
    typeId: string,
    root: Root,
    octaves: number,
    extra: Partial<SheetExercise> = {},
  ) => {
    const start = lowestFittingOctave(root, typeById(typeId), octaves, inst);
    if (start == null) return;
    const exercise: SheetExercise = {
      family,
      rootName: root.name,
      typeId,
      octaves,
      startOctave: start,
      direction: "updown",
      ...extra,
    };
    const base: Omit<CatalogueEntry, "tags"> = {
      id: entryId(exercise),
      name: exerciseTitle(exercise, instrumentId),
      group,
      family,
      exercise,
      bpm: BPM[family] ?? 80,
    };
    out.push({ ...base, tags: tagsFor(base) });
  };

  for (const root of ROOTS) {
    // Scales and minor scales — the spine of the corpus, at every register that fits.
    for (const octaves of [1, 2, 3]) {
      add("Scales", "scales", "ionian", root, octaves);
      for (const id of ["aeolian", "harmonic-minor", "melodic-minor"]) {
        add("Minor scales", "scales", id, root, octaves);
      }
    }
    // Modes are learned an octave at a time.
    for (const id of ["dorian", "phrygian", "lydian", "mixolydian", "locrian"]) {
      add("Modes", "scales", id, root, 1);
    }
    for (const octaves of [1, 2]) {
      for (const id of ["major-pentatonic", "minor-pentatonic", "blues"]) {
        add("Pentatonic & blues", "scales", id, root, octaves);
      }
      for (const id of ["major-arp", "minor-arp", "dominant7-arp", "diminished7-arp"]) {
        add("Arpeggios", "arpeggios", id, root, octaves);
      }
      for (const id of ["ionian", "aeolian"]) {
        add("Broken 3rds", "brokenThirds", id, root, octaves);
      }
    }
    // Double stops and shifting stay at one octave — that is how they are drilled.
    for (const id of ["ionian", "aeolian"]) {
      for (const interval of ["thirds", "sixths", "octaves"] as const) {
        add("Double stops", "doubleStops", id, root, 1, { interval });
      }
    }
    add("Shifting", "shifting", "ionian", root, 1, { shiftPattern: "shiftReturn" });
    add("Shifting", "shifting", "ionian", root, 2, { shiftPattern: "oneFinger" });
    // One crossing drill per open string: the pedal IS the open string, so there are
    // exactly as many as the instrument has strings.
    for (const s of strings) {
      add("String crossing", "stringCrossing", "ionian", root, 1, { pedalMidi: s.midi });
    }
  }
  return out;
}

const CACHE = new Map<string, CatalogueEntry[]>();

/** The named corpus for an instrument, built once and reused. */
export function catalogueFor(instrumentId: string): CatalogueEntry[] {
  const hit = CACHE.get(instrumentId);
  if (hit) return hit;
  const built = buildCatalogue(instrumentId);
  CACHE.set(instrumentId, built);
  return built;
}

export interface CatalogueQuery {
  /** Free text — "g harmonic minor 2 oct", "f# thirds", "bariolage". */
  text?: string;
  /** Restrict to one heading, or null for all of them. */
  group?: CatalogueGroup | null;
}

/**
 * Search the corpus.
 *
 * Every query token must PREFIX-match at least one of an entry's tags, which is what
 * makes "g maj 3" find "G Major · 3 oct" without anyone typing the whole name. Entries
 * are ranked by how many tokens matched a tag exactly (so "b" prefers B over B♭), then
 * by the corpus order, which is already musically sensible — C before B, one octave
 * before three.
 */
export function searchCatalogue(
  entries: CatalogueEntry[],
  query: CatalogueQuery,
): CatalogueEntry[] {
  const tokens = normalise(query.text ?? "");
  const scoped = query.group ? entries.filter((e) => e.group === query.group) : entries;
  if (tokens.length === 0) return scoped;

  const scored: { entry: CatalogueEntry; exact: number; order: number }[] = [];
  scoped.forEach((entry, order) => {
    let exact = 0;
    for (const token of tokens) {
      const hit = entry.tags.some((tag) => tag === token);
      if (hit) {
        exact++;
        continue;
      }
      if (!entry.tags.some((tag) => tag.startsWith(token))) return; // token unmatched
    }
    scored.push({ entry, exact, order });
  });

  scored.sort((a, b) => b.exact - a.exact || a.order - b.order);
  return scored.map((s) => s.entry);
}
