/**
 * The shared vocabulary for user marks — bowings, fingerings, ink, text.
 *
 * WHY THE ANCHOR IS THE WHOLE DESIGN: notation re-lays-out. `ScoreView` computes
 * `page-units = containerPx / zoom / 10`, so a pixel-anchored mark drifts on every zoom,
 * rotate and resize. The fix is not to pin marks to pixels at all where we can avoid it —
 * a down-bow belongs TO A NOTE, not to a coordinate. The playback cursor already maps
 * musical position → screen position, so anything the cursor can point at, a mark can
 * attach to, and it stays correct at any scale by construction.
 *
 * That also makes marks MACHINE-READABLE, which is the part no competitor can copy: a
 * down-bow anchored to a note is data the bowing analysis in the deep report can read.
 * A stroke of ink at (412, 88) is not.
 *
 * Three anchor kinds, matching the three surfaces, in descending order of robustness —
 * always prefer the strongest one a mark can use:
 *   note   — engraved notation, mark belongs to a specific note. Survives everything.
 *   region — engraved notation, freehand ink that spans notes. Survives re-layout
 *            approximately, because it is stored relative to a measure rather than a page.
 *   pixel  — scans and PDFs, which never reflow, so pixels are genuinely safe there.
 */

/** A point in the coordinate space named by its context. Ink strokes carry many. */
export interface MarkPt {
  x: number;
  y: number;
}

/**
 * Where a mark lives.
 *
 * `measure` is the MusicXML measure NUMBER (what the score prints and what the user types
 * into the page-break editor), not a zero-based index — the two diverge on pickup bars and
 * repeats, and using the printed number keeps every user-facing surface consistent.
 */
export type Anchor =
  /** Attached to one engraved note. The strongest anchor; use wherever possible. */
  | {
      kind: "note";
      measure: number;
      staff: number;
      /** Index of the note WITHIN that measure+staff, in score order (chords count once). */
      noteIndex: number;
      /** Where the mark sits relative to the notehead, in staff-space units (1 = one
       *  staff line gap), so it scales with the engraving rather than with pixels. */
      dx: number;
      dy: number;
    }
  /** Attached to a measure, offset in staff-space units. For ink and free text. */
  | {
      kind: "region";
      measure: number;
      staff: number;
      dx: number;
      dy: number;
    }
  /** Attached to a fixed raster page. Only for surfaces that never reflow. */
  | {
      kind: "pixel";
      /** 0-based page of the PDF/scan. */
      page: number;
      /** NORMALISED 0..1 of the page box, so it survives zoom and device pixel ratio. */
      x: number;
      y: number;
    };

/**
 * The violin palette.
 *
 * Deliberately small and instrument-specific. forScore ships 80 general stamps and sells
 * ~400 more, and third parties sell per-idiom packs — evidence that a general set fits no
 * idiom well. For this audience a tight, correct violin vocabulary beats thousands of
 * generic symbols. Add to this list only when a real player asks for the symbol.
 */
export type StampSymbol =
  // Left hand: fingerings (0 = open string) and shift positions.
  | "finger0" | "finger1" | "finger2" | "finger3" | "finger4"
  | "pos1" | "pos2" | "pos3" | "pos4" | "pos5" | "pos6" | "pos7"
  // Right hand: bow direction and bow placement.
  | "bowDown" | "bowUp"
  | "bowTip" | "bowFrog" | "bowWhole" | "bowUpper" | "bowLower"
  // String indications.
  | "sulG" | "sulD" | "sulA" | "sulE";

/**
 * The freehand tools that lay down a stroke.
 *
 *   pen         — a ballpoint: one constant width, the working default.
 *   fountain    — a nib: width follows Pencil PRESSURE, so it swells and tapers. Carries a
 *                 `pressures` channel alongside its points; renders as a FILLED outline rather
 *                 than a stroked centreline (SVG cannot vary a stroke's width along its length).
 *   highlighter — a translucent band, one fixed colour.
 */
export type InkTool = "pen" | "fountain" | "highlighter";

interface MarkBase {
  /** Stable id — also the unit of ERASE. Object-level erase (remove the whole mark under
   *  the finger) is the behaviour users specifically complain is missing elsewhere for
   *  exactly the small fingering/bowing edits this audience makes. */
  id: string;
  anchor: Anchor;
  /** Author layer. `student` and `teacher` marks coexist so a teacher's bowing can be
   *  shown, hidden, or accepted separately later — the only reason this audience needs
   *  layers at all. Nothing renders differently on this field yet. */
  layer: "student" | "teacher";
  /** ms since epoch, for ordering and for "what changed since the lesson". */
  at: number;
}

export interface StampMark extends MarkBase {
  kind: "stamp";
  symbol: StampSymbol;
}

export interface InkMark extends MarkBase {
  kind: "ink";
  tool: InkTool;
  /** Stroke points in the anchor's own units (staff-space for note/region, normalised
   *  0..1 for pixel), RELATIVE to the anchor origin. */
  points: MarkPt[];
  /** CSS colour. */
  color: string;
  /** Stroke width in the anchor's units. For a fountain stroke this is the BASE width that
   *  pressure scales up and down; for pen/highlighter it is the whole width. */
  width: number;
  /** Per-point pressure 0..1, aligned with `points`. Present only for `tool: "fountain"`;
   *  its presence is what makes a stroke render as a variable-width filled outline. Optional so
   *  every ink mark written before the fountain pen existed still parses. */
  pressures?: number[];
}

/**
 * A strip of opaque "tape" laid over the page to cover something up — a wrong bowing, an editor's
 * fingering — that ink can then be written on top of. Rendered BELOW every ink/stamp/text mark
 * (see the render-order sort) so a pen stroke placed afterwards sits on the tape, not under it.
 */
export interface TapeMark extends MarkBase {
  kind: "tape";
  /** The tape's centre-line. Two points for a STRAIGHT piece, many for a freehand one. */
  points: MarkPt[];
  /** Opaque fill colour. */
  color: string;
  /** Width of the strip in the anchor's units. */
  width: number;
  /** Laid as a straight line from press to release, rather than following the drag. */
  straight: boolean;
}

export interface TextMark extends MarkBase {
  kind: "text";
  text: string;
  /** Font size in the anchor's units. */
  size: number;
}

export type Mark = StampMark | InkMark | TextMark | TapeMark;

/**
 * Painting order: tape first, then everything else, each group kept in its original (chronological)
 * order. This is the ONLY place marks are re-ordered for rendering; every surface and the export
 * run their draw loop over this so a pen stroke always sits ON TOP of a tape strip, whichever was
 * drawn first. Stable within each group, so among non-tape marks "later paints over earlier" still
 * holds.
 */
export const inRenderOrder = <T extends { kind: Mark["kind"] }>(marks: readonly T[]): T[] => [
  ...marks.filter((m) => m.kind === "tape"),
  ...marks.filter((m) => m.kind !== "tape"),
];

/** Every mark on one piece. `rev` increments on each committed change — the hook a later
 *  sync layer needs, recorded now so it is not retrofitted onto stored documents. */
export interface MarkDoc {
  /** The piece these marks belong to. For imports this is the content hash from
   *  `state/useImports.ts`, which is why a re-import inherits its markings. */
  scoreId: string;
  marks: Mark[];
  rev: number;
}

export const emptyDoc = (scoreId: string): MarkDoc => ({ scoreId, marks: [], rev: 0 });
