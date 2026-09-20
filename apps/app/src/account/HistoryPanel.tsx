/**
 * Account → History: the record, organised.
 *
 * Two readings of the same runs — BY PIECE (what am I working on, how is it
 * going) and BY DAY (a journal: what did I do, and when, with the Studio
 * clock's minutes on each day) — plus a filter, a search and a sort. The
 * storage story is unchanged from the old flat list: the store is a capped
 * display cache, the archive is the uncapped truth, and older runs page in
 * on demand (component state, never the store).
 */
import { useEffect, useMemo, useState } from "react";
import {
  groupByPiece,
  streakDays,
  withNote,
  type GradeCounts,
  type PieceGroup,
  type PracticeRun,
} from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { usePieceBests } from "../state/usePieceBests.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import { countArchivedRuns, listArchivedRuns } from "../state/runArchive.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { RunDetail } from "../history/RunDetail.tsx";
import { ChevronRightIcon } from "../ui/icons.tsx";
import { Segmented } from "../ui/Segmented.tsx";
import { appLocale } from "../i18n.ts";
import { Sparkline } from "./charts.tsx";
import { agoLabel, dayLabel, minutesLabel } from "./insights.ts";
import {
  PIECE_SORTS,
  RUN_FILTERS,
  filterRuns,
  journalDays,
  nextSort,
  sortPieces,
  type PieceSort,
  type RunFilter,
} from "./log.ts";
import { useTf } from "../i18n.ts";

type View = "pieces" | "days";

/** Cap a long "a → b → c" chain to its recent tail so the row never runs off screen. */
const TRAIL = 6;
function trail(parts: string[]): string {
  return parts.length > TRAIL ? `… → ${parts.slice(-TRAIL).join(" → ")}` : parts.join(" → ");
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(appLocale(), { hour: "numeric", minute: "2-digit" });
}

/** "20 in tune · 4 near · 2 off · 1 missed" — the grade counts as words, not
 *  the "20g/4y/2r" shorthand nobody outside the codebase can read. */
function gradeWords(g: GradeCounts): string {
  const parts = [`${g.green} in tune`];
  if (g.yellow) parts.push(`${g.yellow} near`);
  if (g.red) parts.push(`${g.red} off`);
  if (g.missing) parts.push(`${g.missing} missed`);
  return parts.join(" · ");
}

