import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  api,
  type LibraryFilters,
  type LibraryFormat,
  type LibraryScore,
  type LibrarySort,
} from "../api/client.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { groupMovements, movementLabel, type WorkGroup } from "./groupMovements.ts";
import { LibraryDetail } from "./LibraryDetail.tsx";
import { Select } from "../ui/Select.tsx";
import { Skeleton } from "../ui/Skeleton.tsx";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { DEFAULT_TTL, isFresh, readCache, writeCache } from "../state/resourceCache.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { useDownloads, type DownloadedPiece } from "../state/useDownloads.ts";
import { track } from "../analytics/track.ts";
import { appLocale, useTf } from "../i18n.ts";

const PER_PAGE = 20;

/** Minimal LibraryScore from a saved offline piece, enough for LibraryDetail to open
 *  and render it from the pinned MusicXML (no network). */
function downloadedToScore(d: DownloadedPiece): LibraryScore {
  return {
    uid: d.uid,
    source: d.source,
    ext_id: d.ext_id,
    title: d.title,
    composer: d.composer,
    instrument: d.instrument,
    musicxml_url: d.musicxml_url,
    kind: "musicxml",
  };
}
// How many of the visible results to pre-warm into the durable MusicXML cache so a
// tap opens instantly. Bounded so a search never pulls an unbounded amount of data.
const PREFETCH_TOP = 8;

/**
 * The Library tab remounts on every visit (the bottom-nav shell keys `<main>` by
 * tab), which would otherwise re-browse the catalog from the server each time. We
 * snapshot the whole search session — filters, results, and how far it's paged —
 * so reopening paints instantly; only a stale snapshot (untouched past the TTL) or
 * a pull-to-refresh goes back to the server.
 */
const SNAPSHOT_KEY = "library:snapshot";
interface LibrarySnapshot {
  q: string;
  source: string;
  sort: LibrarySort;
  instrument: string;
  genre: string;
  solo: boolean;
  format: LibraryFormat;
  /** Difficulty tier ("" = any). Optional: snapshots predating the control lack it. */
  level?: string;
  sources: string[];
  results: LibraryScore[];
  total: number;
  page: number;
}

// Curated filter values. Backend matches as a case-insensitive substring, so these
// cover the common instrument labels (incl. the strings family) and genres.
const INSTRUMENTS = ["Violin", "Viola", "Cello", "Strings", "Piano", "Voice", "Choir", "Guitar", "Flute"];
const GENRES = ["classical", "folk", "traditional", "jazz", "pop", "ragtime"];

interface LibrarySearchProps {
  /** Set the active score + switch to the Score tab (live play-along or upload). */
  onPractice: (score: LibraryScore, mode: ScoreMode) => void;
  /** Reports when a piece detail is open, so the host can drop its own back bar —
   *  otherwise the detail's back button and the host's stack up as two. */
  onDetailChange?: (open: boolean) => void;
}

/**
 * The Library tab: search the public-domain MusicXML corpus (PDMX), browse
 * results, open one to view its notation / download / practice. Empty query
 * browses the catalog. Selecting a result shows LibraryDetail.
 */
