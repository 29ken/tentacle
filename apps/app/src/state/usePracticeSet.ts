/**
 * The player's daily PRACTICE SET — an ordered routine shown on the home screen,
 * replacing the single "daily scales" prompt. Each step opens an activity:
 *
 *   tuning — tune up first (the Tuner)
 *   warmup — open strings & bow control (BowCheck, on-device tone analysis)
 *   scales — scales & arpeggios (the Scales section)
 *   piece  — the player's OWN piece (uploaded MusicXML), graded play-along
 *
 * New players get a sensible default routine; it's fully editable (reorder, add,
 * remove, rename) and the piece step holds an uploaded MusicXML. Persisted in
 * localStorage (guarded, same pattern as state/useA4) so the routine sticks.
 */
import { create } from "zustand";
import type { LibraryScore } from "../api/client.ts";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";

export type StepKind = "tuning" | "warmup" | "scales" | "piece";

const KINDS: StepKind[] = ["tuning", "warmup", "scales", "piece"];

/**
 * The music behind a `piece` step when it was chosen from the LIBRARY — a
 * REFERENCE to the library document, never a copy of it.
 *
 * That distinction is the point: the step used to inline the MusicXML it was
 * given, so a piece renamed, re-downloaded or deleted in the Library left the
 * routine holding a stale private copy under an old name. Holding the document
 * key means the step and the Library are the same piece, and the bytes are
 * fetched the way every other reader fetches them (offline pin first).
 */
export interface PieceRef {
  /** The library document's key — see library/libraryDocs.ts (`pieceKey`,
   *  `scan:<id>`, `sheet:<id>`). Identity, so the step can be reconciled with
   *  the library list it came from. */
  docKey: string;
  /** score = notation (graded play-along); pdf = a scan, opened in the reader. */
  kind: "score" | "pdf";
  /** kind === "score": the row the play screen opens, exactly as the Library
   *  hands it over — so a step opens through the same door as picking the piece
   *  out of the Library by hand. */
  score?: LibraryScore;
  /** kind === "pdf": the scan's content id (`SavedImport.id`) for the reader. */
  scanId?: string;
}

export interface PracticeStep {
  id: string;
  kind: StepKind;
  /** Shown on the home card; user-editable. */
  label: string;
  /** For a `piece` step: MusicXML uploaded straight from the device. Library
   *  picks use `piece` instead — see PieceRef for why they are not inlined. */
  pieceXml?: string;
  pieceTitle?: string;
  /** For a `piece` step filled from the library: which document it points at. */
  piece?: PieceRef;
}

/** Is this step ready to start? Only a `piece` step can be unready — with no
 *  music attached there is nothing to open. Both ways of attaching it count. */
export function stepReady(step: PracticeStep): boolean {
  return step.kind !== "piece" || Boolean(step.pieceXml || step.piece);
}

// v2 added the leading `tuning` step. Routines saved under v1 are migrated once
// (tuning prepended) on first load — see load().
const KEY = "tentacle.practiceset.v2";
const KEY_V1 = "tentacle.practiceset.v1";

const newId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `s${Date.now()}${Math.random()}`;

/** The default routine for a new player: tune up, warm up, scales, then your piece.
 *
 *  The ids are FIXED, not minted. Today's progress (state/useDailyProgress) checks
 *  steps off *by id*, and a routine the player never edited is never persisted — so
 *  minting random ids here meant every cold launch (swiping the app away kills it)
 *  handed the home screen four brand-new ids, orphaning the ticks it had saved: a
 *  finished set came back as "up next — Tune up". Fixed ids survive that, and survive
 *  a device with storage disabled, where nothing can be persisted at all. */
const DEFAULT_ID: Record<StepKind, string> = {
  tuning: "default:tuning",
  warmup: "default:warmup",
  scales: "default:scales",
  piece: "default:piece",
};

export function defaultSteps(): PracticeStep[] {
  return [
    { id: DEFAULT_ID.tuning, kind: "tuning", label: "Tune up" },
    { id: DEFAULT_ID.warmup, kind: "warmup", label: "Open strings & bow control" },
    { id: DEFAULT_ID.scales, kind: "scales", label: "Scales & arpeggios" },
    { id: DEFAULT_ID.piece, kind: "piece", label: "Your piece" },
  ];
}

export const STEP_PRESETS: { kind: StepKind; label: string }[] = [
  { kind: "tuning", label: "Tune up" },
  { kind: "warmup", label: "Open strings & bow control" },
  { kind: "scales", label: "Scales & arpeggios" },
  { kind: "piece", label: "Your piece" },
];

/** Parse a stored JSON blob into well-formed steps (or null if unusable). */
function parseSteps(raw: string | null): PracticeStep[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (s): s is PracticeStep =>
        s && typeof s.id === "string" && typeof s.label === "string" && KINDS.includes(s.kind),
    );
    return valid.length ? valid : null;
  } catch {
    return null;
  }
}

