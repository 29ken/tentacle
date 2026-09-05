import { useEffect, useMemo, useState } from "react";
import {
  CONSISTENCY_DAYS,
  consistency,
  groupByPiece,
  streakDays,
  withNote,
  type PracticeRun,
} from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { countArchivedRuns, listArchivedRuns } from "../state/runArchive.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { RunDetail } from "./RunDetail.tsx";
import { appLocale } from "../i18n.ts";

/** Cap a long "a → b → c" chain to its recent tail so the row never runs off screen. */
const TRAIL = 6;
function trail(parts: string[]): string {
  return parts.length > TRAIL ? `… → ${parts.slice(-TRAIL).join(" → ")}` : parts.join(" → ");
}

function dateLabel(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(appLocale(), { month: "short", day: "numeric" });
}

/**
 * Practice history: the retention loop. Runs grouped per piece with a score
 * trend ("72 → 81 → 88"), the current practice streak up top, expandable runs,
 * and delete/clear. Tapping a run opens what you saw when it finished: the
 * annotated sheet + the feedback. All client-side (the store persists to
 * localStorage).
 */
export function HistoryView() {
  const cached = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  const remove = useHistory((s) => s.remove);
  const annotate = useHistory((s) => s.annotate);
  const clear = useHistory((s) => s.clear);
  const [open, setOpen] = useState<string | null>(null);
  const [openRun, setOpenRun] = useState<string | null>(null);
  // Runs paged in from the uncapped archive (state/runArchive), older than the
  // display cache's window. Component state, not the store: the store is the
  // capped cache by design and must stay small.
  const [older, setOlder] = useState<PracticeRun[]>([]);
  const [archived, setArchived] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Whose runs these are. The store reloads itself when the scope changes, but rows
  // paged in from the archive sit in component state, which nothing reloads — so if
  // this screen is still mounted across a sign-out (tab screens are), the previous
  // account's takes stayed on it, notes and all, over the next person's empty cache.
  const owner = useCommunityAuth((s) => s.user?.username ?? "");

  useEffect(() => {
    setOlder([]);
  }, [owner]);

  useEffect(() => {
    let live = true;
    countArchivedRuns().then((n) => live && setArchived(n));
    return () => {
      live = false;
    };
  }, [cached.length, owner]);

  // Memoized so the per-piece aggregation below runs on a change, not on every
  // render: `older` only ever grows as the reader pages back, and groupByPiece
  // sorts and builds a trend per piece over the whole list.
  const runs = useMemo(
    () => (older.length > 0 ? [...cached, ...older] : cached),
    [cached, older],
  );
  // How many runs exist only in the archive — what "load older" can still reach.
  const beyond = Math.max(0, archived - cached.length - older.length);

  const saveNote = (run: PracticeRun, note: string | undefined) => {
    annotate(run, note);
    // Runs paged in from the archive live in component state, not the store, so
    // the edit has to be reflected here too — annotate() persisted it, but this
    // list is what's on screen.
    setOlder((prev) => prev.map((r) => (r.id === run.id ? withNote(r, note) : r)));
  };

  const removeRun = (id: string) => {
    remove(id);
    // Same reason saveNote reaches into `older`: a run paged in from the archive
    // is NOT in the store, so remove() deleted it from the archive and filtered a
    // list this row isn't in — and the row stayed on screen, looking like Delete
    // had done nothing. The count goes down with it (its effect only re-reads when
    // the cached list changes, which deleting an archive-only run doesn't).
    setOlder((prev) => prev.filter((r) => r.id !== id));
    setArchived((n) => Math.max(0, n - 1));
  };

  const loadOlder = async () => {
    setLoadingOlder(true);
    // Page backwards from the oldest run on screen; the archive's upper bound is
    // exclusive, so nothing already shown comes back.
    const oldest = runs.reduce<string | undefined>(
      (min, r) => (min == null || r.date < min ? r.date : min),
      undefined,
    );
    const page = await listArchivedRuns({ before: oldest, limit: 50 });
    setOlder((prev) => {
      const seen = new Set([...cached, ...prev].map((r) => r.id));
      return [...prev, ...page.filter((r) => !seen.has(r.id))];
    });
    setLoadingOlder(false);
  };

  const groups = useMemo(() => groupByPiece(runs), [runs]);
  // Streak and consistency stay on the cache: they look at recent days, which
  // the cache always covers, and recomputing them mid-page would make the
  // numbers jump as you scroll.
  const streak = streakDays(cached);
  const consist = consistency(cached);

  if (runs.length === 0) {
    return (
      <div className="panel">
        <div className="row">
          <strong>History</strong>
        </div>
        <p className="hint">
          Every completed run — live play-along or a graded recording — lands here, with score
          trends per piece and your practice streak. Play something!
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="panel">
        <div className="row">
          <strong>History</strong>
          <span className="streak-chip">
            {streak > 0 ? `${streak}-day streak` : "no streak yet"}
          </span>
        </div>
        <p className="hint" style={{ marginTop: 6 }}>
          {runs.length} run{runs.length === 1 ? "" : "s"} across {groups.length} piece
          {groups.length === 1 ? "" : "s"}.
          {consist && (
            <>
              {" "}
              Consistency {consist.score}/100 — {consist.activeDays} of {CONSISTENCY_DAYS} days,
              quality-weighted.
            </>
          )}
        </p>

        {/* All pieces live inside this one History box; a divider separates each. */}
        <div style={{ marginTop: 8 }}>
          {groups.map((g, i) => (
            <div
              key={g.key}
              style={{
                paddingTop: 12,
                paddingBottom: 4,
                borderTop: i > 0 ? "1px solid var(--md-outline-variant)" : undefined,
              }}
            >
              <button
                className="history-piece"
                onClick={() => {
                  setOpen(open === g.key ? null : g.key);
                  setOpenRun(null);
                }}
                aria-expanded={open === g.key}
              >
                <span
                  className="history-expand-chevron"
                  aria-hidden="true"
                  style={{ flex: "none", color: "var(--md-on-surface-variant)" }}
                >
                  {open === g.key ? "▾" : "▸"}
                </span>
                <span className="history-piece-title">{g.title}</span>
                <span className="hint" style={{ margin: 0 }}>
                  {g.runs.length} run{g.runs.length === 1 ? "" : "s"} · best {Math.round(g.best)}
                </span>
              </button>

              {open === g.key && (
                <div>
                  {/* Score progression — the whole trend, revealed on expand. */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "baseline",
                      gap: 10,
                      padding: "10px 0 2px",
                    }}
                  >
                    <span className="hint" style={{ margin: 0, flex: "none" }}>
                      Score progression
                    </span>
                    <span className="history-trend mono" style={{ flex: "0 1 auto", minWidth: 0 }}>
                      {trail(g.trend.map((s) => String(Math.round(s))))}
                    </span>
                  </div>
                  {g.tendencyTrend.some((t) => t != null) && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 10,
                        padding: "2px 0 6px",
                      }}
                    >
                      <span className="hint" style={{ margin: 0, flex: "none" }}>
                        Intonation lean
                      </span>
                      <span className="history-trend mono" style={{ flex: "0 1 auto", minWidth: 0 }}>
                        {trail(
                          g.tendencyTrend
                            .filter((t): t is number => t != null)
                            .map((t) => `${t > 0 ? "+" : ""}${Math.round(t)}¢`),
                        )}
                      </span>
                    </div>
                  )}
                  {g.trouble && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 10,
                        padding: "2px 0 6px",
                      }}
                    >
                      <span className="hint" style={{ margin: 0, flex: "none" }}>
                        Trouble spot
                      </span>
                      <span className="history-trend mono">
                        measure {g.trouble.measure} · weakest in {g.trouble.hits} of{" "}
                        {g.trouble.reports} graded takes
                      </span>
                    </div>
                  )}
                  {g.tempoLadder.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 10,
                        padding: "2px 0 6px",
                      }}
                    >
                      <span className="hint" style={{ margin: 0, flex: "none" }}>
                        Tempo cleared
                      </span>
                      <span className="history-trend mono" style={{ flex: "0 1 auto", minWidth: 0 }}>
                        {trail(g.tempoLadder.map(String))} bpm
                      </span>
                    </div>
                  )}
                  {g.measureDiff.length > 0 && (
                    <div
                      style={{
                        display: "flex",
                        alignItems: "baseline",
                        gap: 10,
                        padding: "2px 0 6px",
                      }}
                    >
                      <span className="hint" style={{ margin: 0, flex: "none" }}>
                        Since last take
                      </span>
                      <span className="history-trend mono" style={{ flex: "0 1 auto", minWidth: 0 }}>
                        {g.measureDiff
                          .slice(0, 4)
                          .map((d) =>
                            d.kind === "cleared"
                              ? `m${d.measure} cleared`
                              : d.kind === "new"
                                ? `m${d.measure} new`
                                : `m${d.measure} ${d.from}→${d.to}`,
                          )
                          .join(" · ")}
                        {g.measureDiff.length > 4 ? " · …" : ""}
                      </span>
                    </div>
                  )}
                  <ul className="history-runs">
                    {g.runs.map((r, ri) => (
                      <li key={r.id} className="history-run">
                        <div className="history-run-row">
                          <button
                            className="history-run-main"
                            onClick={() => setOpenRun(openRun === r.id ? null : r.id)}
                            aria-expanded={openRun === r.id}
                          >
                            <span className="mono">{dateLabel(r.date)}</span>
                            <span className={`grade-tag ${r.kind === "live" ? "grade-green" : "grade-yellow"}`}>
                              {/* Live runs grade intonation only (no rhythm yet) — scored
                                  on a different scale than uploads, so say so. */}
                              {r.kind === "live" ? "live · intonation" : r.kind}
                            </span>
                            <span className="hint" style={{ margin: 0 }}>
                              {r.bpm ? `${r.bpm} bpm · ` : ""}
                              {r.grades.green}g/{r.grades.yellow}y/{r.grades.red}r
                              {r.grades.missing ? `/${r.grades.missing}m` : ""}
                            </span>
                            {/* Marks a run that carries a note, so a session
                                worth remembering is findable without opening
                                every run in the list. */}
                            {r.note && (
                              <span
                                className="hint"
                                style={{ margin: 0 }}
                                role="img"
                                aria-label="has a note"
                              >
                                ✎
                              </span>
                            )}
                            <strong className="history-score">{Math.round(r.overall)}</strong>
                          </button>
                          <button className="text-btn" onClick={() => removeRun(r.id)} aria-label="Delete run">
                            Delete
                          </button>
                        </div>
                        {openRun === r.id && (
                          <RunDetail
                            run={r}
                            sheets={sheets}
                            /* Runs are newest-first within a piece, so the next
                               entry along is the previous take — what the note
                               stub compares this one's intonation against. */
                            prev={g.runs[ri + 1]}
                            onNote={saveNote}
                          />
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {beyond > 0 && (
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="text-btn" disabled={loadingOlder} onClick={() => void loadOlder()}>
            {loadingOlder ? "Loading…" : `Load ${Math.min(50, beyond)} older run${beyond === 1 ? "" : "s"}`}
          </button>
        </div>
      )}

      <div className="row" style={{ justifyContent: "flex-end" }}>
        <button className="text-btn" onClick={() => window.confirm("Clear all practice history?") && clear()}>
          Clear all history
        </button>
      </div>
    </>
  );
}