export function LibrarySearch({ onPractice, onDetailChange }: LibrarySearchProps) {
  const tf = useTf();
  // Restore the last session (if any) so a reopen shows results immediately.
  const snap = readCache<LibrarySnapshot>(SNAPSHOT_KEY)?.data;
  const [q, setQ] = useState(snap?.q ?? "");
  const [source, setSource] = useState(snap?.source ?? ""); // "" = all sources
  const [sort, setSort] = useState<LibrarySort>(snap?.sort ?? "relevance");
  const [instrument, setInstrument] = useState(snap?.instrument ?? "");
  const [genre, setGenre] = useState(snap?.genre ?? "");
  const [solo, setSolo] = useState(snap?.solo ?? false);
  const [format, setFormat] = useState<LibraryFormat>(snap?.format ?? "all");
  const [level, setLevel] = useState(snap?.level ?? "");
  const [sources, setSources] = useState<string[]>(snap?.sources ?? []);
  const [results, setResults] = useState<LibraryScore[]>(snap?.results ?? []);
  const [total, setTotal] = useState(snap?.total ?? 0);
  const [page, setPage] = useState(snap?.page ?? 1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LibraryScore | null>(null);
  // Where the list was scrolled when a score was opened. Opening one swaps this whole
  // subtree for the detail view — a shorter page, so the browser clamps the scroll to
  // the top and coming back used to dump you at the first result, hundreds of rows above
  // the piece you tapped. Remember the offset and put it back.
  const listScrollRef = useRef(0);
  const openScore = useCallback((score: LibraryScore) => {
    listScrollRef.current = window.scrollY;
    setSelected(score);
    track("piece_opened", { source: score.source });
  }, []);
  // Restore before paint (not in a plain effect) so the list never flashes at the top.
  // The results are already in state, so the rows we're scrolling to exist by now.
  useLayoutEffect(() => {
    if (!selected && listScrollRef.current > 0) window.scrollTo(0, listScrollRef.current);
  }, [selected]);
  useEffect(() => {
    onDetailChange?.(selected !== null);
  }, [selected, onDetailChange]);
  const online = useConnectivity((s) => s.online);
  const downloads = useDownloads((s) => s.list);
  // Expanded multi-movement work cards, and the complete movement list fetched for
  // each (the search list only carries whichever movements happened to load).
  const [expandedWorks, setExpandedWorks] = useState<Set<string>>(new Set());
  const [workMovements, setWorkMovements] = useState<Record<string, LibraryScore[]>>({});

  const toggleWork = useCallback((work: WorkGroup) => {
    setExpandedWorks((prev) => {
      const next = new Set(prev);
      if (next.has(work.workUid)) next.delete(work.workUid);
      else next.add(work.workUid);
      return next;
    });
    // Fetch the full, ordered movement list once, the first time it's opened.
    setWorkMovements((have) => {
      if (have[work.workUid]) return have;
      void api
        .workMovements(work.workUid)
        .then((movs) => {
          if (movs.length) setWorkMovements((m) => ({ ...m, [work.workUid]: movs }));
        })
        .catch(() => {}); // keep the seeded movements on failure
      return have;
    });
  }, []);

  // One in-flight search at a time: firing a new one aborts the old, so a slow
  // stale response can never overwrite fresher results (and the connection stops
  // carrying bytes nobody will read). State updates are gated on still being
  // the current request.
  const searchAbortRef = useRef<AbortController | null>(null);
  const runSearch = useCallback(
    async (
      query: string,
      nextPage: number,
      src: string,
      sortBy: LibrarySort,
      filters: LibraryFilters,
    ) => {
      searchAbortRef.current?.abort();
      const ac = new AbortController();
      searchAbortRef.current = ac;
      setLoading(true);
      setError(null);
      try {
        const res = await api.searchLibrary(
          query, nextPage, PER_PAGE, src || undefined, sortBy, filters, ac.signal,
        );
        if (searchAbortRef.current !== ac) return;
        setTotal(res.total);
        setPage(res.page);
        setSources(res.sources);
        setResults((prev) => (nextPage === 1 ? res.results : [...prev, ...res.results]));
      } catch (e) {
        if (ac.signal.aborted) return; // superseded — the newer search owns the UI
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (searchAbortRef.current === ac) setLoading(false);
      }
    },
    [],
  );

  // First open: browse the catalog with the All-formats default. An empty query still
  // returns MusicXML only (live PDF providers run only for a real query), so this shows
  // the playable catalog — the format just widens to include PDF links once you search.
  // Reopen with a fresh snapshot: keep the restored results, no network. Reopen with a
  // stale one (untouched past the TTL): quietly re-run that same query so it's current.
  useEffect(() => {
    const entry = readCache<LibrarySnapshot>(SNAPSHOT_KEY);
    if (!entry) {
      void runSearch("", 1, "", "relevance", { format: "all" });
    } else if (!isFresh(entry, DEFAULT_TTL)) {
      const s = entry.data;
      void runSearch(s.q, 1, s.source, s.sort, {
        instrument: s.instrument || undefined,
        genre: s.genre || undefined,
        solo: s.solo || undefined,
        format: s.format,
        level: s.level || undefined,
      });
    }
  }, [runSearch]);

  // Persist the session so the next reopen restores it. Writing here also refreshes
  // the staleness clock while the user is actively browsing.
  useEffect(() => {
    writeCache<LibrarySnapshot>(SNAPSHOT_KEY, {
      q, source, sort, instrument, genre, solo, format, level, sources, results, total, page,
    });
  }, [q, source, sort, instrument, genre, solo, format, level, sources, results, total, page]);

  // Warm the durable MusicXML cache for the first results, so opening one is a cache
  // hit (ScoreView.loadMusicXml reads xmlStore under this exact URL) — the network
  // fetch, the slow part of a fresh score, is already done. Best-effort + bounded:
  // top few only, one at a time (never crowds a foreground open), skips already-cached
  // and Data-Saver, and cancels when the results change.
  useEffect(() => {
    if ((navigator as { connection?: { saveData?: boolean } }).connection?.saveData) return;
    const targets = results
      .filter((s) => s.kind !== "external" && Boolean(s.musicxml_url))
      .slice(0, PREFETCH_TOP);
    if (targets.length === 0) return;
    let cancelled = false;
    void (async () => {
      for (const score of targets) {
        if (cancelled) return;
        const url = api.libraryMusicXmlUrl(score);
        try {
          if ((await readPersistedXml(url)) != null) continue; // already warm
          const res = await fetch(url);
          if (res.ok) await writePersistedXml(url, await res.text());
        } catch {
          /* best-effort — a bad piece / offline just lazy-loads on open */
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [results]);

  // Build the filter payload, allowing per-control overrides (state updates are async).
  const filtersOf = (i = instrument, g = genre, s = solo, f = format, lv = level): LibraryFilters => ({
    instrument: i || undefined,
    genre: g || undefined,
    solo: s || undefined,
    format: f,
    level: lv || undefined,
  });

  // Pull-to-refresh: re-run the current query from page 1.
  const refresh = useCallback(
    () => runSearch(q, 1, source, sort, filtersOf()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runSearch, q, source, sort, instrument, genre, solo, format, level],
  );

  const liveSource = source === "imslp"; // live source has no sort/category metadata

  if (selected) {
    return (
      <LibraryDetail
        score={selected}
        onBack={() => setSelected(null)}
        onPractice={onPractice}
        backLabel="← Back"
      />
    );
  }

  // Offline: the server is unreachable, so drop the search UI (and the scary "can't
  // reach the practice server" error) and show the pieces saved for offline use — the
  // only ones that actually open without a connection.
  if (!online) {
    return (
      <div className="panel">
        <div className="row">
          <strong>Library</strong>
          <span className="hint">Offline</span>
        </div>
        {downloads.length === 0 ? (
          <p className="hint" style={{ marginTop: 8 }}>
            You&apos;re offline and haven&apos;t saved any pieces yet. While online, open a piece
            and tap <strong>Save offline</strong> to read it here with no connection.
          </p>
        ) : (
          <>
            <p className="hint" style={{ marginTop: 8 }}>
              {/* One sentence per count: a plural "s" spliced on as its own text node is
                  untranslatable, and the sentence around it has no fixed word order abroad. */}
              {downloads.length === 1
                ? "You're offline — showing the 1 piece you saved."
                : tf("You're offline — showing the {n} pieces you saved.", { n: downloads.length })}
            </p>
            <ul className="library-list">
              {downloads.map((d) => (
                <li key={d.uid}>
                  <button className="library-card" onClick={() => openScore(downloadedToScore(d))}>
                    <span className="library-card-title">
                      <span className="library-card-name">{d.title}</span>
                    </span>
                    <span className="hint">
                      {[d.composer, d.instrument].filter(Boolean).join(" · ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    );
  }

  // Playable MusicXML leads the list; external PDF links (IMSLP) follow. A stable sort,
  // so the server's relevance/composer/title order still decides ties within each format
  // — and it keeps every MusicXML above every PDF even after "Load more" appends another
  // page (the server returns each page MusicXML-then-PDF, so pages would otherwise interleave).
  const orderedResults = [...results].sort(
    (a, b) => (a.kind === "musicxml" ? 0 : 1) - (b.kind === "musicxml" ? 0 : 1),
  );
  const hasMore = results.length < total;

  return (
    <PullToRefresh onRefresh={refresh}>
    <div className="panel">
      <div className="row">
        <strong>Library</strong>
        <span className="hint">{total.toLocaleString(appLocale())} public-domain scores</span>
      </div>

      <form
        className="library-search"
        onSubmit={(e) => {
          e.preventDefault();
          track("library_searched", { source, has_query: q.trim().length > 0 });
          void runSearch(q, 1, source, sort, filtersOf());
        }}
      >
        <input
          type="search"
          value={q}
          placeholder="Search title, composer, genre…"
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="primary" type="submit" disabled={loading}>
          {loading && page === 1 ? "Searching…" : "Search"}
        </button>
      </form>

      <div className="library-controls">
        {sources.length > 1 && (
          <label className="a-ref">
            Source
            <Select
              value={source}
              onChange={(v) => {
                setSource(v);
                void runSearch(q, 1, v, sort, filtersOf());
              }}
              options={[
                { value: "", label: "All sources" },
                ...sources.map((s) => ({ value: s, label: s })),
              ]}
            />
          </label>
        )}
        <label className="a-ref">
          Instrument
          <Select
            value={instrument}
            disabled={liveSource}
            onChange={(v) => {
              setInstrument(v);
              void runSearch(q, 1, source, sort, filtersOf(v));
            }}
            options={[
              { value: "", label: "Any" },
              ...INSTRUMENTS.map((i) => ({ value: i, label: i })),
            ]}
          />
        </label>
        <label className="a-ref">
          Genre
          <Select
            value={genre}
            disabled={liveSource}
            onChange={(v) => {
              setGenre(v);
              void runSearch(q, 1, source, sort, filtersOf(instrument, v));
            }}
            options={[
              { value: "", label: "Any" },
              ...GENRES.map((g) => ({ value: g, label: g })),
            ]}
          />
        </label>
        <label className="a-ref">
          Level
          <Select
            value={level}
            disabled={liveSource}
            title={
              liveSource
                ? "IMSLP results carry no difficulty data"
                : "Difficulty banding read off the notation — picking a level hides pieces that haven't been rated yet"
            }
            onChange={(v) => {
              setLevel(v);
              void runSearch(q, 1, source, sort, filtersOf(instrument, genre, solo, format, v));
            }}
            options={[
              { value: "", label: "Any level" },
              { value: "beginner", label: "Beginner" },
              { value: "intermediate", label: "Intermediate" },
              { value: "advanced", label: "Advanced" },
              { value: "professional", label: "Professional" },
            ]}
          />
        </label>
        <label className="a-ref">
          Format
          <Select
            value={format}
            disabled={liveSource}
            title={
              liveSource
                ? "IMSLP is PDF-only — picking it as the source already picks the format"
                : "MusicXML scores render and can be played along; PDF results link out (IMSLP)"
            }
            onChange={(v) => {
              const next = v as LibraryFormat;
              setFormat(next);
              void runSearch(q, 1, source, sort, filtersOf(instrument, genre, solo, next));
            }}
            options={[
              { value: "all", label: "All formats" },
              { value: "musicxml", label: "MusicXML (playable)" },
              { value: "pdf", label: "PDF (links out)" },
            ]}
          />
        </label>
        <label className="a-ref">
          Sort by
          <Select
            value={sort}
            disabled={liveSource}
            title={liveSource ? "IMSLP results are ordered by its own relevance" : undefined}
            onChange={(v) => {
              const next = v as LibrarySort;
              setSort(next);
              void runSearch(q, 1, source, next, filtersOf());
            }}
            options={[
              { value: "relevance", label: "Relevance" },
              { value: "composer", label: "Composer" },
              { value: "title", label: "Title" },
              { value: "difficulty", label: "Easiest first" },
            ]}
          />
        </label>
        <label className="library-solo-toggle" title="Show only single-part (solo) pieces">
          <input
            type="checkbox"
            checked={solo}
            disabled={liveSource}
            onChange={(e) => {
              setSolo(e.target.checked);
              void runSearch(q, 1, source, sort, filtersOf(instrument, genre, e.target.checked));
            }}
          />
          Solo only
        </label>
      </div>

      {error && <p className="status-bad mono">{error}</p>}

      {loading && results.length === 0 && (
        <div style={{ display: "grid", gap: 8 }}>
          {[0, 1, 2, 3, 4].map((i) => (
            <div key={i} className="library-card" style={{ pointerEvents: "none" }}>
              <Skeleton style={{ height: 14, width: "55%" }} />
              <Skeleton style={{ height: 10, width: "80%", marginTop: 6 }} />
            </div>
          ))}
        </div>
      )}

      <ul className="library-list">
        {groupMovements(orderedResults).map((item) => {
          if (item.kind === "single") {
            const s = item.score;
            return (
              <li key={s.uid}>
                <button className="library-card" onClick={() => openScore(s)}>
                  <span className="library-card-title">
                    <span className="library-card-name">{s.title}</span>
                    {s.is_solo && <span className="badge-solo">Solo</span>}
                    {s.kind === "external" && <span className="badge-pdf">PDF</span>}
                  </span>
                  <span className="hint">
                    {[s.composer, s.instrument, s.genre, s.n_notes ? `${s.n_notes} notes` : null, s.difficulty_label, s.source]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              </li>
            );
          }
          const open = expandedWorks.has(item.workUid);
          const movements = workMovements[item.workUid] ?? item.movements;
          return (
            <li key={item.workUid}>
              <button
                className="library-card library-work-card"
                aria-expanded={open}
                onClick={() => toggleWork(item)}
              >
                <span className="library-card-title">
                  <span className="library-card-name">{item.title}</span>
                  <span className="badge-work">{open ? "▾" : "▸"} movements</span>
                </span>
                <span className="hint">
                  {[item.composer, item.instrument, "multi-movement work", item.source]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </button>
              {open && (
                <ul className="library-movements">
                  {movements.map((m, i) => (
                    <li key={m.uid}>
                      <button className="library-movement" onClick={() => openScore(m)}>
                        <span className="library-movement-num">{m.movement_number ?? i + 1}</span>
                        <span className="library-movement-name">{movementLabel(item, m)}</span>
                        {m.n_notes ? <span className="hint">{m.n_notes} notes</span> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ul>

      {!loading && !error && results.length === 0 && (
        <p className="hint">
          {q.trim() === "" ? (
            <>
              The library is empty — no scores have been ingested yet. On the backend, run{" "}
              <code>python -m app.library.ingest_thesession</code> (folk, auto-downloads) or{" "}
              <code>python -m app.library.ingest</code> (PDMX) to populate it.
            </>
          ) : (
            <>No matches for “{q}”. Try fewer or different words.</>
          )}
        </p>
      )}

      {hasMore && (
        <button
          className="text-btn"
          onClick={() => void runSearch(q, page + 1, source, sort, filtersOf())}
          disabled={loading}
        >
          {loading ? "Loading…" : `Load more (${results.length} of ${total})`}
        </button>
      )}

      <p className="hint">
        Scores are public-domain MusicXML from the PDMX dataset. Open one to view the notation,
        download it, or score your playing against it. Requires the backend running with an
        ingested catalog (<code>python -m app.library.ingest</code>).
      </p>
    </div>
    </PullToRefresh>
  );
}
