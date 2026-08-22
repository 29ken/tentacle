import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";

/**
 * The page picker that stands in front of "Export PDF".
 *
 * WHY THERE IS A STEP HERE AT ALL. The export's job is "send my teacher the bowings", and
 * that is nearly always a couple of pages out of a part that runs to forty. Exporting the
 * whole document by reflex was wrong twice over: it is a minutes-long rasterise on a phone
 * (every page is re-rendered at 2200px and JPEG-encoded, one at a time, by design), and it
 * produces a file too big to email — for the sake of thirty-eight pages nobody asked for.
 * Being shown the pages first also answers the question the old flow could not: *what is
 * actually going to be in this file?*
 *
 * THE THUMBNAILS CARRY THE MARKS. They are rendered through the same `drawMarksOnPage` the
 * flattener uses, so a tile is a small picture of the page as it will be exported, not of
 * the bare scan. That is the whole point of choosing: you pick the pages you wrote on, and
 * you can see which those are without leaving the sheet.
 *
 * EVERYTHING STARTS SELECTED. The button used to export the whole document, so the default
 * has to stay the whole document — confirming without touching anything must land where the
 * old one-tap flow landed, or the change would quietly break an existing habit.
 */
export function ExportPagePicker({
  pageCount,
  markedPages,
  renderThumb,
  progress,
  onConfirm,
  onClose,
}: {
  pageCount: number;
  /** 1-based pages that carry at least one mark — badged, and the target of "Marked". */
  markedPages: ReadonlySet<number>;
  /** A page's thumbnail as a data URL, marks already burned in. */
  renderThumb: (n: number) => Promise<string | null>;
  /** Live page count while the export runs, straight from the exporter's own progress. */
  progress: { done: number; total: number } | null;
  /** Run the export for these 1-based pages. Resolves with a status line, throws on failure. */
  onConfirm: (pages: number[]) => Promise<string>;
  onClose: () => void;
}) {
  const [selected, setSelected] = useState<Set<number>>(
    () => new Set(Array.from({ length: pageCount }, (_, i) => i + 1)),
  );
  const [thumbs, setThumbs] = useState<Map<number, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const pages = useMemo(
    () => Array.from({ length: pageCount }, (_, i) => i + 1),
    [pageCount],
  );

  /** Pages already attempted, so a paused sweep resumes instead of starting over. */
  const attempted = useRef<Set<number>>(new Set());

  /**
   * One thumbnail per page, in order, one at a time — the render fn already serialises through
   * the reader's per-page queue, and asking for forty at once would fight the reader for the
   * same pdf.js page objects. Tiles show their page number until their picture lands.
   *
   * IT STANDS DOWN WHILE THE EXPORT RUNS. Both go through pdf.js on the one main thread, and
   * the export is the thing the user is now waiting on; a long document would otherwise spend
   * the wait rasterising thumbnails for pages that were already chosen. Depending on `busy`
   * cancels the sweep on the way in and resumes it — from where it stopped — if the export
   * fails and the picker stays up.
   */
  useEffect(() => {
    if (busy) return;
    let cancelled = false;
    void (async () => {
      for (const n of pages) {
        if (cancelled) return;
        if (attempted.current.has(n)) continue;
        const url = await renderThumb(n);
        // Marked attempted only once the answer is in hand: a page cancelled mid-render has
        // nothing to show, and must be retried by the resume rather than skipped for good.
        if (cancelled) return;
        attempted.current.add(n);
        if (url) setThumbs((prev) => new Map(prev).set(n, url));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageCount, busy]);

  const toggle = (n: number): void => {
    if (busy) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(n)) next.delete(n);
      else next.add(n);
      return next;
    });
  };

  const selectAll = (): void => setSelected(new Set(pages));
  const selectNone = (): void => setSelected(new Set());
  const selectMarked = (): void => setSelected(new Set(markedPages));

  /** The chosen pages, ASCENDING — a picker is a set, and the file reads in page order. */
  const chosen = pages.filter((n) => selected.has(n));

  const confirm = async (): Promise<void> => {
    if (busy || chosen.length === 0) return;
    setError(null);
    setBusy(true);
    try {
      await onConfirm(chosen);
      onClose(); // the file has been handed to the share sheet; the picker's work is done
    } catch (err) {
      // Stay open on failure: the selection took effort to make, and the likeliest next move
      // is to retry it (or narrow it) rather than start again from the menu.
      setError(err instanceof Error ? `Export failed: ${err.message}` : "Export failed");
    } finally {
      setBusy(false);
    }
  };

  const label = busy
    ? progress
      ? `Exporting ${progress.done}/${progress.total}…`
      : "Exporting…"
    : chosen.length === pageCount
      ? `Export all ${pageCount} page${pageCount === 1 ? "" : "s"}`
      : `Export ${chosen.length} page${chosen.length === 1 ? "" : "s"}`;

  return createPortal(
    <div style={sheetStyle}>
      <div style={headerStyle}>
        <button style={ghostBtnStyle} onClick={onClose} disabled={busy} aria-label="Cancel export">
          Cancel
        </button>
        <span style={headerTitleStyle}>Export PDF</span>
        <span style={headerHintStyle}>
          {chosen.length} of {pageCount}
        </span>
      </div>

      <div style={tipRowStyle}>
        <p style={tipStyle}>Tap a page to leave it out.</p>
        <div style={quickRowStyle}>
          <button style={quickBtnStyle} onClick={selectAll} disabled={busy}>
            All
          </button>
          <button style={quickBtnStyle} onClick={selectNone} disabled={busy}>
            None
          </button>
          {markedPages.size > 0 && (
            <button style={quickBtnStyle} onClick={selectMarked} disabled={busy}>
              Marked ({markedPages.size})
            </button>
          )}
        </div>
      </div>

      <div style={gridStyle}>
        {pages.map((n) => {
          const url = thumbs.get(n);
          const isSel = selected.has(n);
          return (
            <button
              key={n}
              type="button"
              aria-pressed={isSel}
              aria-label={`Page ${n}${isSel ? ", included" : ", left out"}`}
              style={tileStyle(isSel)}
              onClick={() => toggle(n)}
            >
              {url ? (
                <img src={url} alt="" style={tileImgStyle} draggable={false} />
              ) : (
                <span style={tilePlaceholderStyle}>p.{n}</span>
              )}
              <span style={tileBadgeStyle}>{n}</span>
              {markedPages.has(n) && (
                <span style={tileMarkedStyle} aria-label="has marks">
                  ✎
                </span>
              )}
              <span style={tileCheckStyle(isSel)}>{isSel ? "✓" : ""}</span>
            </button>
          );
        })}
      </div>

      {error && <p style={errorStyle}>{error}</p>}

      <div style={actionsStyle}>
        <button
          style={primaryBtnStyle}
          disabled={busy || chosen.length === 0}
          onClick={() => void confirm()}
        >
          {chosen.length === 0 ? "Pick at least one page" : label}
        </button>
      </div>
    </div>,
    document.body,
  );
}

