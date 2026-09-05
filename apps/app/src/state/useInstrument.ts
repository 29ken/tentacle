/**
 * The player's instrument — a per-ACCOUNT setting (persisted) for the string
 * family Tentacle targets: violin, viola, cello, double bass.
 *
 * One choice here drives everything that used to assume "violin": the scale
 * section's default instrument + root, the practice drills (open-string scales in
 * the right register), and the clef/range hint sent to the OMR server so a part
 * written in alto/bass clef is read and range-checked correctly. All of which is
 * why it cannot be a device setting: onboarding is a device flag, so on a shared
 * iPad the cellist who signs in after a violinist is never asked, and gets violin
 * open-string drills and the wrong range checks.
 *
 * `STRING_INSTRUMENTS` is the canonical spec (open strings, clef, range, a
 * sensible default scale root). Guarded localStorage (no-ops under Node/vitest),
 * same pattern as state/useA4 and state/useAnalysisEngine.
 */
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

export type InstrumentId = "violin" | "viola" | "cello" | "bass";

export interface OpenString {
  /** Scientific-pitch name, e.g. "G3". */
  name: string;
  midi: number;
}

export interface StringInstrument {
  id: InstrumentId;
  name: string;
  /** Open strings, low → high. */
  strings: OpenString[];
  /** Clef the part is usually notated in (passed to OMR for the right reading). */
  clef: "treble" | "alto" | "bass";
  /** Lowest playable MIDI (the low open string). */
  low: number;
  /** Practical high ceiling in MIDI. */
  high: number;
  /** A sensible default scale root for this register (an open string). */
  defaultRoot: string;
}

// Open strings are the standard tunings; ranges mirror the server's OMR
// INSTRUMENT_RANGES (apps/server/app/omr/validators.py) so a piece flagged
// out-of-range on the device matches what the server validates.
export const STRING_INSTRUMENTS: StringInstrument[] = [
  {
    id: "violin",
    name: "Violin",
    clef: "treble",
    strings: [
      { name: "G3", midi: 55 },
      { name: "D4", midi: 62 },
      { name: "A4", midi: 69 },
      { name: "E5", midi: 76 },
    ],
    low: 55,
    high: 105,
    defaultRoot: "A",
  },
  {
    id: "viola",
    name: "Viola",
    clef: "alto",
    strings: [
      { name: "C3", midi: 48 },
      { name: "G3", midi: 55 },
      { name: "D4", midi: 62 },
      { name: "A4", midi: 69 },
    ],
    low: 48,
    high: 91,
    defaultRoot: "C",
  },
  {
    id: "cello",
    name: "Cello",
    clef: "bass",
    strings: [
      { name: "C2", midi: 36 },
      { name: "G2", midi: 43 },
      { name: "D3", midi: 50 },
      { name: "A3", midi: 57 },
    ],
    low: 36,
    high: 84,
    defaultRoot: "C",
  },
  {
    id: "bass",
    name: "Double bass",
    clef: "bass",
    strings: [
      { name: "E1", midi: 28 },
      { name: "A1", midi: 33 },
      { name: "D2", midi: 38 },
      { name: "G2", midi: 43 },
    ],
    low: 28,
    high: 67,
    defaultRoot: "G",
  },
];

const IDS = new Set<string>(STRING_INSTRUMENTS.map((i) => i.id));
const DEFAULT_ID: InstrumentId = "violin";
const KEY = "tentacle.instrument";

/** The instrument spec for an id (falls back to violin for an unknown id). */
export function instrumentSpec(id: string): StringInstrument {
  return STRING_INSTRUMENTS.find((i) => i.id === id) ?? STRING_INSTRUMENTS[0];
}

/** What this account actually chose, or null when it never has — the difference
 *  matters to absorbAnon, which must not overwrite a real choice with the
 *  device's, and cannot tell the two apart through the violin default. */
function storedInstrument(): InstrumentId | null {
  if (!canStore()) return null;
  try {
    const v = localStorage.getItem(scopedKey(KEY));
    return v && IDS.has(v) ? (v as InstrumentId) : null;
  } catch {
    return null;
  }
}

/** The persisted instrument id (or the default) — also readable outside React. */
export function loadInstrument(): InstrumentId {
  return storedInstrument() ?? DEFAULT_ID;
}

function persist(id: InstrumentId): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), id);
  } catch {
    /* ignore */
  }
}

interface InstrumentState {
  id: InstrumentId;
  /** The full spec for the current id (strings/clef/range/default root). */
  instrument: StringInstrument;
  setInstrument: (id: InstrumentId) => void;
}

export const useInstrument = create<InstrumentState>((set) => {
  const id = loadInstrument();
  return {
    id,
    instrument: instrumentSpec(id),
    setInstrument: (next) => {
      const id = IDS.has(next) ? next : DEFAULT_ID;
      persist(id);
      set({ id, instrument: instrumentSpec(id) });
    },
  };
});

accountScope.register({
  reload: () => {
    const id = loadInstrument();
    useInstrument.setState({ id, instrument: instrumentSpec(id) });
  },
  // An instrument picked at onboarding — which runs signed out — belongs to
  // whoever then signs in, but never over one the account has already chosen.
  absorbAnon: (readAnon) => {
    if (storedInstrument() !== null) return;
    const anon = readAnon(KEY);
    if (anon && IDS.has(anon)) useInstrument.getState().setInstrument(anon as InstrumentId);
  },
});