export function HistoryPanel({ focusPiece }: { focusPiece?: string | null }) {
  const tf = useTf();
  const cached = useHistory((s) => s.runs);
  const sheets = useHistory((s) => s.sheets);
  const remove = useHistory((s) => s.remove);
  const annotate = useHistory((s) => s.annotate);
  const clear = useHistory((s) => s.clear);
  // "best 92" and the tempo ladder are lifetime facts, so they come from the
  // archive's index rather than whatever runs happen to be paged in.
  const bests = usePieceBests();
  const totals = useStudioSession((s) => s.totals);

  const [view, setView] = useState<View>("pieces");
  const [filter, setFilter] = useState<RunFilter>("all");
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PieceSort>("recent");
  const [openPiece, setOpenPiece] = useState<string | null>(focusPiece ?? null);
  const [openRun, setOpenRun] = useState<string | null>(null);
  // Runs paged in from the uncapped archive, older than the display cache's
  // window. Component state, not the store: the store must stay small.
  const [older, setOlder] = useState<PracticeRun[]>([]);
  const [archived, setArchived] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  // Whose runs these are: rows paged in from the archive sit in component
  // state, which nothing reloads on a sign-out — so they are dropped here.
  const owner = useCommunityAuth((s) => s.user?.username ?? "");

  useEffect(() => {
    setOlder([]);
  }, [owner]);

  // A piece handed in from the Stats tab opens on arrival, in the piece view.
  useEffect(() => {
    if (focusPiece) {
      setOpenPiece(focusPiece);
      setView("pieces");
      setFilter("all");
      setQuery("");
    }
  }, [focusPiece]);

  useEffect(() => {
    let live = true;
    countArchivedRuns().then((n) => live && setArchived(n));
    return () => {
      live = false;
    };
  }, [cached.length, owner]);

  const runs = useMemo(() => (older.length > 0 ? [...cached, ...older] : cached), [cached, older]);
  const beyond = Math.max(0, archived - cached.length - older.length);

  const saveNote = (run: PracticeRun, note: string | undefined) => {
    annotate(run, note);
    setOlder((prev) => prev.map((r) => (r.id === run.id ? withNote(r, note) : r)));
  };

  const removeRun = (id: string) => {
    remove(id);
    // An archive-only run is not in the store, so remove() alone leaves its
    // row on screen; drop it here and count it off.
    setOlder((prev) => prev.filter((r) => r.id !== id));
    setArchived((n) => Math.max(0, n - 1));
  };

  const loadOlder = async () => {
    setLoadingOlder(true);
    const oldest = runs.reduce<string | undefined>((min, r) => (min == null || r.date < min ? r.date : min), undefined);
    const page = await listArchivedRuns({ before: oldest, limit: 50 });
    setOlder((prev) => {
      const seen = new Set([...cached, ...prev].map((r) => r.id));
      return [...prev, ...page.filter((r) => !seen.has(r.id))];
    });
    setLoadingOlder(false);
  };

  const shown = useMemo(() => filterRuns(runs, filter, view === "pieces" ? query : ""), [runs, filter, query, view]);
  // The archive's lifetime numbers only apply while a piece is being shown
  // WHOLE. "Graded"/"Live" keep some of a piece's takes and drop others, so a
  // best from the whole archive would answer a question the list isn't asking;
  // "All" and "Scales" select whole pieces, so they keep them.
  const lifetime = useMemo(
    () => (filter === "all" || filter === "scales" ? bests : {}),
    [filter, bests],
  );
  const groups = useMemo(
    () => sortPieces(groupByPiece(shown, lifetime), sort),
    [shown, lifetime, sort],
  );
  const days = useMemo(() => journalDays(shown, totals, new Date()), [shown, totals]);
  const streak = streakDays(cached);
  const sortLabel = PIECE_SORTS.find((s) => s.id === sort)?.label ?? "";

  if (runs.length === 0) {
    return (
      <section className="panel">
        <div className="acct-card-head">
          <strong>History</strong>
        </div>
        <p className="hint" style={{ margin: 0 }}>
          Every completed run — live play-along or a graded recording — lands here, by piece and by day. Play something!
        </p>
      </section>
    );
  }

  return (
    <>
      <section className="panel">
        <div className="acct-card-head">
          <strong>History</strong>
          <span className="streak-chip">{streak > 0 ? `${streak}-day streak` : "no streak yet"}</span>
        </div>

        {/* The shared control owns the radiogroup pattern (roving tabindex,
            arrows, aria-checked) that these two buttons only announced. The
            strip's own class string keeps the compact cut `.acct-sub` gives
            its items, so the screen does not change. */}
        <Segmented<View>
          className="segmented acct-sub"
          label="Organise history"
          value={view}
          onChange={setView}
          options={[
            { key: "pieces", label: "By piece" },
            { key: "days", label: "By day" },
          ]}
        />

        <div className="acct-chips" role="group" aria-label="Filter runs">
          {RUN_FILTERS.map((f) => (
            <button key={f.id} className={["chip", filter === f.id ? "chip-active" : ""].join(" ")} aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>

        {view === "pieces" && (
          <div className="acct-toolbar">
            <input
              type="search"
              className="acct-search"
              placeholder="Find a piece"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Find a piece"
            />
            <button className="text-btn" onClick={() => setSort(nextSort(sort))} aria-label={tf("Sort: {sort}. Tap to change", { sort: sortLabel })}>
              {sortLabel}
            </button>
          </div>
        )}

        {shown.length === 0 ? (
          <p className="hint" style={{ marginTop: 12 }}>
            Nothing matches. Try another filter{query ? " or search" : ""}.
          </p>
        ) : view === "pieces" ? (
          <div className="acct-list">
            {groups.map((g) => (
              <PieceRow
                key={g.key}
                group={g}
                open={openPiece === g.key}
                openRun={openRun}
                sheets={sheets}
                onToggle={() => {
                  setOpenPiece(openPiece === g.key ? null : g.key);
                  setOpenRun(null);
                }}
                onToggleRun={(id) => setOpenRun(openRun === id ? null : id)}
                onNote={saveNote}
                onRemove={removeRun}
              />
            ))}
          </div>
        ) : (
          <div className="acct-list">
            {days.map((d) => (
              <div key={d.day} className="acct-day">
                <div className="acct-day-head">
                  <strong>{dayLabel(d.day)}</strong>
                  <span className="hint" style={{ margin: 0 }}>
                    {d.ms > 0 ? minutesLabel(d.ms) : ""}
                    {d.ms > 0 && d.runs.length > 0 ? " · " : ""}
                    {d.runs.length > 0 ? `${d.runs.length} take${d.runs.length === 1 ? "" : "s"}` : d.ms > 0 ? " in the studio, nothing graded" : ""}
                  </span>
                </div>
                {d.runs.length > 0 && (
                  <ul className="history-runs">
                    {d.runs.map((r) => (
                      <RunRow
                        key={r.id}
                        run={r}
                        label={r.title}
                        sub={timeLabel(r.date)}
                        open={openRun === r.id}
                        sheets={sheets}
                        prev={previousTake(runs, r)}
                        onToggle={() => setOpenRun(openRun === r.id ? null : r.id)}
                        onNote={saveNote}
                        onRemove={removeRun}
                      />
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {beyond > 0 && (
        <div className="row" style={{ justifyContent: "center" }}>
          <button className="text-btn" disabled={loadingOlder} onClick={() => void loadOlder()}>
            {loadingOlder ? "Loading…" : `Load ${Math.min(50, beyond)} older run${beyond === 1 ? "" : "s"}`}
          </button>
        </div>
      )}

      <div className="row" style={{ justifyContent: "flex-end" }}>
        {/* Native dialogs never enter the DOM the live translator watches, so the question
            is looked up here; the dictionaries already carry it. */}
        <button className="text-btn" onClick={() => window.confirm(tf("Clear all practice history?", {})) && clear()}>
          Clear all history
        </button>
      </div>
    </>
  );
}

/** The take before `run` on the same piece — what its note compares against. */
function previousTake(all: PracticeRun[], run: PracticeRun): PracticeRun | undefined {
  let prev: PracticeRun | undefined;
  for (const r of all) {
    if (r.key === run.key && r.date < run.date && (!prev || r.date > prev.date)) prev = r;
  }
  return prev;
}

function PieceRow({
  group: g,
  open,
  openRun,
  sheets,
  onToggle,
  onToggleRun,
  onNote,
  onRemove,
}: {
  group: PieceGroup;
  open: boolean;
  openRun: string | null;
  sheets: Parameters<typeof RunDetail>[0]["sheets"];
  onToggle: () => void;
  onToggleRun: (id: string) => void;
  onNote: (run: PracticeRun, note: string | undefined) => void;
  onRemove: (id: string) => void;
}) {
  const tf = useTf();
  const lastAt = g.runs.reduce((m, r) => (r.date > m ? r.date : m), "");
  const climb = g.trend.length > 1 ? g.trend[g.trend.length - 1] - g.trend[0] : null;
  return (
    <div className="acct-piece-group">
      <button className="acct-piece" onClick={onToggle} aria-expanded={open}>
        <span className="acct-piece-main">
          <span className="acct-piece-title">{g.title}</span>
          <span className="acct-piece-meta">
            {/* A plural "s" spliced on as its own text node is untranslatable — a
                template keeps the whole count as one phrase for every locale. */}
            {g.totalRuns === 1 ? "1 take" : tf("{n} takes", { n: g.totalRuns })} · best {Math.round(g.best)} ·{" "}
            {agoLabel(lastAt)}
          </span>
        </span>
        <Sparkline values={g.trend} />
        <span className={["acct-delta mono", climb != null && climb > 0 ? "up" : climb != null && climb < 0 ? "down" : ""].join(" ")}>
          {climb != null ? `${climb > 0 ? "+" : ""}${Math.round(climb)}` : ""}
        </span>
        <span className="acct-piece-go" aria-hidden="true" style={{ transform: open ? "rotate(90deg)" : "none" }}>
          <ChevronRightIcon />
        </span>
      </button>

      {open && (
        <div className="acct-piece-body">
          <Fact label="Score progression" value={trail(g.trend.map((s) => String(Math.round(s))))} />
          {g.tendencyTrend.some((t) => t != null) && (
            <Fact
              label="Intonation lean"
              value={trail(g.tendencyTrend.filter((t): t is number => t != null).map((t) => `${t > 0 ? "+" : ""}${Math.round(t)}¢`))}
            />
          )}
          {g.trouble && <Fact label="Trouble spot" value={`measure ${g.trouble.measure} · weakest in ${g.trouble.hits} of ${g.trouble.reports} graded takes`} />}
          {g.tempoLadder.length > 0 && <Fact label="Tempo cleared" value={`${trail(g.tempoLadder.map(String))} bpm`} />}
          {g.measureDiff.length > 0 && (
            <Fact
              label="Since last take"
              value={
                g.measureDiff
                  .slice(0, 4)
                  .map((d) => (d.kind === "cleared" ? `m${d.measure} cleared` : d.kind === "new" ? `m${d.measure} new` : `m${d.measure} ${d.from}→${d.to}`))
                  .join(" · ") + (g.measureDiff.length > 4 ? " · …" : "")
              }
            />
          )}
          <ul className="history-runs">
            {g.runs.map((r, ri) => (
              <RunRow
                key={r.id}
                run={r}
                label={new Date(r.date).toLocaleDateString(appLocale(), { month: "short", day: "numeric" })}
                open={openRun === r.id}
                sheets={sheets}
                /* Newest-first within a piece, so the next entry is the previous take. */
                prev={g.runs[ri + 1]}
                onToggle={() => onToggleRun(r.id)}
                onNote={onNote}
                onRemove={onRemove}
              />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="acct-fact">
      <span className="hint" style={{ margin: 0, flex: "none" }}>
        {label}
      </span>
      <span className="history-trend mono" style={{ flex: "0 1 auto", minWidth: 0 }}>
        {value}
      </span>
    </div>
  );
}

function RunRow({
  run: r,
  label,
  sub,
  open,
  sheets,
  prev,
  onToggle,
  onNote,
  onRemove,
}: {
  run: PracticeRun;
  /** The leading cell: a date in the piece view, the piece title in the day view. */
  label: string;
  sub?: string;
  open: boolean;
  sheets: Parameters<typeof RunDetail>[0]["sheets"];
  prev?: PracticeRun;
  onToggle: () => void;
  onNote: (run: PracticeRun, note: string | undefined) => void;
  onRemove: (id: string) => void;
}) {
  return (
    <li className="history-run">
      {/* Two lines, not one: the date/title, tag and score on top, the detail in
          words underneath — a single row truncated the detail on every phone. */}
      <button className="acct-run" onClick={onToggle} aria-expanded={open}>
        <span className="acct-run-head">
          <span className={["acct-run-label", sub ? "" : "mono"].join(" ")}>{label}</span>
          <span className={`grade-tag ${r.kind === "live" ? "grade-green" : "grade-yellow"}`}>
            {r.kind === "live" ? "live" : "graded"}
          </span>
          {r.note && (
            <span className="acct-run-note" role="img" aria-label="has a note">
              ✎
            </span>
          )}
          <strong className="history-score">{Math.round(r.overall)}</strong>
        </span>
        <span className="acct-run-sub">
          {sub ? `${sub} · ` : ""}
          {/* Live runs grade intonation only — a different scale from a graded
              recording, so the row says so. */}
          {r.kind === "live" ? "intonation only · " : ""}
          {r.bpm ? `${r.bpm} bpm · ` : ""}
          {gradeWords(r.grades)}
        </span>
      </button>
      {open && (
        <>
          <RunDetail run={r} sheets={sheets} prev={prev} onNote={onNote} />
          {/* Delete lives with the open take, not on every row: a column of
              "Delete" buttons made the list read as a chore. */}
          <div className="row" style={{ justifyContent: "flex-end", marginBottom: 6 }}>
            <button className="text-btn" onClick={() => onRemove(r.id)} aria-label="Delete this take">
              Delete this take
            </button>
          </div>
        </>
      )}
    </li>
  );
}
