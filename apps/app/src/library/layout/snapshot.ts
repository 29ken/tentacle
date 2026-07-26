/**
 * Read the engraved geometry out of OSMD's graphic model and hand it to `annot/anchors.ts`
 * as a plain `LayoutSnapshot`.
 *
 * WHY IT WALKS AN `unknown` INSTEAD OF AN OSMD TYPE: OSMD's graphic model is public in
 * practice but not in contract — `GraphicSheet`, `MusicPages`, `StaffLines`, `staffEntries`
 * and `graphicalVoiceEntries` are a mix of PascalCase getters and camelCase fields whose
 * shapes have moved between minor versions, and `ui/osmdGeom.ts` already reaches into them
 * through `any` for the same reason. Typing this against the library would either be a lie
 * that compiles or a wall of casts. Traversing defensively instead buys two things that
 * matter more than nominal types: a version bump degrades to a smaller snapshot (marks whose
 * notes are missing get SKIPPED and counted by `placeAnchored`, which is a visible, honest
 * failure) rather than a crash mid-render; and the traversal becomes a pure function over
 * plain objects, so a test can fabricate a two-page score in twenty lines and assert the
 * exact boxes — which is the only way any of this arithmetic gets checked at all, given
 * there is no jsdom in this project and OSMD cannot run in node.
 *
 * WHY IT IS REBUILT PER RENDER AND NOT PER ZOOM: that is the entire point of the frozen
 * layout (see `frozenLayout.ts`). Zoom is now a CSS transform, so the engraved geometry is
 * unchanged by it and this walk — which is O(notes) — happens once per real layout (load,
 * a page-break reflow) instead of once per pinch frame.
 *
 * COORDINATES: OSMD positions everything in engraving units, and each page's coordinates
 * restart at that page's own origin (the wrong-page bug `osmdGeom.nearestNoteOnPage`
 * documents). `LayoutSnapshot` wants PAGE-LOCAL pixels, which is the same convention, so the
 * only conversion here is units -> pixels. Turning a page-local pixel into a host pixel is
 * the renderer's job and needs `pageOrigins`, which come from the DOM and are therefore
 * passed in rather than discovered here.
 */
import type { LayoutSnapshot, MeasureBox, NoteBox } from "../annot/anchors.ts";
import type { Box } from "./frozenLayout.ts";
import { STAFF_SPACES_PER_OSMD_UNIT } from "./frozenLayout.ts";
import { printedMeasureNumber } from "./printedNumber.ts";

/* ───────────────────────────── defensive accessors ───────────────────────────── */

type Dict = Record<string, unknown>;

const dict = (v: unknown): Dict | null =>
  typeof v === "object" && v !== null ? (v as Dict) : null;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;

/** First present key, in order. OSMD renamed several of these between versions. */
function pick(o: Dict | null, ...keys: string[]): unknown {
  if (!o) return undefined;
  for (const k of keys) {
    const v = o[k];
    if (v !== undefined && v !== null) return v;
  }
  return undefined;
}

/**
 * A graphical object's box, in engraving units, in its page's coordinate space.
 *
 * `Size` and `BoundingRectangle` are both seen in the wild (the flag-overlay code in
 * `ScoreView` already tries both), and width/height appear in either case. A box missing a
 * position is unusable — returning null lets the caller skip that one object rather than
 * emitting a box at the page origin, which is the "pile of fingerings in the top-left corner"
 * failure `anchors.ts` refuses to produce.
 */
function boxOf(node: unknown): Box | null {
  const shape = dict(pick(dict(node), "PositionAndShape", "positionAndShape"));
  if (!shape) return null;
  const pos = dict(pick(shape, "AbsolutePosition", "absolutePosition"));
  const size = dict(pick(shape, "Size", "size", "BoundingRectangle", "boundingRectangle"));
  const x = num(pick(pos, "x", "X"));
  const y = num(pick(pos, "y", "Y"));
  if (x === null || y === null) return null;
  const width = num(pick(size, "width", "Width")) ?? 0;
  const height = num(pick(size, "height", "Height")) ?? 0;
  return { x, y, width, height };
}

const scaleBox = (b: Box, k: number): Box => ({
  x: b.x * k,
  y: b.y * k,
  width: b.width * k,
  height: b.height * k,
});

