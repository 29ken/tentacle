/**
 * The per-page reader's playback cursor, as pure geometry.
 *
 * WHY THIS EXISTS. The immersive reader's cursor is OSMD's own — a live engraving places a vertical
 * line at a beat for free (`osmdView.placeCursorAtBeat`). The per-page reader has no such engraving:
 * each page is a separate slice-render captured to a static SVG, and its live OSMD holds only the
 * last slice. So the cursor must be a COMPUTED overlay, positioned from the merged snapshot
 * (`perPageSnapshot`) whose note boxes now carry a written `beat` (`snapshot.buildSnapshot`'s
 * `captureBeats`). This module is the beat↔box geometry, kept pure so vitest can pin it (no jsdom /
 * no OSMD in node). The renderer only adds each page's on-screen origin.
 *
 * BEAT BASIS. `beat` is quarter notes from the top of the WRITTEN score (OSMD
 * `getAbsoluteTimestamp().RealValue × 4`) — the exact quantity the transport's `onBeat` reports and
 * `osmdGeom.beatAtPoint` returns, so the per-page cursor lands on the same beats as the immersive
 * one and a drag-seek round-trips through the same transport.
 *
 * COORDINATES are the merged snapshot's: page-LOCAL within the uniform page box, tagged by `page`.
 * The overlay offsets by that page's on-screen origin (single column vs 2-up spread) itself.
 */
import type { MeasureBox, NoteBox } from "../annot/anchors.ts";

/** Where to draw the cursor line: on `page`, at page-local `x`, spanning `yTop`→`yBottom`. */
export interface CursorRect {
  page: number;
  x: number;
  yTop: number;
  yBottom: number;
}

/** The whole bar the cursor stands in, on `page`, in the same page-local coordinates. */
export interface MeasureRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

const EPS = 1e-6;

/** All measure boxes sharing a measure number span every staff of that system — the cursor line's
 *  vertical extent (a grand staff gets a full-height line, a single staff its one box), and the
 *  bar wash's whole rectangle. */
function measureSpan(measures: readonly MeasureBox[], measure: number): MeasureRect | null {
  let page: number | null = null;
  let xLeft = Infinity;
  let xRight = -Infinity;
  let yTop = Infinity;
  let yBottom = -Infinity;
  for (const m of measures) {
    if (m.measure !== measure) continue;
    // A measure sits on ONE page; if a stray duplicate disagrees, the first page seen wins so the
    // line never straddles two pages.
    if (page === null) page = m.page;
    if (m.page !== page) continue;
    xLeft = Math.min(xLeft, m.x);
    xRight = Math.max(xRight, m.x + m.width);
    yTop = Math.min(yTop, m.y);
    yBottom = Math.max(yBottom, m.y + m.height);
  }
  return page === null ? null : { page, x: xLeft, y: yTop, width: xRight - xLeft, height: yBottom - yTop };
}

/**
 * The note the cursor stands on for a written `beat`, or null when nothing can carry it.
 *
 * Mirrors OSMD's iterator: the first note whose beat is at/after the cursor (the note that is
 * sounding-or-next), falling back to the last note when the beat is past the end. `onBeat` reports
 * exact note beats, so in playback this is an exact hit; the `>=` only decides the in-between case
 * a drag preview can ask for.
 */
function noteAtBeat(notes: readonly NoteBox[], beat: number): NoteBox | null {
  if (!Number.isFinite(beat)) return null;
  let target: NoteBox | null = null;
  let last: NoteBox | null = null;
  for (const n of notes) {
    if (typeof n.beat !== "number" || !Number.isFinite(n.beat)) continue;
    if (last === null || n.beat > last.beat!) last = n;
    if (n.beat >= beat - EPS) {
      // First note at/after the beat (the smallest such beat) — the one OSMD would show.
      if (target === null || n.beat < target.beat!) target = n;
    }
  }
  return target ?? last;
}

/**
 * The cursor rectangle for a written `beat`, or null if nothing can be placed (no beat-carrying
 * notes, or the note's measure box is missing).
 */
export function cursorRectForBeat(
  notes: readonly NoteBox[],
  measures: readonly MeasureBox[],
  beat: number,
): CursorRect | null {
  const note = noteAtBeat(notes, beat);
  if (!note) return null;
  const span = measureSpan(measures, note.measure);
  // No measure box for the note's measure — cannot know its page, so place nothing rather than guess
  // a page-0 line. Unreachable via `mergePerPageSnapshot` (it drops notes whose measure box is gone),
  // but honest: the contract is null when the note can't be located.
  if (!span) return null;
  return { page: span.page, x: note.x, yTop: span.y, yBottom: span.y + span.height };
}

/**
 * The BAR the cursor is in, for the light-blue wash the immersive reader gets from OSMD's second
 * cursor (`osmdView.CURSOR_OPTIONS`, type CurrentArea). Same note→measure resolution as the line,
 * so the two can never disagree about which bar is sounding; null under exactly the same
 * conditions. Widened to every staff of the bar, so a grand staff is washed whole.
 */
