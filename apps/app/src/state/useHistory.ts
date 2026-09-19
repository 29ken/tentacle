/**
 * Persisted practice-history store (guarded localStorage, same pattern as
 * useLatency/useTheme — degrades to in-memory when storage is unavailable).
 *
 * Two keys: the run list, and a piece-key → MusicXML map so history can
 * re-render annotated sheets for client-side-only pieces (own uploads, scales).
 *
 * This store is a DISPLAY CACHE, not the record: it is capped at MAX_RUNS with
 * detail for only the newest MAX_DETAILED, because localStorage is ~5 MB and
 * shared with the sheets. Every write here also feeds state/runArchive, an
 * uncapped IndexedDB archive, so hitting the cap trims what's *shown* without
 * destroying what happened. Archive writes are fire-and-forget: they must never
 * delay or fail a practice flow.
 */
import { track } from "../analytics/track.ts";
import { create } from "zustand";
import { accountScope, scopedKey } from "./accountScope.ts";
import { canStore } from "./canStore.ts";
import {
  annotateArchivedRun,
  ANON_OWNER,
  archiveRuns,
  clearArchive,
  deleteArchivedRun,
  refineArchivedRun,
  renameArchiveOwner,
} from "./runArchive.ts";
import {
  addRun,
  MAX_RUNS,
  mergeRuns,
  mergeSheets,
  pruneSheets,
  putSheet,
  withDeepScore,
  withNote,
  type DeepScore,
  type PracticeRun,
  type SheetMap,
} from "./history.ts";

// Base keys — suffixed per signed-in account (see accountScope.ts).
const KEY = "tentacle.history.v1";
const SHEETS_KEY = "tentacle.history.sheets.v1";

function parseRuns(raw: string | null): PracticeRun[] {
  try {
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.slice(0, MAX_RUNS) : [];
  } catch {
    return [];
  }
}

/** The run list a scope's raw reader holds — for the gamification store, which
 *  takes the anonymous bucket in after this one and needs to know which of the
 *  runs now in the list were the bucket's (useGamification.absorbAnonGamify). */
export function readRunsBucket(read: (base: string) => string | null): PracticeRun[] {
  return parseRuns(read(KEY));
}

function load(): PracticeRun[] {
  if (!canStore()) return [];
  try {
    return parseRuns(localStorage.getItem(scopedKey(KEY)));
  } catch {
    return [];
  }
}

function save(runs: PracticeRun[]): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(KEY), JSON.stringify(runs));
  } catch {
    // Quota: shed the bulky per-note details and retry — losing detail views
    // beats losing the history itself.
    try {
      localStorage.setItem(scopedKey(KEY), JSON.stringify(runs.map(({ detail: _d, ...r }) => r)));
    } catch {
      /* storage gone entirely — stay in-memory */
    }
  }
}