/* ───────────────────────────── the walk ───────────────────────────── */

export interface SnapshotInput {
  /** `osmd.GraphicSheet` (or `osmd.graphic`). */
  graphic: unknown;
  /** Pixels per engraving unit in the frozen rendering. */
  pxPerUnit: number;
  /** Each page's top-left within the host element, in the same pixels. */
  pageOrigins: readonly { x: number; y: number }[];
  /** The frozen page box in pixels — what `pixel` anchors normalise against. */
  pageSizePx: { width: number; height: number };
  /**
   * Capture each note's WRITTEN beat onto `NoteBox.beat` (from `sourceNote.getAbsoluteTimestamp`).
   * OFF by default: the immersive reader's cursor rides OSMD's own cursor and never needs it, so its
   * snapshot pays nothing. The per-page reader (which has no live engraving to place a cursor on)
   * turns it on to drive a computed cursor overlay from the merged snapshot.
   */
  captureBeats?: boolean;
}

export interface FrozenSnapshot {
  snapshot: LayoutSnapshot;
  /** Echo of the input: each page's top-left inside the host, in host pixels. Carried on the
   *  result so a renderer holds ONE object describing the layout — the snapshot's boxes are
   *  page-local and are meaningless without these, and letting the two be stored separately is
   *  how they end up out of step after a re-render. */
  pageOrigins: readonly { x: number; y: number }[];
  /** Union of everything drawn on page 0, in HOST pixels. Drives the live-stage fit. */
  firstPageContent: Box | null;
  /** How many measures OSMD fitted on page 0 — the capacity the break heuristic prices in. */
  measuresOnFirstPage: number;
  /** Printed measure number of the first measure, for `resolveBreaks({ firstMeasure })`. */
  firstMeasureNumber: number | null;
  /**
   * The vertical band of page 0 holding the FIRST SYSTEM — one line of music — in HOST pixels.
   * What an inline PREVIEW clips to: a taste of the piece at a readable size, rather than a
   * whole A4 page shrunk into a 42vh box, which is legible to nobody. See `bandOfFirstSystem`
   * for where the cut falls. null when nothing was drawn.
   */
  firstSystemBand: { top: number; bottom: number } | null;
}

/**
 * The staff a graphical measure belongs to.
 *
 * Any stable per-staff integer would do — `pointToAnchor` writes this field from the same
 * snapshot that `anchorToPoint` later reads it from, so only INTERNAL consistency matters,
 * not agreement with MusicXML's staff numbering. `idInMusicSheet` is preferred because it is
 * stable across re-layouts and across pages; the staff-line index within the system is the
 * fallback, and it is stable too for the single-staff parts this app renders. Mixing the two
 * within one snapshot cannot happen: the choice is made per measure from whatever that
 * measure exposes, and a part either has the id everywhere or nowhere.
 */
function staffOf(measure: Dict | null, fallbackIndex: number): number {
  const parent = dict(pick(measure, "ParentStaff", "parentStaff"));
  const id = num(pick(parent, "idInMusicSheet", "IdInMusicSheet"));
  return id ?? fallbackIndex;
}

/**
 * OSMD's RUNNING measure number — the unique per-source-measure counter every `Anchor` is
 * expressed in (NOT the printed number OSMD engraves; see `printedNumberOf` / `printedNumber.ts`).
 */
function measureNumberOf(measure: Dict | null): number | null {
  const direct = num(pick(measure, "MeasureNumber", "measureNumber"));
  if (direct !== null) return direct;
  const source = dict(pick(measure, "parentSourceMeasure", "ParentSourceMeasure"));
  return num(pick(source, "MeasureNumber", "measureNumber"));
}

/**
 * The number ENGRAVED above this bar — `MeasureNumberXML` when the file names it, else the running
 * number, matching OSMD's `getPrintedMeasureNumber()`. This is what the page-turn editor shows; the
 * page break set (`naturalPageBreaks`) is read in this basis while anchors keep `measureNumberOf`.
 */
function printedNumberOf(measure: Dict | null, running: number): number {
  const src = dict(pick(measure, "parentSourceMeasure", "ParentSourceMeasure")) ?? measure;
  const xml = num(pick(src, "MeasureNumberXML", "measureNumberXML"));
  return printedMeasureNumber(running, xml);
}

