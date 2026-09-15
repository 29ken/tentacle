/**
 * PiecePicker — a bottom sheet for attaching Library scores to a class
 * assignment. The teacher searches the public-domain catalog and taps results;
 * each tap toggles that score on the assignment (a lesson usually sets a few:
 * a scale, an etude, the repertoire), and the sheet stays open until they're
 * done — so picking three pieces is three taps, not three trips.
 *
 * Only playable (MusicXML) scores can be attached — PDF-only (external) results
 * have nothing to open, so the search is pinned to the MusicXML format.
 */
import { useEffect, useRef, useState } from "react";
import { api, type LibraryScore } from "../api/client.ts";
import { exerciseLabel, type ExerciseFamily } from "../scales/exercises.ts";
import { ROOTS, SCALE_TYPES, type Root, type ScaleType } from "../scales/scales.ts";
import { SCALE_SOURCE } from "../api/community.ts";
import { useDismissOnEscape } from "../community/useDismissOnEscape.ts";
import { useTf } from "../i18n.ts";

/** The scale families a teacher can set. Every one of these is something the
 *  Scales tool already generates and grades, which is the whole reason a scale
 *  is assignable at all — see `scaleAssignment`. */
const SCALE_FAMILIES: { value: ExerciseFamily; label: string }[] = [
  { value: "scales", label: "Scale" },
  { value: "arpeggios", label: "Arpeggio" },
  { value: "brokenThirds", label: "Broken 3rds" },
  { value: "stringCrossing", label: "String crossing" },
];

/**
 * The reference we attach for a scale, shaped as a LibraryScore so the composer
 * can hold one list of attachments.
 *
 * `ext_id` is the exercise's LABEL, and it must be byte-identical to the one
 * `ScalePractice` records — a finished scale run is written to practice history
 * under the key `scale:<label>`, which is the same `<source>:<ext_id>` shape the
 * homework reporter matches on. So the label is built by calling the very same
 * `exerciseLabel` the Scales tool uses rather than being re-spelled here; if that
 * function ever changes, both sides move together.
 */
export function scaleAssignment(
  family: ExerciseFamily,
  root: Root,
  type: ScaleType,
): LibraryScore {
  // Only root/type reach the label for these families; the rest of ExerciseParams
  // is required by the type, not read by it.
  const label = exerciseLabel(family, {
    root,
    type,
    startOctave: 3,
    octaves: 2,
    direction: "updown",
  });
  return {
    uid: `${SCALE_SOURCE}:${label}`,
    source: SCALE_SOURCE,
    ext_id: label,
    title: label,
    instrument: "Scales",
    kind: "musicxml",
    // A scale has no sheet to fetch — it's generated on the device. The server
    // stores "" for it and the client opens the Scales tool instead.
    musicxml_url: "",
  };
}

interface PiecePickerProps {
  /** `uid`s of the scores already attached — those rows read as picked. */
  attached: string[];
  /** Attach the score, or detach it when it's already on the assignment. */
  onToggle: (score: LibraryScore) => void;
  onClose: () => void;
  /** Attaching more is refused past this many (the server's cap). */
  max: number;
}

const PER_PAGE = 20;