export function measureRectForBeat(
  notes: readonly NoteBox[],
  measures: readonly MeasureBox[],
  beat: number,
): MeasureRect | null {
  const note = noteAtBeat(notes, beat);
  return note ? measureSpan(measures, note.measure) : null;
}

/**
 * One row of the section bracket — a run of selected bars that share a system line, in the same
 * page-local coordinates as everything else here.
 */
export interface SectionRect extends MeasureRect {
  /** This run holds the section's FIRST bar — the opening handle is drawn on its left edge. */
  opensSection: boolean;
  /** …its LAST bar — the closing handle is drawn on its right edge. */
  closesSection: boolean;
}

/**
 * The bars a written beat RANGE covers, as one rectangle per system line — the geometry behind the
 * section bracket (the yellow trim handles, after Photos' video trimmer).
 *
 * WHY BEATS AND NOT BAR NUMBERS. The section a player picks is played as a beat WINDOW
 * (`sliceTimeline` keeps the notes whose beat is in `[from, to)`), and the same window is used
 * here — so the bracket cannot drift from what will actually sound. Going through bar NUMBERS
 * instead would have meant reconciling two numberings that disagree exactly where it matters: an
 * anacrusis is its own printed bar 0/1 depending on the edition, while the transport folds it into
 * bar 1. Whatever the numbering, the notes inside the window are the notes that play.
 *
 * ONE RECT PER LINE, not per bar: a selection reads as a selection — like text selected across
 * several lines — rather than as a row of little boxes. Bars are grouped by page and by vertical
 * overlap (bars on one system line share a band), and each group is unioned. The first and last
 * groups in reading order carry the handles; the rest are open-ended, so a section running over
 * three systems shows "(" on the first and ")" on the last and plain rails between.
 *
 * Empty when nothing is selected, when the snapshot carries no beats (`captureBeats` off), or when
 * the window catches no note — all of which mean "draw nothing", never "draw something wrong".
 */
export function sectionRectsForBeats(
  notes: readonly NoteBox[],
  measures: readonly MeasureBox[],
  from: number,
  to: number,
): SectionRect[] {
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) return [];
  // The bars the played window touches — exactly `sliceTimeline`'s test, note for note.
  const wanted = new Set<number>();
  for (const n of notes) {
    if (typeof n.beat !== "number" || !Number.isFinite(n.beat)) continue;
    if (n.beat >= from - EPS && n.beat < to - EPS) wanted.add(n.measure);
  }
  if (wanted.size === 0) return [];

  const spans: MeasureRect[] = [];
  for (const measure of [...wanted].sort((a, b) => a - b)) {
    const span = measureSpan(measures, measure);
    if (span) spans.push(span);
  }
  if (spans.length === 0) return [];

  // Group by system line: same page, and vertical bands that overlap. Bars on one line share a
  // band exactly; a grand staff's two boxes have already been unioned by `measureSpan`.
  const rows: MeasureRect[] = [];
  for (const s of spans) {
    const row = rows.find(
      (r) => r.page === s.page && s.y < r.y + r.height - EPS && r.y < s.y + s.height - EPS,
    );
    if (!row) {
      rows.push({ ...s });
      continue;
    }
    const right = Math.max(row.x + row.width, s.x + s.width);
    const bottom = Math.max(row.y + row.height, s.y + s.height);
    row.x = Math.min(row.x, s.x);
    row.y = Math.min(row.y, s.y);
    row.width = right - row.x;
    row.height = bottom - row.y;
  }

  // Reading order — down the page, then across pages — so the handles land on the true ends.
  rows.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
  return rows.map((r, i) => ({
    ...r,
    opensSection: i === 0,
    closesSection: i === rows.length - 1,
  }));
}

/**
 * The written beat of the note nearest a page-LOCAL point on `page`, or null if that page carries no
 * beat-bearing note. The inverse of `cursorRectForBeat` for drag-to-seek: the overlay converts a
 * screen point to page-local coordinates and the correct `page`, this returns the beat to seek to.
 *
 * A note's page is its measure's page (`NoteBox` carries none), so the search is restricted to notes
 * whose measure sits on `page` — the same per-page correctness `osmdGeom` needs to avoid matching a
 * note at the same spot on a different page.
 */
export function beatAtPagePoint(
  notes: readonly NoteBox[],
  measures: readonly MeasureBox[],
  page: number,
  x: number,
  y: number,
): number | null {
  const onPage = new Set<number>();
  for (const m of measures) if (m.page === page) onPage.add(m.measure);
  let best: number | null = null;
  let bestD = Infinity;
  for (const n of notes) {
    if (typeof n.beat !== "number" || !Number.isFinite(n.beat)) continue;
    if (!onPage.has(n.measure)) continue;
    const cx = n.x + n.width / 2;
    const cy = n.y + n.height / 2;
    const d = Math.hypot(cx - x, cy - y);
    if (d < bestD) {
      bestD = d;
      best = n.beat;
    }
  }
  return best;
}