function parseSheets(raw: string | null): SheetMap {
  try {
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function loadSheets(): SheetMap {
  if (!canStore()) return {};
  try {
    return parseSheets(localStorage.getItem(scopedKey(SHEETS_KEY)));
  } catch {
    return {};
  }
}

function saveSheets(sheets: SheetMap): void {
  if (!canStore()) return;
  try {
    localStorage.setItem(scopedKey(SHEETS_KEY), JSON.stringify(sheets));
  } catch {
    /* quota — the in-memory copy still serves this session */
  }
}

interface HistoryState {
  runs: PracticeRun[];
  sheets: SheetMap;
  record: (run: PracticeRun) => void;
  /** Keep a piece's MusicXML so history can re-render its annotated sheet. */
  saveSheet: (key: string, xml: string) => void;
  /** Attach or clear the player's note on one run (already clamped — see
   *  history.clampNote). Takes the run, not just its id, because the history
   *  screen can also annotate a run paged in from the archive that the capped
   *  cache no longer holds. */
  annotate: (run: PracticeRun, note: string | undefined) => void;
  /** Replace a recorded live run's on-device score with the server deep
   *  report's, once that report has graded the same take (history.withDeepScore).
   *  Keyed by id alone: the caller has just recorded this run, so it is the
   *  newest thing in the cache. */
  refine: (id: string, deep: DeepScore) => void;
  remove: (id: string) => void;
  /** Replace runs + sheets wholesale (used by account sync after a merge). */
  hydrate: (runs: PracticeRun[], sheets: SheetMap) => void;
  clear: () => void;
}

export const useHistory = create<HistoryState>((set) => ({
  runs: load(),
  sheets: loadSheets(),
  record: (run) =>
    set((s) => {
      track("score_recorded", { kind: run.kind, score: Math.round(run.overall) });
      // Archive BEFORE the cap: addRun may drop the oldest run and strip detail
      // past MAX_DETAILED, and this full-fidelity copy is what outlives that.
      void archiveRuns([run]);
      const runs = addRun(s.runs, run);
      const sheets = pruneSheets(runs, s.sheets);
      save(runs);
      if (sheets !== s.sheets) saveSheets(sheets);
      return { runs, sheets };
    }),
  saveSheet: (key, xml) =>
    set((s) => {
      const sheets = putSheet(s.sheets, key, xml, new Date().toISOString());
      if (sheets === s.sheets) return s;
      saveSheets(sheets);
      return { sheets };
    }),
  annotate: (run, note) =>
    set((s) => {
      // The archive write is unconditional and comes first: the note may belong
      // to a run that only exists there (older than the display cap), and it is
      // the copy that has to outlive this device's cache either way.
      void annotateArchivedRun(run.id, note);
      const i = s.runs.findIndex((r) => r.id === run.id);
      if (i < 0) return s; // archive-only run — the write above is the whole update
      const runs = s.runs.map((r, at) => (at === i ? withNote(r, note) : r));
      save(runs);
      return { runs };
    }),
  refine: (id, deep) =>
    set((s) => {
      // Archive first and unconditionally, like annotate: the refinement has to
      // reach the copy that outlives the display cap even when this run has
      // already been trimmed out of the cache.
      void refineArchivedRun(id, deep);
      const i = s.runs.findIndex((r) => r.id === id);
      if (i < 0) return s;
      const runs = s.runs.map((r, at) => (at === i ? withDeepScore(r, deep) : r));
      save(runs);
      return { runs };
    }),
  remove: (id) =>
    set((s) => {
      // Deleting a run is an explicit act — the archived copy goes too, or the
      // archive would resurrect takes the player asked to forget.
      void deleteArchivedRun(id);
      const runs = s.runs.filter((r) => r.id !== id);
      const sheets = pruneSheets(runs, s.sheets);
      save(runs);
      if (sheets !== s.sheets) saveSheets(sheets);
      return { runs, sheets };
    }),
  hydrate: (runs, sheets) =>
    set(() => {
      // The account backup is itself capped, so this is also where runs from
      // ANOTHER device first reach this one — archive them before trimming.
      void archiveRuns(runs);
      const trimmed = pruneSheets(runs, sheets);
      save(runs);
      saveSheets(trimmed);
      return { runs, sheets: trimmed };
    }),
  clear: () =>
    set(() => {
      void clearArchive();
      save([]);
      saveSheets({});
      return { runs: [], sheets: {} };
    }),
}));

accountScope.register({
  reload: () => useHistory.setState({ runs: load(), sheets: loadSheets() }),
  absorbAnon: (readAnon) => {
    // Re-key the signed-out ARCHIVE first, and unconditionally: the localStorage
    // bucket below is capped at MAX_RUNS, so merging through it would strand every
    // run past the cap under the anonymous owner — invisible to the player who just
    // claimed it, and still there for the next signed-out person to page in. This
    // also leaves the anonymous scope empty, which is what stops the pile being
    // inherited twice.
    void renameArchiveOwner(ANON_OWNER, accountScope.owner() ?? ANON_OWNER);
    const runs = parseRuns(readAnon(KEY));
    const sheets = parseSheets(readAnon(SHEETS_KEY));
    if (runs.length === 0 && Object.keys(sheets).length === 0) return;
    const s = useHistory.getState();
    // hydrate() persists the union under the account's scoped keys.
    s.hydrate(mergeRuns(s.runs, runs), mergeSheets(s.sheets, sheets));
  },
  // Graded takes are the concrete half of the claim question — "3 recordings"
  // is something the player can actually recognise as theirs or not.
  anonClaim: (readAnon) => {
    const takes = parseRuns(readAnon(KEY)).length;
    return takes > 0 ? { takes } : null;
  },
  // "That practice isn't mine." Clearing the raw keys cannot reach the archive —
  // it is an uncapped IndexedDB store — so without this the disowned takes stay on
  // the device, and the next signed-out player pages in the previous one's titles,
  // scores, per-note detail and free-text notes. Named explicitly: the scope has
  // already switched to the signing-in account by the time this runs.
  discardAnon: () => void clearArchive(ANON_OWNER),
  // Sign-out. Same reasoning, the other way round: the scope is anonymous again by
  // now, so the account whose archive must go is passed by name — and a shared
  // device is left with none of it.
  //
  // What this used to claim, and must not: that "the server backup restores it on
  // the next sign-in, so nothing is lost". The backup is capped at 200 runs and 50
  // details, and runArchive.ts exists precisely BECAUSE the archive is uncapped and
  // the backup is not. Everything past the cap — older takes, their per-note detail
  // and the piece bests computed from them — is destroyed here with nothing to
  // recover it from. The rows are already addressed by [_owner, id], so the next
  // signer-in cannot read them either way; the purge buys deletion, not isolation.
  clearAccount: (username, keepPractice) => {
    if (!keepPractice) void clearArchive(username);
  },
  // A username change. The rows are keyed by owner NAME, so without this they are
  // orphaned under the old one: unreadable, and unerasable by both the sign-out
  // purge and account deletion, which only ever ask about the current name.
  rename: (from, to) => void renameArchiveOwner(from, to),
});