export function PiecePicker({ attached, onToggle, onClose, max }: PiecePickerProps) {
  // Library scores or scales — a lesson usually sets both, so they share one
  // sheet with a toggle rather than living behind two different buttons.
  const [mode, setMode] = useState<"library" | "scales">("library");
  const [q, setQ] = useState("");
  const [results, setResults] = useState<LibraryScore[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  // One in-flight search at a time: a newer query aborts the older so a slow stale
  // response can never overwrite fresher results (mirrors LibrarySearch).
  const abortRef = useRef<AbortController | null>(null);
  const picked = new Set(attached);
  const full = picked.size >= max;

  // Focus the search box on open, and browse the catalog so the sheet isn't blank.
  useEffect(() => {
    inputRef.current?.focus();
    void run("");
    return () => abortRef.current?.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Close on Escape, like the app's other dismissible sheets.
  useDismissOnEscape(onClose);
  const tf = useTf();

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
    <div className="picker-scrim" role="dialog" aria-label="Attach pieces" onClick={onClose}>
      <div className="picker-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <strong>Attach pieces</strong>
          {/* Word and count are separate nodes so the word still translates —
              the DOM translator matches whole text nodes, not fragments. */}
          <button className="text-btn" onClick={onClose}>
            {picked.size > 0 ? "Done" : "Close"}
            {picked.size > 0 && <span> ({picked.size})</span>}
          </button>
        </div>
        <p className="hint" style={{ margin: "2px 0 0" }}>
          {full
            ? "That's the most pieces one assignment can set. Remove one to swap it out."
            : mode === "library"
              ? "Search the Library and pick the pieces for your students to play — tap as many as the assignment needs."
              : "Set a scale or drill. Students play it in the Scales tool and it's graded and turned in the same way a piece is."}
        </p>

        <div className="segmented" role="group" aria-label="Piece source" style={{ marginTop: 8 }}>
          {(["library", "scales"] as const).map((m) => (
            <button
              key={m}
              aria-pressed={mode === m}
              className={["segment", mode === m ? "segment-active" : ""].join(" ")}
              onClick={() => setMode(m)}
            >
              {m === "library" ? "Library" : "Scales"}
            </button>
          ))}
        </div>

        {mode === "scales" && (
          <ScaleChooser picked={picked} full={full} onToggle={onToggle} />
        )}

        {mode === "library" && (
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
        )}

        {mode === "library" && error && <p className="form-error">{error}</p>}

        {mode === "library" && !error && searched && results.length === 0 && !loading && (
          <p className="hint">
            {q.trim() === ""
              ? "No pieces are in the Library yet."
              : tf("No matches for “{q}”. Try fewer or different words.", { q })}
          </p>
        )}

        {mode === "library" && results.length > 0 && (
          <ul className="picker-list">
            {results.map((s) => {
              const on = picked.has(s.uid);
              return (
                <li key={s.uid}>
                  <button
                    className={`picker-row${on ? " picker-row-on" : ""}`}
                    // A full assignment can still DETACH — only adding is blocked.
                    disabled={full && !on}
                    aria-pressed={on}
                    onClick={() => onToggle(s)}
                  >
                    <span className="picker-row-text">
                      <span className="picker-row-title" translate="no">
                        {s.title}
                      </span>
                      <span className="picker-row-sub">
                        {[s.composer, s.instrument, s.genre, s.source]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className="picker-row-go">
                      {on && <span aria-hidden="true">✓ </span>}
                      {on ? "Attached" : "Attach"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}


/** Pick a scale/drill by root and type — the same choices the Scales tool
 *  offers, so whatever a teacher sets here is something a student can actually
 *  open and be graded on. */
function ScaleChooser({
  picked,
  full,
  onToggle,
}: {
  picked: Set<string>;
  full: boolean;
  onToggle: (score: LibraryScore) => void;
}) {
  const [family, setFamily] = useState<ExerciseFamily>("scales");
  const [rootName, setRootName] = useState(ROOTS[0].name);
  const [typeId, setTypeId] = useState(SCALE_TYPES[0].id);

  const root = ROOTS.find((r) => r.name === rootName) ?? ROOTS[0];
  const type = SCALE_TYPES.find((t) => t.id === typeId) ?? SCALE_TYPES[0];
  const score = scaleAssignment(family, root, type);
  const on = picked.has(score.uid);

  return (
    <div style={{ marginTop: 8 }}>
      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
        <select
          value={family}
          onChange={(e) => setFamily(e.target.value as ExerciseFamily)}
          aria-label="Exercise type"
        >
          {SCALE_FAMILIES.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </select>
        <select
          value={rootName}
          onChange={(e) => setRootName(e.target.value)}
          aria-label="Key"
        >
          {ROOTS.map((r) => (
            <option key={r.name} value={r.name}>
              {r.name}
            </option>
          ))}
        </select>
        <select value={typeId} onChange={(e) => setTypeId(e.target.value)} aria-label="Scale">
          {SCALE_TYPES.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>
      <button
        className={`picker-row${on ? " picker-row-on" : ""}`}
        disabled={full && !on}
        aria-pressed={on}
        onClick={() => onToggle(score)}
        style={{ marginTop: 8, width: "100%" }}
      >
        <span className="picker-row-text">
          <span className="picker-row-title" translate="no">
            {score.title}
          </span>
          <span className="picker-row-sub">Played and graded in the Scales tool</span>
        </span>
        <span className="picker-row-go">
          {on && <span aria-hidden="true">✓ </span>}
          {on ? "Attached" : "Attach"}
        </span>
      </button>
    </div>
  );
}
