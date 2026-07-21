import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { deleteImport, listImports } from "../api/imports.ts";
import { captureFile } from "./importCapture.ts";
import { useImports } from "../state/useImports.ts";
import { useReaderSession } from "../state/useReaderSession.ts";
import { track } from "../analytics/track.ts";

// The PDF reader (and pdf.js behind it) is heavy and only needed once a scan is
// opened — lazy-load it so it never touches the eager Library bundle.
const PdfReader = lazy(() => import("./PdfReader.tsx").then((m) => ({ default: m.PdfReader })));

// Same reasoning for the camera scanner: it pulls in the whole warp/PDF-encode
// pipeline and is only reachable from an explicit tap.
const ScanCapture = lazy(() =>
  import("./scan/ScanCapture.tsx").then((m) => ({ default: m.ScanCapture })),
);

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
  const [format, setFormat] = useState<LibraryFormat>(snap?.format ?? "all");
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
      });
    }
  }, [runSearch]);

  // Persist the session so the next reopen restores it. Writing here also refreshes
  // the staleness clock while the user is actively browsing.
  useEffect(() => {
    writeCache<LibrarySnapshot>(SNAPSHOT_KEY, {
      q, source, sort, instrument, genre, solo, format, sources, results, total, page,
    });
  }, [q, source, sort, instrument, genre, solo, format, sources, results, total, page]);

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
              You&apos;re offline — showing the {downloads.length} piece
              {downloads.length === 1 ? "" : "s"} you saved.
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
        <span className="hint">{total.toLocaleString()} public-domain scores</span>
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

      <MyImports onPractice={onPractice} />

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

/**
 * Your imported scores — the Library's supply path.
 *
 * The corpus is public-domain and read-only; this is the shelf for music that
 * isn't in it (a teacher's arrangement, an exam piece, something engraved at home).
 * Before this, opening a MusicXML file played it once and the file lived only on
 * that device — it couldn't be saved to repertoire or assigned to a class. An
 * import is a real LibraryScore (`source: "user"`), so everything that already
 * works on one works on it.
 *
 * The server-backed MusicXML list is hidden when signed out — an import belongs to
 * someone, and an empty section prompting a stranger to sign in is noise. Scanning
 * is the exception: a photographed page is warped, encoded and pinned entirely on
 * the device, so it needs no account and stays offered either way.
 */
