import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type LibraryFilters,
  type LibraryFormat,
  type LibraryScore,
  type LibrarySort,
} from "../api/client.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { groupMovements, type LibraryItem, type WorkGroup } from "./groupMovements.ts";
import { LibraryDetail } from "./LibraryDetail.tsx";
import { WorkAlbum } from "./WorkAlbum.tsx";
import { CoverTile } from "./CoverTile.tsx";
import { Select } from "../ui/Select.tsx";
import { PullToRefresh } from "../ui/PullToRefresh.tsx";
import { DEFAULT_TTL, isFresh, readCache, writeCache } from "../state/resourceCache.ts";
import { readPersistedXml, writePersistedXml } from "../omr/xmlStore.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { useDownloads, type DownloadedPiece } from "../state/useDownloads.ts";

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
  sources: string[];
  results: LibraryScore[];
  total: number;
  page: number;
  view?: LibraryView;
}

/** How the result list is organized: everything mixed, only collections
 *  (multi-movement works), only standalone pieces, or grouped by composer. */
type LibraryView = "all" | "collections" | "pieces" | "composers";

const VIEWS: Array<{ value: LibraryView; label: string }> = [
  { value: "all", label: "All" },
  { value: "collections", label: "Collections" },
  { value: "pieces", label: "Pieces" },
  { value: "composers", label: "Composers" },
];

/** Group results under their composer, alphabetically, unknowns last. */
function composerGroups(items: LibraryItem[]): Array<[string, LibraryItem[]]> {
  const groups = new Map<string, LibraryItem[]>();
  for (const it of items) {
    const name =
      (it.kind === "single" ? it.score.composer : it.composer)?.trim() || "Unknown composer";
    const g = groups.get(name);
    if (g) g.push(it);
    else groups.set(name, [it]);
  }
  return [...groups.entries()].sort(([a], [b]) =>
    a === "Unknown composer" ? 1 : b === "Unknown composer" ? -1 : a.localeCompare(b),
  );
}

// Curated filter values. Backend matches as a case-insensitive substring, so these
// cover the common instrument labels (incl. the strings family) and genres.
const INSTRUMENTS = ["Violin", "Viola", "Cello", "Strings", "Piano", "Voice", "Choir", "Guitar", "Flute"];
const GENRES = ["classical", "folk", "traditional", "jazz", "pop", "ragtime"];

interface LibrarySearchProps {
  /** Set the active score + switch to the Score tab (live play-along or upload). */
  onPractice: (score: LibraryScore, mode: ScoreMode) => void;
}

/**
 * The Library tab: search the public-domain MusicXML corpus (PDMX), browse
 * results, open one to view its notation / download / practice. Empty query
 * browses the catalog. Selecting a result shows LibraryDetail.
 */