/**
 * A voice entry's WRITTEN beat — quarter notes from the top — read off any of its graphical notes'
 * `sourceNote.getAbsoluteTimestamp()` (a Fraction; `RealValue` is whole notes, ×4 → quarters). This
 * is the exact quantity `osmdGeom.beatAtPoint` returns and the immersive cursor rides, so a per-page
 * cursor placed by it lands on the same beats. A chord shares one timestamp, so the first note that
 * yields a finite value wins. `getAbsoluteTimestamp` is a METHOD on the live OSMD object, reached
 * directly (not via the plain-dict `pick`); `undefined` when the shape isn't what we expect.
 */
function beatOfVoiceEntry(notes: readonly unknown[]): number | undefined {
  for (const n of notes) {
    const ts = (
      n as { sourceNote?: { getAbsoluteTimestamp?: () => { RealValue?: number } | undefined } }
    )?.sourceNote?.getAbsoluteTimestamp?.();
    const rv = ts?.RealValue;
    if (typeof rv === "number" && Number.isFinite(rv)) return rv * 4;
  }
  return undefined;
}

/**
 * Build the snapshot.
 *
 * Note ordering is the contract `Anchor.noteIndex` depends on: staff entries come out of OSMD
 * in timestamp order, and one VOICE ENTRY yields one box — which is how "chords count once"
 * in `types.ts` is honoured, since a chord is a single voice entry holding several noteheads.
 * The box is the union of those noteheads, so a fingering anchored to a chord sits against the
 * whole chord rather than against whichever notehead happened to be first in the array.
 */
export function buildSnapshot(input: SnapshotInput): FrozenSnapshot {
  const { graphic, pxPerUnit, pageOrigins, pageSizePx, captureBeats } = input;
  const k = pxPerUnit;

  const notes: NoteBox[] = [];
  const measures: MeasureBox[] = [];
  const firstPageBoxes: Box[] = [];
  /** One union box per system on page 0, in layout order — the preview band's raw material. */
  const firstPageSystems: Box[] = [];
  let measuresOnFirstPage = 0;
  let firstMeasureNumber: number | null = null;

  const pages = list(pick(dict(graphic), "MusicPages", "musicPages"));

  pages.forEach((page, pageIdx) => {
    const origin = pageOrigins[pageIdx] ?? { x: 0, y: 0 };
    const seenOnPage = new Set<number>();

    for (const system of list(pick(dict(page), "MusicSystems", "musicSystems"))) {
      // Everything this system draws on page 0, in host pixels — unioned once the system ends.
      const systemBoxes: Box[] = [];
      const staffLines = list(pick(dict(system), "StaffLines", "staffLines"));
      staffLines.forEach((staffLine, staffLineIdx) => {
        for (const gm of list(pick(dict(staffLine), "Measures", "measures"))) {
          const m = dict(gm);
          const number = measureNumberOf(m);
          const mBox = boxOf(gm);
          if (number === null || !mBox) continue;
          const printed = printedNumberOf(m, number);
          const staff = staffOf(m, staffLineIdx);
          const px = scaleBox(mBox, k);
          measures.push({ measure: number, printed, staff, page: pageIdx, ...px });

          // `firstMeasureNumber` stays the RUNNING minimum: it feeds the inline reader's break
          // pipeline, whose basis this change deliberately leaves untouched. The immersive/per-page
          // readers derive their printed `first` from the source facts instead.
          if (firstMeasureNumber === null || number < firstMeasureNumber) {
            firstMeasureNumber = number;
          }
          if (pageIdx === 0) {
            const hostBox = { x: px.x + origin.x, y: px.y + origin.y, width: px.width, height: px.height };
            firstPageBoxes.push(hostBox);
            systemBoxes.push(hostBox);
            if (!seenOnPage.has(number)) {
              seenOnPage.add(number);
              measuresOnFirstPage++;
            }
          }

          let noteIndex = 0;
          for (const entry of list(pick(m, "staffEntries", "StaffEntries"))) {
            for (const gve of list(pick(dict(entry), "graphicalVoiceEntries", "GraphicalVoiceEntries"))) {
              const gveNotes = list(pick(dict(gve), "notes", "Notes"));
              const heads: Box[] = [];
              for (const note of gveNotes) {
                const nb = boxOf(note);
                if (nb) heads.push(nb);
              }
              if (heads.length === 0) continue;
              const merged = mergeBoxes(heads);
              const npx = scaleBox(merged, k);
              const beat = captureBeats ? beatOfVoiceEntry(gveNotes) : undefined;
              notes.push({ measure: number, staff, noteIndex, beat, ...npx });
              noteIndex++;
              if (pageIdx === 0) {
                const hostBox = { x: npx.x + origin.x, y: npx.y + origin.y, width: npx.width, height: npx.height };
                firstPageBoxes.push(hostBox);
                systemBoxes.push(hostBox);
              }
            }
          }
        }
      });
      if (pageIdx === 0) {
        const box = mergeBoxesOrNull(systemBoxes);
        if (box) firstPageSystems.push(box);
      }
    }
  });

  const snapshot: LayoutSnapshot = {
    // 1 OSMD unit = 1 staff space, so the pixels-per-unit scale IS the pixels-per-staff-space
    // scale that every anchor offset multiplies by. Named via the constant so the identity is
    // visible rather than looking like a coincidence.
    staffSpacePx: pxPerUnit * STAFF_SPACES_PER_OSMD_UNIT,
    notes,
    measures,
    // Report at least one page whenever anything was drawn: `anchorToPoint` rejects any anchor
    // whose page is >= `pages`, so a zero here would silently unplace every mark on a score
    // whose page array we failed to read while its measures came through fine.
    pages: Math.max(pages.length, measures.length > 0 ? 1 : 0),
    pageSize: pageSizePx,
  };

  return {
    snapshot,
    pageOrigins,
    firstPageContent: mergeBoxesOrNull(firstPageBoxes),
    measuresOnFirstPage,
    firstMeasureNumber,
    firstSystemBand: bandOfFirstSystem(firstPageSystems, pxPerUnit * BAND_PAD_SPACES),
  };
}