// --- styles ------------------------------------------------------------------
// Deliberately the page organizer's sheet, tile and button language: these two modals open
// from adjacent rows of the same menu onto the same gallery of pages, and looking different
// would imply they do different things to the document than they do.

const sheetStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1100,
  background: "#1c1c1e",
  color: "#fff",
  display: "flex",
  flexDirection: "column",
  paddingTop: "env(safe-area-inset-top, 0px)",
  paddingBottom: "env(safe-area-inset-bottom, 0px)",
};

const headerStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: "10px 14px",
  borderBottom: "1px solid rgba(255,255,255,.1)",
};

const headerTitleStyle: CSSProperties = { flex: "1 1 auto", fontWeight: 600, fontSize: 16 };
const headerHintStyle: CSSProperties = { fontSize: 13, color: "rgba(255,255,255,.5)" };

const tipRowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  flexWrap: "wrap",
  padding: "8px 14px 0",
};

const tipStyle: CSSProperties = {
  margin: 0,
  flex: "1 1 auto",
  fontSize: 12,
  color: "rgba(255,255,255,.45)",
};

const quickRowStyle: CSSProperties = { display: "flex", gap: 6 };

const quickBtnStyle: CSSProperties = {
  padding: "5px 10px",
  borderRadius: 999,
  border: "1px solid rgba(255,255,255,.2)",
  background: "transparent",
  color: "#fff",
  fontSize: 12,
  cursor: "pointer",
};

const gridStyle: CSSProperties = {
  flex: "1 1 auto",
  overflowY: "auto",
  WebkitOverflowScrolling: "touch",
  display: "grid",
  gridTemplateColumns: "repeat(auto-fill, minmax(110px, 1fr))",
  gap: 12,
  padding: 14,
  alignContent: "start",
};

const tileStyle = (selected: boolean): CSSProperties => ({
  position: "relative",
  aspectRatio: "3 / 4",
  padding: 0,
  borderRadius: 8,
  overflow: "hidden",
  background: "#fff",
  border: selected ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.18)",
  // A left-out page is dimmed rather than hidden: the gallery must stay a picture of the
  // WHOLE document, or you cannot tell page 7 was skipped from the tiles alone.
  opacity: selected ? 1 : 0.42,
  cursor: "pointer",
  userSelect: "none",
  WebkitUserSelect: "none",
});

const tileImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  pointerEvents: "none",
};

const tilePlaceholderStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  color: "#999",
  fontSize: 13,
};

const tileBadgeStyle: CSSProperties = {
  position: "absolute",
  bottom: 3,
  left: 4,
  minWidth: 18,
  height: 18,
  padding: "0 4px",
  borderRadius: 9,
  background: "rgba(0,0,0,.62)",
  color: "#fff",
  fontSize: 11,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const tileMarkedStyle: CSSProperties = {
  position: "absolute",
  bottom: 3,
  right: 4,
  width: 18,
  height: 18,
  borderRadius: 9,
  background: "rgba(192,32,26,.9)",
  color: "#fff",
  fontSize: 11,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
};

const tileCheckStyle = (selected: boolean): CSSProperties => ({
  position: "absolute",
  top: 3,
  right: 4,
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: selected ? "#4c9aff" : "rgba(0,0,0,.35)",
  border: selected ? "none" : "1px solid rgba(255,255,255,.7)",
  color: "#fff",
  fontSize: 12,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
});

const actionsStyle: CSSProperties = {
  display: "flex",
  gap: 8,
  padding: "10px 14px",
  borderTop: "1px solid rgba(255,255,255,.1)",
};

const primaryBtnStyle: CSSProperties = {
  flex: "1 1 auto",
  padding: "11px 14px",
  borderRadius: 10,
  border: "none",
  background: "#4c9aff",
  color: "#fff",
  fontSize: 15,
  fontWeight: 600,
  cursor: "pointer",
};

const ghostBtnStyle: CSSProperties = {
  padding: "6px 10px",
  borderRadius: 8,
  border: "none",
  background: "transparent",
  color: "#4c9aff",
  fontSize: 15,
  fontWeight: 600,
  cursor: "pointer",
};

const errorStyle: CSSProperties = {
  margin: 0,
  padding: "0 14px 8px",
  fontSize: 13,
  color: "#ff9a94",
  textAlign: "center",
};