export function LibrarySearch({ onPractice }: LibrarySearchProps) {
  // Restore the last session (if any) so a reopen shows results immediately.
  const snap = readCache<LibrarySnapshot>(SNAPSHOT_KEY)?.data;
  const [q, setQ] = useState(snap?.q ?? "");
  const [source, setSource] = useState(snap?.source ?? ""); // "" = all sources
  const [sort, setSort] = useState<LibrarySort>(snap?.sort ?? "relevance");
  const [instrument, setInstrument] = useState(snap?.instrument ?? "");
  const [genre, setGenre] = useState(snap?.genre ?? "");
  const [solo, setSolo] = useState(snap?.solo ?? false);
  const [format, setFormat] = useState<LibraryFormat>(snap?.format ?? "musicxml");
  const [sources, setSources] = useState<string[]>(snap?.sources ?? []);
  const [results, setResults] = useState<LibraryScore[]>(snap?.results ?? []);
  const [total, setTotal] = useState(snap?.total ?? 0);
  const [page, setPage] = useState(snap?.page ?? 1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LibraryScore | null>(null);
  const [view, setView] = useState<LibraryView>(snap?.view ?? "all");
  // Collection opened as an album-style page (WorkAlbum) — it fetches and shows
  // the work's complete movement list, not just what the search happened to load.
  const [openWork, setOpenWork] = useState<WorkGroup | null>(null);
  const online = useConnectivity((s) => s.online);
  const downloads = useDownloads((s) => s.list);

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

  // First open: browse the catalog (playable MusicXML, the default). Reopen with a
  // fresh snapshot: keep the restored results, no network. Reopen with a stale one
  // (untouched past the TTL): quietly re-run that same query so the list is current.
  useEffect(() => {
    const entry = readCache<LibrarySnapshot>(SNAPSHOT_KEY);
    if (!entry) {
      void runSearch("", 1, "", "relevance", { format: "musicxml" });
    } else if (!isFresh(entry, DEFAULT_TTL)) {
      const s = entry.data;
      void runSearch(s.q, 1, s.source, s.sort, {
        instrument: s.instrument || undefined,
        genre: s.genre || undefined,
        solo: s.solo || undefined,
        format: s.format,
      });
    }
  }, [runSearch]);

  // Persist the session so the next reopen restores it. Writing here also refreshes
  // the staleness clock while the user is actively browsing.
  useEffect(() => {
    writeCache<LibrarySnapshot>(SNAPSHOT_KEY, {
      q, source, sort, instrument, genre, solo, format, sources, results, total, page, view,
    });
  }, [q, source, sort, instrument, genre, solo, format, sources, results, total, page, view]);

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
  const filtersOf = (i = instrument, g = genre, s = solo, f = format): LibraryFilters => ({
    instrument: i || undefined,
    genre: g || undefined,
    solo: s || undefined,
    format: f,
  });

  // Pull-to-refresh: re-run the current query from page 1.
  const refresh = useCallback(
    () => runSearch(q, 1, source, sort, filtersOf()),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runSearch, q, source, sort, instrument, genre, solo, format],
  );

  const liveSource = source === "imslp"; // live source has no sort/category metadata

  if (selected) {
    return (
      <LibraryDetail
        score={selected}
        onBack={() => setSelected(null)}
        onPractice={onPractice}
        backLabel={openWork ? "← Collection" : undefined}
      />
    );
  }

  // A collection opened from the list: album-style page of its pieces.
  if (openWork) {
    return (
      <WorkAlbum work={openWork} onBack={() => setOpenWork(null)} onOpen={setSelected} />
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
              You&apos;re offline — showing the {downloads.length} piece
              {downloads.length === 1 ? "" : "s"} you saved.
            </p>
            <ul className="library-list">
              {downloads.map((d) => (
                <li key={d.uid}>
                  <button className="library-card" onClick={() => setSelected(downloadedToScore(d))}>
                    <span className="library-card-title">
                      <span className="library-card-name">{d.title}</span>
                    </span>
                    {d.composer && <span className="library-card-composer">{d.composer}</span>}
                    <span className="library-card-tags">
                      <span className="tag-chip tag-play">Playable</span>
                      {d.instrument && <span className="tag-chip">{d.instrument}</span>}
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

  const hasMore = results.length < total;

  // Results organized the Violy way: works collapse into collection (album)
  // cards, everything else is a formatted piece row; the tabs narrow the view.
  const items = groupMovements(results);
  const shown =
    view === "collections"
      ? items.filter((it) => it.kind === "work")
      : view === "pieces"
        ? items.filter((it) => it.kind === "single")
        : items;

  const renderItem = (item: LibraryItem) => {
    if (item.kind === "single") {
      const s = item.score;
      return (
        <li key={s.uid}>
          <button className="library-card" onClick={() => setSelected(s)}>
            <span className="library-card-title">
              <span className="library-card-name">{s.title}</span>
            </span>
            <span className="library-card-composer">{s.composer ?? "Unknown composer"}</span>
            <span className="library-card-tags">
              {s.kind === "external" ? (
                <span className="tag-chip">PDF</span>
              ) : (
                <span className="tag-chip tag-play">Playable</span>
              )}
              {s.is_solo && <span className="tag-chip tag-solo">Solo</span>}
              {s.instrument && <span className="tag-chip">{s.instrument}</span>}
              {s.genre && <span className="tag-chip">{s.genre}</span>}
            </span>
          </button>
        </li>
      );
    }
    return (
      <li key={item.workUid}>
        <button className="library-card library-album-card" onClick={() => setOpenWork(item)}>
          <CoverTile title={item.title} composer={item.composer} />
          <span className="library-album-body">
            <span className="library-card-title">
              <span className="library-card-name">{item.title}</span>
            </span>
            <span className="library-card-composer">{item.composer ?? "Unknown composer"}</span>
            <span className="library-card-tags">
              <span className="badge-work">Collection</span>
              {item.instrument && <span className="tag-chip">{item.instrument}</span>}
            </span>
          </span>
          <span className="album-piece-chevron" aria-hidden="true">›</span>
        </button>
      </li>
    );
  };

  return (
    <PullToRefresh onRefresh={refresh}>
    <div className="panel">
      <div className="row">
        <strong>Library</strong>
        <span className="hint">{total.toLocaleString()} public-domain scores</span>
      </div>

      <form
        className="library-search"
        onSubmit={(e) => {
          e.preventDefault();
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
              { value: "musicxml", label: "MusicXML (playable)" },
              { value: "pdf", label: "PDF (links out)" },
              { value: "all", label: "All formats" },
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

      {results.length > 0 && (
        <div className="segmented library-view-tabs">
          {VIEWS.map((v) => (
            <button
              key={v.value}
              type="button"
              className={`segment${view === v.value ? " segment-active" : ""}`}
              onClick={() => setView(v.value)}
            >
              {v.label}
            </button>
          ))}
        </div>
      )}

      {view === "composers" ? (
        composerGroups(items).map(([name, group]) => (
          <section key={name} className="library-composer-group">
            <h3 className="library-group-head">
              <span className="library-group-name">{name}</span>
              <span className="hint">
                {group.length} result{group.length === 1 ? "" : "s"}
              </span>
            </h3>
            <ul className="library-list">{group.map(renderItem)}</ul>
          </section>
        ))
      ) : (
        <>
          <ul className="library-list">{shown.map(renderItem)}</ul>
          {!loading && results.length > 0 && shown.length === 0 && (
            <p className="hint">
              {view === "collections"
                ? "No collections in these results — collections group the movements of a larger work (a partita, a set of caprices)."
                : "No standalone pieces in these results."}
            </p>
          )}
        </>
      )}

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
