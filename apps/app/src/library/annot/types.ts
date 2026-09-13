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
 * `measure` is OSMD's RUNNING measure counter — one per source-measure, 1-based, unique
 * across the score — which is what `MeasureBox.measure` carries and what every producer and
 * consumer here stores. It is NOT the number engraved above the bar: the two diverge on
 * exactly the editions this app targets (pickup bars, split bars "12a"/"12b", offset
 * critical-edition numbering), and printed numbers repeat, which an anchor key cannot.
 *
 * The engraved number — what a musician reads and what the page-turn editor speaks in — is
 * `MeasureBox.printed` (layout/printedNumber.ts). These marks are a PERSISTED, account-synced
 * document, so matching a mark's `measure` against a page-break number would attach it to the
 * wrong bar on those editions, silently and by a bar or three.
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
 * The stamp palette.
 *
 * Two tiers. The VIOLIN tier (fingerings, positions, bowings, strings) is the instrument-
 * specific vocabulary this app is built around, and stays first because it is what a violinist
 * reaches for most. The GENERAL-MUSIC tier below it — dynamics, articulations, ornaments,
 * expression terms, navigation — is the vocabulary forScore/Newzik carry and that a player
 * marking a real part needs regardless of instrument. It was added on Ken's request because
 * the violin set alone could not mark a phrase's dynamics, a fermata, or a D.S. al Coda.
 *
 * The drawn form of each lives in `exportPdf.STAMP_ART`, its name in
 * `StampPalette.SYMBOL_NAMES`, and its place in the palette in `StampPalette.STAMP_SECTIONS` —
 * all three are `Record<StampSymbol, …>` or exhaustive, so the compiler will not let a new
 * member be added here without being given a glyph, a name and a home.
 */
export type StampSymbol =
  // Left hand: fingerings (0 = open string) and shift positions.
  | "finger0" | "finger1" | "finger2" | "finger3" | "finger4"
  | "pos1" | "pos2" | "pos3" | "pos4" | "pos5" | "pos6" | "pos7"
  // Right hand: bow direction and bow placement.
  | "bowDown" | "bowUp"
  | "bowTip" | "bowFrog" | "bowWhole" | "bowUpper" | "bowLower"
  // String indications.
  | "sulG" | "sulD" | "sulA" | "sulE"
  // Dynamics: levels, then the sudden/accented ones.
  | "dynPPP" | "dynPP" | "dynP" | "dynMP" | "dynMF" | "dynF" | "dynFF" | "dynFFF"
  | "dynFP" | "dynSF" | "dynSFZ" | "dynFZ"
  // Articulation.
  | "artStaccato" | "artStaccatiss" | "artAccent" | "artMarcato" | "artTenuto" | "artFermata"
  // Ornaments.
  | "ornTrill" | "ornMordent" | "ornMordentLow" | "ornTurn"
  // Technique.
  | "techPizz" | "techArco" | "techHarmonic" | "techLHPizz"
  // Expression: tempo, shape, character.
  | "exprRit" | "exprRall" | "exprAccel" | "exprATempo" | "exprRubato"
  | "exprCresc" | "exprDim" | "exprPoco" | "exprMolto"
  | "exprDolce" | "exprEspr" | "exprLegato" | "exprSim" | "exprSempre" | "exprSub"
  // Navigation: repeats, register, pauses.
  | "navSegno" | "navCoda" | "navToCoda" | "navDC" | "navDS" | "navFine"
  | "navOttavaUp" | "navOttavaDown"
  | "navBreath" | "navCaesura" | "navGP";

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
  /**
   * ms since epoch, when this mark was last CHANGED in place — absent on one nobody has
   * edited since it was drawn.
   *
   * Separate from `at` because `at` is DRAW time and paint order is semantic: marks render
   * in document order and tape exists to cover what came before it (see
   * `markMerge.byDrawOrder`), so moving `at` for an edit would lift an edited stroke above
   * the tape laid over it. But an edit still has to be able to WIN a merge — without a
   * stamp of its own, two devices holding the same id at the same `at` fall through to
   * `pickMark`'s arbitrary tie-break and the edit is silently discarded on both. Same split,
   * and the same reason, as `SavedSheet.updatedAt` (library/generatedSheets.ts).
   */
  editedAt?: number;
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
 * fingering — that ink can then be written on top of. Rendered in DOCUMENT (chronological) order
 * like every other mark: laying tape covers whatever was already there, and a pen stroke placed
 * afterwards sits on the tape, not under it. (A tape-below-everything sort was tried and reverted
 * as backwards — it made tape unable to cover the user's own earlier ink, its primary use.)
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
 * A mark that was erased, remembered by id.
 *
 * WHY A DELETE HAS TO LEAVE A TRACE: marks sync across devices by UNION (see
 * `markMerge.ts`) — the union is what lets a device that drew offline keep its work
 * instead of having it overwritten. But union has exactly one failure mode, and it is
 * erase. If the iPad erases a stroke while the phone still holds it, the next merge
 * hands the stroke straight back and the erase silently undoes itself. A tombstone is
 * the record that says "this id is gone on purpose", so the union can tell an erased
 * mark from one it has not seen yet.
 *
 * Pruned after `TOMBSTONE_TTL_MS`, because the alternative is a list that grows forever
 * on a heavily-edited page. The cost of pruning is that a device offline for longer than
 * that can resurrect a mark it never learned was erased — the standard bargain, and 90
 * days is far outside how long a player's second device plausibly stays dark.
 */
export interface Tombstone {
  id: string;
  /** ms since epoch, when the erase happened. */
  at: number;
}

/** Every mark on one piece. `rev` increments on each committed change — the hook a later
 *  sync layer needs, recorded now so it is not retrofitted onto stored documents. */
export interface MarkDoc {
  /** The piece these marks belong to. For imports this is the content hash from
   *  `state/useImports.ts`, which is why a re-import inherits its markings. */
  scoreId: string;
  marks: Mark[];
  rev: number;
  /** Ids erased from this document. Absent on documents written before sync existed, and
   *  on documents nothing has ever been erased from — both mean "no tombstones", so every
   *  reader must treat `undefined` and `[]` identically. */
  deleted?: Tombstone[];
}

export const emptyDoc = (scoreId: string): MarkDoc => ({ scoreId, marks: [], rev: 0 });

/**
 * Default pen colour — the same red as stamps, so a page reads as one hand.
 *
 * Lives here, with the mark model, rather than beside the other sizing constants in
 * `exportPdf.ts`, because the live stage needs it at boot and that module is the PDF
 * flattener: one static edge to it for a colour string put the whole rasterise-and-encode
 * pipeline in the entry chunk of every launch (see `entryGraph.test.ts`). `exportPdf.ts`
 * re-exports it, so every reader keeps importing the palette from one place.
 */
export const PEN_COLOR = "#c0201a";
