import { useCallback, useEffect, useState } from "react";
import {
  api,
  type LibraryFilters,
  type LibraryFormat,
  type LibraryScore,
  type LibrarySort,
} from "../api/client.ts";
import type { ScoreMode } from "./useActiveScore.ts";
import { LibraryDetail } from "./LibraryDetail.tsx";

const PER_PAGE = 20;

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
  const [q, setQ] = useState("");
  const [source, setSource] = useState(""); // "" = all sources
  const [sort, setSort] = useState<LibrarySort>("relevance");
  const [instrument, setInstrument] = useState("");
  const [genre, setGenre] = useState("");
  const [solo, setSolo] = useState(false);
  const [format, setFormat] = useState<LibraryFormat>("musicxml");
  const [sources, setSources] = useState<string[]>([]);
  const [results, setResults] = useState<LibraryScore[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<LibraryScore | null>(null);

  const runSearch = useCallback(
    async (
      query: string,
      nextPage: number,
      src: string,
      sortBy: LibrarySort,
      filters: LibraryFilters,
    ) => {
      setLoading(true);
      setError(null);
      try {
        const res = await api.searchLibrary(
          query, nextPage, PER_PAGE, src || undefined, sortBy, filters,
        );
        setTotal(res.total);
        setPage(res.page);
        setSources(res.sources);
        setResults((prev) => (nextPage === 1 ? res.results : [...prev, ...res.results]));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // Browse the catalog on first open (playable MusicXML only, the default).
  useEffect(() => {
    void runSearch("", 1, "", "relevance", { format: "musicxml" });
  }, [runSearch]);

  // Build the filter payload, allowing per-control overrides (state updates are async).
  const filtersOf = (i = instrument, g = genre, s = solo, f = format): LibraryFilters => ({
    instrument: i || undefined,
    genre: g || undefined,
    solo: s || undefined,
    format: f,
  });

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

  const hasMore = results.length < total;

  return (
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
            <select
              value={source}
              onChange={(e) => {
                setSource(e.target.value);
                void runSearch(q, 1, e.target.value, sort, filtersOf());
              }}
            >
              <option value="">All sources</option>
              {sources.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="a-ref">
          Instrument
          <select
            value={instrument}
            disabled={liveSource}
            onChange={(e) => {
              setInstrument(e.target.value);
              void runSearch(q, 1, source, sort, filtersOf(e.target.value));
            }}
          >
            <option value="">Any</option>
            {INSTRUMENTS.map((i) => (
              <option key={i} value={i}>
                {i}
              </option>
            ))}
          </select>
        </label>
        <label className="a-ref">
          Genre
          <select
            value={genre}
            disabled={liveSource}
            onChange={(e) => {
              setGenre(e.target.value);
              void runSearch(q, 1, source, sort, filtersOf(instrument, e.target.value));
            }}
          >
            <option value="">Any</option>
            {GENRES.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <label className="a-ref">
          Format
          <select
            value={format}
            disabled={liveSource}
            title={
              liveSource
                ? "IMSLP is PDF-only — picking it as the source already picks the format"
                : "MusicXML scores render and can be played along; PDF results link out (IMSLP)"
            }
            onChange={(e) => {
              const next = e.target.value as LibraryFormat;
              setFormat(next);
              void runSearch(q, 1, source, sort, filtersOf(instrument, genre, solo, next));
            }}
          >
            <option value="musicxml">MusicXML (playable)</option>
            <option value="pdf">PDF (links out)</option>
            <option value="all">All formats</option>
          </select>
        </label>
        <label className="a-ref">
          Sort by
          <select
            value={sort}
            disabled={liveSource}
            title={liveSource ? "IMSLP results are ordered by its own relevance" : undefined}
            onChange={(e) => {
              const next = e.target.value as LibrarySort;
              setSort(next);
              void runSearch(q, 1, source, next, filtersOf());
            }}
          >
            <option value="relevance">Relevance</option>
            <option value="composer">Composer</option>
            <option value="title">Title</option>
          </select>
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

      <ul className="library-list">
        {results.map((s) => (
          <li key={s.uid}>
            <button className="library-card" onClick={() => setSelected(s)}>
              <span className="library-card-title">
                {s.title}
                {s.is_solo && <span className="badge-solo">Solo</span>}
                {s.kind === "external" && <span className="badge-pdf">PDF</span>}
              </span>
              <span className="hint">
                {[s.composer, s.instrument, s.genre, s.n_notes ? `${s.n_notes} notes` : null, s.source]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </button>
          </li>
        ))}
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
  );
}
