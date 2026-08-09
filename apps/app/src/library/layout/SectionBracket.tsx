import type { CSSProperties } from "react";
import type { SectionRect } from "./perPageCursor.ts";

/**
 * The section bracket — the yellow trim handles around the bars a live take will play.
 *
 * WHY IT LOOKS LIKE THIS. Picking a section used to be two numbers in two boxes, then (since the
 * controls moved onto the sheet) two taps on the music with the answer only in words: "Bars 5–8".
 * Ken asked for the thing every iPhone owner already knows — Photos' video trimmer: a yellow frame
 * with a fat handle at each end and thin rails between. So the selection is shown ON the music, in
 * the same shape, and "what will play" stops being something you have to read and hold in your head.
 *
 * ONE FRAME PER SYSTEM LINE. A section is a stretch of TIME, and a stretch of time on a page is not
 * a rectangle — it wraps, like selected text. `sectionRectsForBeats` cuts it into one run per line
 * and flags the true ends; only those get handles, so a section spanning three systems reads as one
 * selection with a single opening and a single closing, not three boxed fragments.
 *
 * HALF A PICK IS ONE HANDLE (`openOnly`). Between the two taps there is a start and no end, and the
 * drawing says exactly that: the opening handle alone, no closing handle and no wash. Filling in the
 * first bar instead read as "this bar is selected" — a finished answer to a question still being
 * asked — which is not what the player just did.
 *
 * IT NEVER TAKES A TAP (`pointerEvents: none`). The bracket is drawn during the very interaction
 * that is asking the player to tap bars, and it sits over the music by construction — catching a
 * pointer here would eat the second tap of a two-tap pick, on the bar the first tap just chose.
 *
 * COORDINATES are the snapshot's page-local pixels plus each page's origin, i.e. the transformed
 * layer's own pixels — so the bracket rides pinch-zoom and page turns with the engraving instead of
 * having to be recomputed against the view (the same deal the flag overlay and the marks layer get).
 */

/** Photos' trim yellow. */
const YELLOW = "#ffd60a";
/** Rail thickness (top and bottom) and handle width, in layer pixels. */
const RAIL = 3;
const HANDLE = 11;
/** Breathing room above and below the bar box, so the rails clear ledger lines and slurs. */
const PAD_Y = 7;
const RADIUS = 9;

export function SectionBracket({
  rects,
  pageOrigins,
  openOnly = false,
}: {
  rects: readonly SectionRect[];
  /** Each page's top-left inside the layer — the snapshot's boxes are page-local without it. */
  pageOrigins: readonly { x: number; y: number }[];
  /**
   * Only the START is chosen so far: drop the opening handle and NOTHING else — no closing handle,
   * no rails, no wash. Half a selection is not a selection, and showing the first bar filled in
   * said the opposite of what was true ("this bar is picked" rather than "the section starts
   * here"). Photos does the same: you set one end, and the other is still open.
   */
  openOnly?: boolean;
}) {
  if (rects.length === 0) return null;
  if (openOnly) {
    // The first rect in reading order holds the chosen bar; the handle stands at its left edge.
    const r = rects[0];
    const o = pageOrigins[r.page] ?? { x: 0, y: 0 };
    return (
      <div aria-hidden style={groupStyle}>
        <Handle
          x={o.x + r.x}
          top={o.y + r.y - PAD_Y}
          height={r.height + PAD_Y * 2}
          side="open"
        />
      </div>
    );
  }
  return (
    <>
      {rects.map((r, i) => {
        const o = pageOrigins[r.page] ?? { x: 0, y: 0 };
        const left = o.x + r.x;
        const top = o.y + r.y - PAD_Y;
        const height = r.height + PAD_Y * 2;
        return (
          <div key={`${r.page}:${r.y}:${i}`} aria-hidden style={groupStyle}>
            {/* The fill + rails. Square on any edge where the selection CONTINUES onto another
                line, so two runs of one section read as one continuous thing. */}
            <div
              style={{
                ...frameStyle,
                left,
                top,
                width: r.width,
                height,
                borderTopLeftRadius: r.opensSection ? RADIUS : 0,
                borderBottomLeftRadius: r.opensSection ? RADIUS : 0,
                borderTopRightRadius: r.closesSection ? RADIUS : 0,
                borderBottomRightRadius: r.closesSection ? RADIUS : 0,
              }}
            />
            {r.opensSection && <Handle x={left} top={top} height={height} side="open" />}
            {r.closesSection && (
              <Handle x={left + r.width} top={top} height={height} side="close" />
            )}
          </div>
        );
      })}
    </>
  );
}

/** One end of the bracket: a fat rounded bar centred on the edge, with Photos' little grip. */
function Handle({
  x,
  top,
  height,
  side,
}: {
  x: number;
  top: number;
  height: number;
  side: "open" | "close";
}) {
  return (
    <div
      style={{
        ...handleStyle,
        left: x - HANDLE / 2,
        top,
        height,
        borderTopLeftRadius: side === "open" ? RADIUS : 2,
        borderBottomLeftRadius: side === "open" ? RADIUS : 2,
        borderTopRightRadius: side === "close" ? RADIUS : 2,
        borderBottomRightRadius: side === "close" ? RADIUS : 2,
      }}
    >
      <span style={gripStyle} />
    </div>
  );
}

const groupStyle: CSSProperties = { pointerEvents: "none" };

const frameStyle: CSSProperties = {
  position: "absolute",
  boxSizing: "border-box",
  borderTop: `${RAIL}px solid ${YELLOW}`,
  borderBottom: `${RAIL}px solid ${YELLOW}`,
  // A wash, not a highlighter: the notes underneath are what is being read.
  background: "rgba(255, 214, 10, 0.13)",
  pointerEvents: "none",
  zIndex: 2,
};

const handleStyle: CSSProperties = {
  position: "absolute",
  width: HANDLE,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  background: YELLOW,
  pointerEvents: "none",
  zIndex: 3,
};

/** The pale notch down the middle of a handle — what makes it read as a grip you could drag. */
const gripStyle: CSSProperties = {
  width: 2,
  height: "34%",
  maxHeight: 22,
  borderRadius: 2,
  background: "rgba(0, 0, 0, 0.32)",
};