function load(): PracticeStep[] {
  if (!canStore()) return defaultSteps();
  try {
    const current = parseSteps(localStorage.getItem(scopedKey(KEY)));
    if (current) return current;
    // One-time migration: an older (v1) routine never had a tuning step, so
    // prepend one and re-save under v2. Customisations are otherwise preserved.
    const legacy = parseSteps(localStorage.getItem(scopedKey(KEY_V1)));
    if (legacy) {
      const migrated = legacy.some((s) => s.kind === "tuning")
        ? legacy
        : [{ id: DEFAULT_ID.tuning, kind: "tuning" as const, label: "Tune up" }, ...legacy];
      persist(migrated);
      return migrated;
    }
    return defaultSteps();
  } catch {
    return defaultSteps();
  }
}

function persist(steps: PracticeStep[]): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(steps));
  } catch {
    /* over quota / disabled — keep the in-memory routine */
  }
}

interface PracticeSetState {
  steps: PracticeStep[];
  /** Replace the whole routine (used by the editor's reorder). */
  setSteps: (steps: PracticeStep[]) => void;
  addStep: (kind: StepKind, label?: string) => void;
  /** Append a ready-to-play `piece` step (e.g. chosen from the repertoire). */
  addPiece: (xml: string, title: string) => void;
  removeStep: (id: string) => void;
  moveStep: (id: string, dir: -1 | 1) => void;
  renameStep: (id: string, label: string) => void;
  /** Attach (or replace) MusicXML uploaded from the device on a `piece` step. */
  setPiece: (id: string, xml: string, title: string) => void;
  /** Point a `piece` step at a library document (notation or a scan). */
  setPieceDoc: (id: string, ref: PieceRef, title: string) => void;
  resetToDefault: () => void;
}

export const usePracticeSet = create<PracticeSetState>((set) => {
  const commit = (steps: PracticeStep[]) => {
    persist(steps);
    return { steps };
  };
  return {
    steps: load(),
    setSteps: (steps) => set(() => commit(steps)),
    addStep: (kind, label) =>
      set((st) => commit([...st.steps, { id: newId(), kind, label: label ?? labelFor(kind) }])),
    addPiece: (xml, title) =>
      set((st) =>
        commit([
          ...st.steps,
          { id: newId(), kind: "piece", label: title || labelFor("piece"), pieceXml: xml, pieceTitle: title },
        ]),
      ),
    removeStep: (id) => set((st) => commit(st.steps.filter((s) => s.id !== id))),
    moveStep: (id, dir) =>
      set((st) => {
        const i = st.steps.findIndex((s) => s.id === id);
        const j = i + dir;
        if (i < 0 || j < 0 || j >= st.steps.length) return {};
        const next = [...st.steps];
        [next[i], next[j]] = [next[j], next[i]];
        return commit(next);
      }),
    renameStep: (id, label) =>
      set((st) => commit(st.steps.map((s) => (s.id === id ? { ...s, label } : s)))),
    setPiece: (id, xml, title) =>
      set((st) =>
        commit(
          // The two ways of attaching music are exclusive — a re-pick must drop
          // the previous one, or a step would keep opening the piece it replaced.
          st.steps.map((s) =>
            s.id === id ? { ...s, pieceXml: xml, pieceTitle: title, piece: undefined } : s,
          ),
        ),
      ),
    setPieceDoc: (id, ref, title) =>
      set((st) =>
        commit(
          st.steps.map((s) =>
            s.id === id ? { ...s, piece: ref, pieceTitle: title, pieceXml: undefined } : s,
          ),
        ),
      ),
    resetToDefault: () => set(() => commit(defaultSteps())),
  };
});

accountScope.register({
  reload: () => usePracticeSet.setState({ steps: load() }),
  absorbAnon: (readAnon) => {
    // A routine the account already configured wins; otherwise adopt the one
    // built while signed out (it may hold the player's own uploaded piece).
    if (!canStore()) return;
    if (parseSteps(localStorage.getItem(scopedKey(KEY)))) return;
    let anon = parseSteps(readAnon(KEY));
    if (!anon) {
      const v1 = parseSteps(readAnon(KEY_V1));
      if (v1) {
        // Same v1 migration as load(): prepend the tuning step v1 never had.
        anon = v1.some((s) => s.kind === "tuning")
          ? v1
          : [{ id: DEFAULT_ID.tuning, kind: "tuning" as const, label: "Tune up" }, ...v1];
      }
    }
    if (!anon) return;
    persist(anon);
    usePracticeSet.setState({ steps: anon });
  },
});

function labelFor(kind: StepKind): string {
  return STEP_PRESETS.find((p) => p.kind === kind)?.label ?? "Step";
}

/** The name to show for a step. Once a `piece` step has music chosen, its default
 *  "Your piece" placeholder gives way to the chosen piece/repertoire title; a
 *  label the player typed by hand is kept as-is. Used by both the home preview
 *  and the full practice-set screen so they read identically. */
export function stepTitle(step: PracticeStep): string {
  if (step.kind === "piece" && step.pieceTitle && step.label === "Your piece") {
    return step.pieceTitle;
  }
  return step.label;
}
