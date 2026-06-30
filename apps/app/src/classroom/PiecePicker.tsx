/**
 * PiecePicker — a bottom sheet for attaching a Library score to a class
 * assignment. The teacher searches the public-domain catalog and taps a result;
 * we hand back the chosen LibraryScore so the composer can attach it (and the
 * student can later open its sheet music to play along).
 *
 * Only playable (MusicXML) scores can be attached — PDF-only (external) results
 * have nothing to open, so the search is pinned to the MusicXML format.
 */
import { useEffect, useRef, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";

interface PiecePickerProps {
  onPick: (score: LibraryScore) => void;
  onClose: () => void;
}

const PER_PAGE = 20;

export function PiecePicker({ onPick, onClose }: PiecePickerProps) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LibraryScore[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // One in-flight search at a time: a newer query aborts the older so a slow stale
  // response can never overwrite fresher results (mirrors LibrarySearch).
  const abortRef = useRef<AbortController | null>(null);

  // Focus the search box on open, and browse the catalog so the sheet isn't blank.
  useEffect(() => {
    inputRef.current?.focus();
    void run("");
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close on Escape, like the app's other dismissible sheets.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const run = async (query: string) => {
    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchLibrary(
        query, 1, PER_PAGE, undefined, "relevance", { format: "musicxml" }, ac.signal,
      );
      if (abortRef.current !== ac) return;
      setResults(res.results);
      setSearched(true);
    } catch (e) {
      if (ac.signal.aborted) return;
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (abortRef.current === ac) setLoading(false);
    }
  };

  return (
    <div className="picker-scrim" role="dialog" aria-label="Attach a piece" onClick={onClose}>
      <div className="picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong>Attach a piece</strong>
          <button className="text-btn" onClick={onClose}>
            Close
          </button>
        </div>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          Search the Library and pick a piece for your students to play.
        </p>

        <form
          className="piece-picker-search"
          onSubmit={(e) => {
            e.preventDefault();
            void run(q);
          }}
        >
          <input
            ref={inputRef}
            type="search"
            value={q}
            placeholder="Search title, composer, genre…"
            onChange={(e) => setQ(e.target.value)}
          />
          <button className="primary" type="submit" disabled={loading}>
            {loading ? "…" : "Search"}
          </button>
        </form>

        {error && <p className="form-error">{error}</p>}

        {!error && searched && results.length === 0 && !loading && (
          <p className="hint">
            {q.trim() === ""
              ? "No pieces are in the Library yet."
              : `No matches for “${q}”. Try fewer or different words.`}
          </p>
        )}

        {results.length > 0 && (
          <ul className="picker-list">
            {results.map((s) => (
              <li key={s.uid}>
                <button className="picker-row" onClick={() => onPick(s)}>
                  <span className="picker-row-text">
                    <span className="picker-row-title">{s.title}</span>
                    <span className="picker-row-sub">
                      {[s.composer, s.instrument, s.genre, s.source]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <span className="picker-row-go">Attach</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