/** Air left above and below a one-line preview, in staff spaces. */
const BAND_PAD_SPACES = 2;

/**
 * The band a one-line preview clips to: the first system, plus a little air.
 *
 * The cut falls at the MIDPOINT of the gap to the second system, not at either edge of it.
 * Clipping at the first system's own bottom shaves whatever hangs below the staff — a low
 * ledger note, a dynamic, the tail of a slur — and clipping at the second system's top leaves
 * a sliver of the next line's ink showing, which is exactly the "it's not one line" look this
 * is here to avoid. With no second system (a very short piece, or a preview that only drew one
 * line) there is no gap to halve, so pad instead.
 *
 * "First" is the TOP-MOST system by measured y, not `MusicSystems[0]` — the same refusal to
 * trust OSMD's model shape that the rest of this file is built on, for one sort of two or
 * three items.
 */
function bandOfFirstSystem(
  unordered: readonly Box[],
  padPx: number,
): { top: number; bottom: number } | null {
  const systems = [...unordered].sort((a, b) => a.y - b.y);
  const first = systems[0];
  if (!first) return null;
  const firstBottom = first.y + first.height;
  const second = systems[1];
  // max(): a degenerate layout whose second system overlaps the first must never produce a
  // band that ends above where the first line does.
  const bottom = second
    ? Math.max(firstBottom + padPx / 2, (firstBottom + second.y) / 2)
    : firstBottom + padPx;
  return { top: Math.max(0, first.y - padPx), bottom };
}

function mergeBoxes(boxes: readonly Box[]): Box {
  return mergeBoxesOrNull(boxes) ?? { x: 0, y: 0, width: 0, height: 0 };
}

function mergeBoxesOrNull(boxes: readonly Box[]): Box | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let seen = false;
  for (const b of boxes) {
    seen = true;
    if (b.x < minX) minX = b.x;
    if (b.y < minY) minY = b.y;
    if (b.x + b.width > maxX) maxX = b.x + b.width;
    if (b.y + b.height > maxY) maxY = b.y + b.height;
  }
  return seen ? { x: minX, y: minY, width: maxX - minX, height: maxY - minY } : null;
}