function MyImports({ onPractice }: { onPractice: (s: LibraryScore, m: ScoreMode) => void }) {
  const [mine, setMine] = useState<LibraryScore[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const signedIn = Boolean(useCommunityAuth((s) => s.user));
  // Local PDF scans (view-only) live client-side, separate from the server MusicXML
  // imports above — they never need an account or a round-trip.
  const pdfs = useImports((s) => s.list);
  const removePdf = useImports((s) => s.remove);
  // The open scan lives in a module-level store, not component state, so leaving Library and
  // coming back (the tab shell remounts `<main key={tab}>`) does NOT drop the reader — it
  // re-shows the same scan, already decoded (see useReaderSession).
  const reading = useReaderSession((s) => s.open);
  const openReader = useReaderSession((s) => s.openReader);
  const closeReader = useReaderSession((s) => s.closeReader);
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    if (!signedIn) return setMine([]);
    let live = true;
    void listImports().then((xs) => live && setMine(xs));
    return () => {
      live = false;
    };
  }, [signedIn]);

  // Always shown: Scan needs no account, so there is now an import path to offer
  // every visitor. (Before scanning existed this returned null when signed out,
  // because the only paths on offer were server-backed.)

  const onPick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      // One capture, routed by content: a PDF scan is stored locally and opened in the
      // reader; a MusicXML/.mxl goes to the server and becomes a gradeable piece.
      const { pdfMeta } = await import("./pdfjs.ts");
      const title = file.name.replace(/\.[^.]+$/, "");
      const res = await captureFile(file, { title, source: "file" }, pdfMeta);
      if (res.error) setError(res.error);
      else if (res.score) setMine((xs) => [res.score!, ...(xs ?? [])]);
      else if (res.savedImport) openReader(res.savedImport); // open the scan right away
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = ""; // re-picking the same file must re-fire
    }
  };

  const remove = async (score: LibraryScore) => {
    if (!(await deleteImport(score.ext_id))) return;
    setMine((xs) => (xs ?? []).filter((s) => s.ext_id !== score.ext_id));
  };

  return (
    <section className="feed-section" style={{ marginTop: 8 }}>
      <div className="feed-section-head">
        <h2 style={{ fontSize: "0.95rem" }}>Your own music</h2>
        <div style={{ display: "flex", gap: 6 }}>
          <button
            className="tonal"
            disabled={busy}
            onClick={() => setScanning(true)}
          >
            Scan
          </button>
          <button
            className="tonal"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {busy ? "Importing…" : "Import"}
          </button>
        </div>
      </div>

      <input
        ref={fileRef}
        type="file"
        // No `accept` filter: iOS hands MusicXML an inconsistent UTI and a filter
        // greys the file out in the Files picker (same reason ScorePractice omits it).
        style={{ display: "none" }}
        onChange={(e) => void onPick(e.target.files?.[0])}
      />

      {error && <p className="form-error">{error}</p>}

      {mine === null ? null : mine.length === 0 ? (
        // A prominent invitation, not a footnote — bringing your own repertoire (a
        // teacher's assignment, a competition piece) is a primary reason to be here.
        <button
          className="tonal"
          disabled={busy}
          onClick={() => fileRef.current?.click()}
          style={{ width: "100%", padding: "14px 16px", textAlign: "left", display: "block" }}
        >
          <strong>Import your own sheet music</strong>
          <div className="hint" style={{ margin: "3px 0 0" }}>
            Add a MusicXML or .mxl file — your teacher&apos;s assignment, a competition piece,
            anything you&apos;re working on — then play along and get it graded like any library
            piece. Only have it on paper? Tap Scan to photograph the page and keep it here to
            read (view-only — a photo isn&apos;t notation, so it can&apos;t be graded).
          </div>
        </button>
      ) : (
        <div style={{ display: "grid", gap: 6 }}>
          {mine.map((s) => (
            <div key={s.ext_id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                className="chip"
                style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                onClick={() => onPractice(s, "live")}
                title={s.composer ?? undefined}
              >
                {s.title}
              </button>
              <button
                className="chip"
                style={{ opacity: 0.7 }}
                aria-label={`Delete ${s.title}`}
                onClick={() => void remove(s)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}

      {pdfs.length > 0 && (
        <div style={{ display: "grid", gap: 6, marginTop: mine && mine.length ? 10 : 0 }}>
          <div className="hint" style={{ fontSize: "0.78rem" }}>Saved scans — read in-app (view-only)</div>
          {pdfs.map((p) => (
            <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button
                className="chip"
                style={{ flex: 1, textAlign: "left", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                onClick={() => openReader(p)}
                title={p.composer ?? undefined}
              >
                📄 {p.title}
              </button>
              <button
                className="chip"
                style={{ opacity: 0.7 }}
                aria-label={`Delete ${p.title}`}
                onClick={() => void removePdf(p.id)}
              >
                Delete
              </button>
            </div>
          ))}
        </div>
      )}

      {scanning && (
        <Suspense fallback={null}>
          <ScanCapture
            onCancel={() => setScanning(false)}
            onSaved={(saved) => {
              setScanning(false);
              openReader(saved); // straight into the reader, like a picked PDF
            }}
          />
        </Suspense>
      )}

      {reading && (
        <Suspense fallback={null}>
          <PdfReader importId={reading.id} title={reading.title} onClose={() => closeReader()} />
        </Suspense>
      )}
    </section>
  );
}
