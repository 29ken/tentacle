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

export type StepKind = "tuning" | "warmup" | "scales" | "piece";

const KINDS: StepKind[] = ["tuning", "warmup", "scales", "piece"];

export interface PracticeStep {
  id: string;
  kind: StepKind;
  /** Shown on the home card; user-editable. */
  label: string;
  /** For a `piece` step: the uploaded MusicXML + its title (absent until added). */
  pieceXml?: string;
  pieceTitle?: string;
}

// v2 added the leading `tuning` step. Routines saved under v1 are migrated once
// (tuning prepended) on first load — see load().
const KEY = "tentacle.practiceset.v2";
const KEY_V1 = "tentacle.practiceset.v1";

const newId = () =>
  typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `s${Date.now()}${Math.random()}`;

/** The default routine for a new player: tune up, warm up, scales, then your piece. */
export function defaultSteps(): PracticeStep[] {
  return [
    { id: newId(), kind: "tuning", label: "Tune up" },
    { id: newId(), kind: "warmup", label: "Open strings & bow control" },
    { id: newId(), kind: "scales", label: "Scales & arpeggios" },
    { id: newId(), kind: "piece", label: "Your piece" },
  ];
}

export const STEP_PRESETS: { kind: StepKind; label: string }[] = [
  { kind: "tuning", label: "Tune up" },
  { kind: "warmup", label: "Open strings & bow control" },
  { kind: "scales", label: "Scales & arpeggios" },
  { kind: "piece", label: "Your piece" },
];

function canStore(): boolean {
  try {
    return typeof localStorage !== "undefined" && typeof localStorage.setItem === "function";
  } catch {
    return false;
  }
}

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
    const current = parseSteps(localStorage.getItem(KEY));
    if (current) return current;
    // One-time migration: an older (v1) routine never had a tuning step, so
    // prepend one and re-save under v2. Customisations are otherwise preserved.
    const legacy = parseSteps(localStorage.getItem(KEY_V1));
    if (legacy) {
      const migrated = legacy.some((s) => s.kind === "tuning")
        ? legacy
        : [{ id: newId(), kind: "tuning" as const, label: "Tune up" }, ...legacy];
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
    localStorage.setItem(KEY, JSON.stringify(steps));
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
  /** Attach (or replace) the uploaded MusicXML on a `piece` step. */
  setPiece: (id: string, xml: string, title: string) => void;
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
        commit(st.steps.map((s) => (s.id === id ? { ...s, pieceXml: xml, pieceTitle: title } : s))),
      ),
    resetToDefault: () => set(() => commit(defaultSteps())),
  };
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
