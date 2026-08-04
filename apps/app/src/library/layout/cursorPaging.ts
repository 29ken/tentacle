/**
 * WHICH PAGE the playback cursor is on, as pure arithmetic over the frozen snapshot.
 *
 * WHY THIS EXISTS. Following a playback cursor by scrolling the LINE into view is the wrong unit
 * for a paginated reader. `Element.scrollIntoView({ block: "nearest" })` moves the scroller by the
 * MINIMUM that makes the element visible, so when the music crosses onto a new page the reader does
 * not turn — it creeps: the next page's first system slides up to the bottom edge, then the second
 * system nudges it a little further, and so on down the page. On a screen where one page IS the
 * viewport that reads as a page turn struggling to happen, a stutter per system, instead of one
 * clean turn. (`AnnotatedScore` scrolls one continuous strip of music and is right to keep the
 * nudge; the two immersive readers paginate and are not.)
 *
 * So the reader follows by PAGE: it asks which page is sounding, and turns only when that answer
 * changes — one smooth scroll to that page's own slot, exactly where a finger flick would settle it.
 *
 * AT-OR-BEFORE, like the line itself. `osmdView.placeCursorAtBeat` draws the line on the entry at or
 * BEFORE the beat (that is what makes the line dwell on a half note for its full two beats while the
 * transport ticks ~30×/s through it). The page must be resolved the same way, or the two disagree
 * for the length of every note that ends a page: `perPageCursor.noteAtBeat` resolves the first note
 * at or AFTER the beat, so it would name the next page's first note the instant the current page's
 * last note started sounding — turning the page out from under a line still drawn on the old one.
 * Hence a page's own START beat is what is compared here, never the note nearest the cursor.
 *
 * BEAT BASIS is the rest of the pipeline's: quarter notes from the top of the WRITTEN score, so a
 * repeat counts backwards and turns the page back with the music. Pure (no DOM, no OSMD) so vitest
 * can pin the one calculation that decides whether the reader turns, on a project with no jsdom.
 */
import type { MeasureBox, NoteBox } from "../annot/anchors.ts";

/** Slack on a beat comparison — the transport's beat is a float and a page's start beat is read
 *  off a Fraction, so an exact `<=` would drop a page on its own downbeat. */
const EPS = 1e-6;

/**
 * The first written beat engraved on each page, indexed by page — the page-turn boundaries.
 *
 * A note carries no page of its own (`NoteBox` has none), so its page is its MEASURE's page, which
 * is what the measure boxes record. A page with no beat-carrying note (a blank final page, or a
 * snapshot taken without `captureBeats`) is left `undefined` and simply never becomes an answer.
 *
 * Computed once per layout, not per beat: the transport ticks ~30×/s and a linear walk of every
 * note at that rate — inside a React effect, so a forced style flush — is exactly the main-thread
 * work that makes a smooth page-turn animation stutter in WKWebView.
 */
export function pageStartBeats(
  notes: readonly NoteBox[],
  measures: readonly MeasureBox[],
): (number | undefined)[] {
  const pageOfMeasure = new Map<number, number>();
  let pageCount = 0;
  for (const m of measures) {
    // First page seen for a measure wins, matching `perPageCursor.measureSpan`: a measure sits on
    // ONE page, and a stray duplicate must not make the same bar turn the page twice.
    if (!pageOfMeasure.has(m.measure)) pageOfMeasure.set(m.measure, m.page);
    if (m.page + 1 > pageCount) pageCount = m.page + 1;
  }
  const starts: (number | undefined)[] = new Array(pageCount).fill(undefined);
  for (const n of notes) {
    if (typeof n.beat !== "number" || !Number.isFinite(n.beat)) continue;
    const page = pageOfMeasure.get(n.measure);
    if (page === undefined) continue;
    const cur = starts[page];
    if (cur === undefined || n.beat < cur) starts[page] = n.beat;
  }
  return starts;
}

/**
 * The page sounding at `beat`: the page with the LATEST start beat that has already been reached.
 *
 * Not "the last page whose start is below the beat" by index — the greatest qualifying START wins,
 * so the answer is right even if a layout ever hands back pages whose beats are not in index order
 * (a repeat injected into the engraving, a snapshot merged out of order). Ties go to the LATER page,
 * since that is the one being turned to.
 *
 * Before any page has started (a count-in, a negative pre-roll beat) the answer is the first page
 * that carries music — the page the reader should already be looking at — rather than null, so
 * pressing play from the top always turns to where the piece begins.
 */
export function pageAtBeat(
  starts: readonly (number | undefined)[],
  beat: number,
): number | null {
  if (!Number.isFinite(beat)) return null;
  let page: number | null = null;
  let reached = -Infinity;
  let firstPage: number | null = null;
  let firstBeat = Infinity;
  for (let p = 0; p < starts.length; p++) {
    const b = starts[p];
    if (b === undefined || !Number.isFinite(b)) continue;
    if (b < firstBeat) {
      firstBeat = b;
      firstPage = p;
    }
    if (b <= beat + EPS && b >= reached) {
      reached = b;
      page = p;
    }
  }
  return page ?? firstPage;
}
