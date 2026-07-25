/**
 * Where the pages END — decided once, from three disagreeing sources, and expressed in the
 * one form the renderer already obeys.
 *
 * WHY THIS EXISTS AT ALL: `ScoreView` sets `osmd.zoom` and re-renders, so page-units are
 * `containerPx / zoom / 10` and EVERY layout number moves when the user pinches. We cannot own
 * pagination in pixels — anything we compute would be stale one gesture later. But OSMD will
 * honour `<print new-page="yes"/>` out of the MusicXML when `newPageFromXML` is on, and it
 * re-honours it on every re-layout for free. So the whole feature reduces to: decide a SET OF
 * MEASURE NUMBERS that start a page, write them into the XML, and let the renderer keep them
 * true at any zoom. That is the trick this module implements.
 *
 * THE UNIFICATION IS THE POINT. Three sources want to name page starts — what the engraver
 * printed, what we compute, and what the user typed — and the naive shape is three code paths
 * that each poke the renderer differently. Reducing all three to "a set of measure numbers"
 * before anything is injected means precedence is a set operation (see `resolveBreaks`), and
 * the injection, the round-trip and the idempotence only have to be right ONCE.
 *
 * WHY WE CAN BEAT AN ENGRAVER, occasionally: a publisher picks one break for every player at
 * every tempo. We know which part is being played, where its rests are, and the actual tempo,
 * so we can rank candidate breaks by HOW MANY SECONDS THE BOW IS FREE there. That is a signal
 * no printed edition could have used. It is also why the heuristic's weights are named
 * constants — they encode a pedagogy opinion (a page turn is a physical act with a duration),
 * not a fact, and Ken should be able to move them.
 *
 * WHAT THIS MODULE IS NOT: an XML parser. It is a deliberately narrow scanner for four
 * constructs — `<measure>`, `<print>`, `<supports>` and the comment/CDATA/PI regions it must
 * NOT read — over the raw string. No parser dependency, no DOM, so it runs in node under
 * vitest and on a phone without shipping a parser. Anything outside those four constructs is
 * passed through untouched and byte-for-byte, which is also what makes injection safe.
 */

/* ────────────────────────────── the narrow scanner ────────────────────────────── */

interface TagHit {
  /** Element name, without the slash. Closing tags report the same name as opening ones. */
  name: string;
  /** The tag text exactly as it appears, `<` through `>` inclusive. */
  raw: string;
  start: number;
  end: number;
  closing: boolean;
}

/**
 * Walk every real tag in document order, skipping the regions that only LOOK like markup.
 *
 * Comments matter more than they sound: MuseScore and music21 both emit banner comments like
 * `<!--===== Measure 1 =====-->` around each bar, and our own fixtures do. A scanner that
 * regex-matched `<measure` over the raw string would happily read tags out of prose. Handling
 * comments, CDATA and processing instructions HERE means every function below is spared the
 * question.
 *
 * Truncation is a `return`, never a throw. A half-downloaded or half-written file is a normal
 * thing to be handed, and the honest answer is "here is what was readable up to the damage" —
 * the callers all degrade to the heuristic when they get too little, which is the correct
 * behaviour for a corrupt file anyway.
 */
function forEachTag(xml: string, visit: (t: TagHit) => void): void {
  const n = xml.length;
  let i = 0;
  while (i < n) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) return;

    if (xml.startsWith("<!--", lt)) {
      const e = xml.indexOf("-->", lt + 4);
      if (e < 0) return; // unterminated comment: nothing after it can be trusted
      i = e + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const e = xml.indexOf("]]>", lt + 9);
      if (e < 0) return;
      i = e + 3;
      continue;
    }
    if (xml.startsWith("<?", lt) || xml.startsWith("<!", lt)) {
      const e = xml.indexOf(">", lt + 2);
      if (e < 0) return;
      i = e + 1;
      continue;
    }

    // An ordinary tag. The closing `>` must be found OUTSIDE quotes, because attribute values
    // legitimately contain `>` (credit text, lyrics, directive strings all do in the wild).
    let j = lt + 1;
    let quote = "";
    while (j < n) {
      const ch = xml[j];
      if (quote) {
        if (ch === quote) quote = "";
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      j++;
    }
    if (j >= n) return; // unterminated tag

    const raw = xml.slice(lt, j + 1);
    const m = /^<(\/?)([A-Za-z_][\w.:-]*)/.exec(raw);
    if (m) visit({ name: m[2], raw, start: lt, end: j + 1, closing: m[1] === "/" });
    i = j + 1;
  }
}

/**
 * Read one attribute out of a tag's raw text.
 *
 * The leading `(?:^|\s)` is load-bearing and easy to lose: without it, asking for `number`
 * matches `page-number="1"` on a `<print>` tag, and asking for `page` matches `new-page`.
 * Both appear in real MusicXML, side by side, on the very element we care about most.
 * Single and double quotes are both accepted because exporters disagree and the spec allows
 * either.
 */
function attr(tag: string, name: string): string | null {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*("([^"]*)"|'([^']*)')`);
  const m = re.exec(tag);
  if (!m) return null;
  return m[2] !== undefined ? m[2] : (m[3] ?? "");
}

/**
 * Decode a `<measure number="…">` attribute, or `null` if it does not name an integer.
 *
 * `Number.parseInt` is wrong here and it is wrong quietly, which is why this is a function.
 * MusicXML measure numbers are free text, and split bars in critical editions are numbered
 * "12a"/"12b" — `parseInt("12a")` returns 12, so measure 12a was read as a second measure 12.
 * `injectBreaks` matches by number, so one requested break at 12 was written into BOTH bars,
 * giving two consecutive page breaks and a page holding a single measure; and on the read side
 * a publisher break on 12a was reported as one on 12, so the round trip was not stable.
 * Requiring the WHOLE string to be an integer makes such a bar simply un-targetable, which is
 * the honest answer: no measure NUMBER can distinguish 12 from 12a, so neither can we.
 */
function measureNumber(raw: string | null): number | null {
  if (raw === null) return null;
  const t = raw.trim();
  if (!/^[+-]?\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) ? n : null;
}

/** A `<measure>` opening tag, located and decoded. */
interface MeasureTag {
  /** The printed measure number. `null` when it is not an integer (e.g. "X1" in some editions). */
  number: number | null;
  /** MusicXML's pickup-bar flag. Pickups are numbered 0 or 1 inconsistently across exporters. */
  implicit: boolean;
  /** Index just past the `>` of the opening tag — where an injected `<print>` belongs. */
  openEnd: number;
  /** The first tag that follows this measure's opening tag, if any. */
  nextTag: TagHit | null;
}

function scanMeasures(xml: string): MeasureTag[] {
  const out: MeasureTag[] = [];
  let pending: MeasureTag | null = null;
  forEachTag(xml, (t) => {
    if (pending && pending.nextTag === null) pending.nextTag = t;
    if (t.name !== "measure" || t.closing) return;
    pending = {
      number: measureNumber(attr(t.raw, "number")),
      implicit: attr(t.raw, "implicit") === "yes",
      openEnd: t.end,
      nextTag: null,
    };
    out.push(pending);
  });
  return out;
}

/* ──────────────────────────── 1. publisher layout ──────────────────────────── */

/**
 * How much of the engraver's layout survived, and therefore whether to use it.
 *
 * `systems-only` is a real and common state worth its own name rather than being lumped into
 * failure: across music21's 739-score corpus `new-system` appears in 73.7% of files but
 * `new-page` in only 56.0%, so "the engraver told us where the lines break but not where the
 * pages do" is the single most likely thing we will be handed. Those system positions are
 * still worth something — they are musically-vetted places to break — so we surface them for
 * `heuristicBreaks` to use as `restrictTo` candidates instead of discarding them.
 */
export type LayoutSufficiency = "trusted" | "systems-only" | "insufficient";

export interface PublisherLayout {
  /** Measure numbers carrying `<print new-page="yes">`, ascending and deduped. */
  pageBreaks: number[];
  /** Measure numbers carrying `<print new-system="yes">`, ascending and deduped. */
  systemBreaks: number[];
  /** Total `<print>` elements seen, including bare layout headers that break nothing. */
  printCount: number;
  /** Whether `<supports element="print">` was declared — informational only, see below. */
  declaresPrintSupport: boolean;
  /** Measures counted in the first part. */
  measureCount: number;
  /**
   * Largest run of measures with no break of any kind, divided by the median such run.
   * `null` when there are no breaks.
   */
  gapRatio: number | null;
  /**
   * The run of measures AFTER the last break, divided by the median run before it — "did the
   * breaks stop, or do they run to the end?". `null` when there are no breaks.
   *
   * The verdict turns on this as well as on `gapRatio`, and for a single-break file it is the
   * only one of the two that can say anything at all. See `MAX_TAIL_GAP_RATIO`.
   */
  tailRatio: number | null;
  sufficiency: LayoutSufficiency;
}

/**
 * At least this many break elements before the distribution test means anything.
 *
 * One break yields two gaps (start→break, break→end), which is the minimum from which a
 * median and an outlier are both definable — so one genuine break IS enough to judge, and
 * that matters: a 32-bar minuet that is legitimately two pages has exactly one page break.
 * An absolute "needs N breaks" threshold would wrongly reject it.
 */
const MIN_LAYOUT_BREAKS = 1;

/**
 * How much longer than the typical gap the WORST gap may be before we distrust the file.
 *
 * This is the whole sufficiency test, and it is scale-free on purpose. Genuine engraved
 * layout is regular — an engraver breaks every few bars all the way to the end — so real
 * files have gaps that cluster. Layout that was stripped or half-written is irregular in one
 * specific way: the breaks stop. Breaks at bars 5, 9, 13 of a 200-bar score give a tail gap of
 * ~188 against a median of 4, a ratio of ~47; the minuet's perfectly regular 4-bar systems
 * give a ratio of 1.0. 2.5 sits in the empty space between those, tolerating an honestly
 * uneven last page without tolerating truncation.
 *
 * Getting this wrong in the permissive direction is what OSMD's own documentation warns
 * about: honouring partial break data produces "nonsensical system breaks after a single
 * measure". We would rather compute the whole layout ourselves than half-trust a file.
 *
 * WHY max/median IS NOT SUFFICIENT ON ITS OWN, and why `tailRatio` exists. With k breaks there
 * are k+1 gaps, so a single break gives exactly two gaps a and b — and the median of two
 * numbers is their mean, which makes the ratio 2·max(a,b)/(a+b). That is provably below 2 for
 * EVERY a and b, so the test could never fire and every single-break file was declared trusted
 * however lopsided it was. A 200-bar score whose only surviving break is at measure 2 scored
 * 1.99 and was trusted, producing a ONE-MEASURE first page: precisely the failure this module
 * exists to prevent, in the case `MIN_LAYOUT_BREAKS` explicitly claims is safe to judge.
 *
 * The diagnostic that actually distinguishes "engraved layout" from "layout that was stripped"
 * is not the spread of the gaps, it is whether the breaks RUN TO THE END. So the tail gap is
 * measured against the median of the gaps before it — one break gives one preceding gap, which
 * is enough — and only a tail that is too LONG counts against the file. A short last page is
 * ordinary engraving and stays trusted.
 */
const MAX_TAIL_GAP_RATIO = 2.5;

/**
 * Does this file claim, or demonstrate, that it carries print layout?
 *
 * The declaration alone cannot be trusted in EITHER direction, which is why this probes for
 * actual elements too:
 *   - `type="no"` does not prove absence. MuseScore deliberately writes
 *     `<supports type="no" element="print" attribute="new-system"/>` for its "manual breaks
 *     only" mode — meaning "not every system break is marked", not "there are none".
 *   - Absence of the declaration does not prove absence either. Our own `minuet_g.musicxml`
 *     (music21-exported) declares only beam/stem/accidental support, yet carries seven system
 *     breaks and a real page break.
 * So the declaration is recorded as metadata and the ELEMENTS decide.
 */
export function supportsPrint(xml: string): boolean {
  const layout = analysePublisherLayout(xml);
  return layout.printCount > 0 || layout.declaresPrintSupport;
}

/** Median of a non-empty numeric list. */
function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/**
 * Decode the engraver's layout and judge whether it is complete enough to use.
 *
 * Only the FIRST part is measured. A part-wise score repeats every measure number once per
 * part, and counting them all would inflate `measureCount` by the number of instruments and
 * wreck the gap statistics. Breaks, by contrast, are collected across all parts and deduped —
 * exporters disagree about whether `<print>` goes in every part or only the first, and a break
 * present in any part is a break.
 */
export function analysePublisherLayout(xml: string): PublisherLayout {
  const pageBreaks = new Set<number>();
  const systemBreaks = new Set<number>();
  let printCount = 0;
  let declaresPrintSupport = false;

  // Measures of the first part only, in order, for the length statistics.
  const firstPartNumbers: number[] = [];
  let partsSeen = 0;

  let current: number | null = null;
  forEachTag(xml, (t) => {
    if (t.name === "part" && !t.closing) {
      partsSeen++;
      return;
    }
    if (t.name === "supports" && !t.closing) {
      if (attr(t.raw, "element") === "print") declaresPrintSupport = true;
      return;
    }
    if (t.name === "measure" && !t.closing) {
      current = measureNumber(attr(t.raw, "number"));
      if (partsSeen <= 1 && current !== null) firstPartNumbers.push(current);
      return;
    }
    if (t.name === "print" && !t.closing) {
      printCount++;
      if (current === null) return;
      // A bare `<print>` — the page-layout/system-layout header music21 writes into measure 1 —
      // breaks nothing. Only the explicit "yes" counts.
      if (attr(t.raw, "new-page") === "yes") pageBreaks.add(current);
      if (attr(t.raw, "new-system") === "yes") systemBreaks.add(current);
    }
  });

  const measureCount = firstPartNumbers.length;
  const first = firstPartNumbers[0];
  const last = firstPartNumbers[measureCount - 1];

  // Gaps are measured over EVERY break, page or system. Systems are the denser and therefore
  // more diagnostic evidence that layout survived the export; judging page breaks on their own
  // would call a legitimate 2-page score "irregular" for lack of data points.
  const all = [...new Set([...pageBreaks, ...systemBreaks])].sort((a, b) => a - b);
  let gapRatio: number | null = null;
  let tailRatio: number | null = null;
  if (all.length >= MIN_LAYOUT_BREAKS && measureCount > 0) {
    const marks = [first, ...all, last + 1];
    const gaps: number[] = [];
    for (let i = 1; i < marks.length; i++) gaps.push(marks[i] - marks[i - 1]);
    const positive = gaps.filter((g) => g > 0);
    if (positive.length > 0) {
      const med = median(positive);
      gapRatio = med > 0 ? Math.max(...positive) / med : null;
    }
    // The tail against everything before it. `gaps` is in document order, so the last entry is
    // the run after the final break; the leading gaps are the file's own idea of a page.
    const lead = gaps.slice(0, -1).filter((g) => g > 0);
    const tail = gaps[gaps.length - 1];
    if (lead.length > 0 && Number.isFinite(tail)) {
      const leadMed = median(lead);
      if (leadMed > 0) tailRatio = tail / leadMed;
    }
  }

  const regular =
    gapRatio !== null &&
    gapRatio <= MAX_TAIL_GAP_RATIO &&
    (tailRatio === null || tailRatio <= MAX_TAIL_GAP_RATIO);
  const sufficiency: LayoutSufficiency = !regular
    ? "insufficient"
    : pageBreaks.size > 0
      ? "trusted"
      : "systems-only";

  return {
    pageBreaks: [...pageBreaks].sort((a, b) => a - b),
    systemBreaks: [...systemBreaks].sort((a, b) => a - b),
    printCount,
    declaresPrintSupport,
    measureCount,
    gapRatio,
    tailRatio,
    sufficiency,
  };
}

/**
 * The engraver's page breaks, or NOTHING.
 *
 * Returning `[]` rather than the raw findings when the data is insufficient is the load-bearing
 * decision: it makes "we do not trust this file" and "this file has no breaks" the same value,
 * so `resolveBreaks` needs no third state and no caller can accidentally half-use a stripped
 * file. Callers that want to know WHY — to explain it in the UI, or to reuse `systemBreaks` as
 * heuristic candidates — call `analysePublisherLayout` instead.
 */
export function publisherBreaks(xml: string): number[] {
  const layout = analysePublisherLayout(xml);
  return layout.sufficiency === "trusted" ? layout.pageBreaks : [];
}

/* ──────────────────────────── 2. the heuristic ──────────────────────────── */

export interface MeasureInfo {
  /**
   * OSMD's RUNNING measure number (unique, 1 per source-measure). Kept as the per-page reader's
   * slice key because it never repeats; the page-turn editor speaks `printed` instead.
   */
  number: number;
  /**
   * The number ENGRAVED above this bar (`printedNumber.ts`) — what the editor displays and what
   * `injectBreaks` matches against the file's `<measure number>`. Optional/back-compat: absent →
   * consumers fall back to `number`, the identity for editions where the two numberings agree.
   */
  printed?: number;
  /** Duration in beats. */
  beats: number;
  /** Trailing rest in the PLAYED part, in beats — the turn opportunity. */
  restBeatsAtEnd: number;
  /** Double barline or section boundary. */
  isSectionEnd: boolean;
  hasRehearsalMark: boolean;
}

export interface HeuristicInput {
  /** In score order. */
  measures: MeasureInfo[];
  /** Roughly how many measures fit a page at the current render scale. */
  capacityMeasures: number;
  tempoBpm: number;
  /**
   * Optional whitelist of measure numbers allowed to START a page.
   *
   * This is how a `systems-only` file stays useful: pass its `systemBreaks` and every page
   * break we choose is guaranteed to land on a line the engraver already broke, so we never
   * split a system. Omit it and every measure is a candidate.
   */
  restrictTo?: number[];
}

/**
 * Seconds of free bow that count as "a comfortable turn". Beyond this, more rest buys nothing.
 *
 * A page turn is roughly a second of hand-off-the-fingerboard for a practised player. Capping
 * the reward at 3s stops a 20-bar tacet from outbidding every other consideration in the
 * score — once the turn is unhurried, the remaining question is whether the page is well
 * filled, and the cap is what lets that question be heard.
 */
const TURN_SECONDS_CAP = 3.0;

/** Points per second of free bow, up to the cap. The dominant term, deliberately. */
const TURN_SECOND_POINTS = 10;

/** Breaking where the music does — a double barline is a page turn the composer wrote. */
const SECTION_END_BONUS = 8;

/** A rehearsal mark starting a page is a landmark the player can find again. */
const REHEARSAL_MARK_BONUS = 5;

/**
 * Penalty for a page that is off-capacity, per 1.0 of fractional deviation.
 *
 * Calibrated against the turn reward on purpose: at the far edge of the search window (0.30
 * under capacity) this costs 6 points, less than the 10 points a single free second earns. So
 * turnability outranks tidiness — which is the entire pedagogical claim of this feature — but
 * only up to a point, and a break that wastes a third of a page still has to earn it.
 */
const CAPACITY_MISS_PENALTY = 20;

/**
 * How far below and above the ideal capacity we will look for a better break.
 *
 * Asymmetric because the two errors are not symmetric: underfilling wastes paper, but
 * OVERFILLING means the content does not fit and the renderer either shrinks the staves or
 * spills, which is a legibility failure rather than an aesthetic one. So we will give up 30%
 * of a page to find a good turn, but take only 10% more than fits.
 */
const WINDOW_UNDER_FRACTION = 0.3;
const WINDOW_OVER_FRACTION = 0.1;

/**
 * Fewest measures on any page, first or last.
 *
 * The guard against the failure this whole module exists to avoid: a one-measure page. Two is
 * the smallest number that reads as a page rather than as a bug.
 */
const MIN_PAGE_MEASURES = 2;

/**
 * Choose page breaks ourselves, ranking candidates by how long the bow is free there.
 *
 * Capacity is converted to BEATS rather than counted in measures. `capacityMeasures` describes
 * the render scale honestly enough, but a score that changes meter — or a 4/4 piece with a
 * pickup — has measures of unequal width, and counting them would fill some pages half full.
 * Multiplying the caller's measure capacity by the score's own mean measure length keeps the
 * caller's simple unit while pricing each page in the thing that actually consumes space.
 *
 * Guarantees, all of them structural rather than checked afterwards: never a break that leaves
 * a page under `MIN_PAGE_MEASURES` (so never an empty page), never a duplicate, always strictly
 * ascending, always a measure number drawn from the input.
 *
 * AND ONE THAT IS NOT STRUCTURAL, hence the filter at the end. This chooses by INDEX but speaks
 * in measure NUMBERS, and the two only agree while the printed numbers ascend. A single `<part>`
 * holding two movements each numbered 1..30 — ordinary music21 and MuseScore output — breaks
 * that: the returned list gets re-sorted into an order matching no chosen position, duplicates
 * collapse, and `injectBreaks`, which matches by number, writes the break into BOTH movements.
 * Three requested breaks became six `<print>` elements in the wrong bars. A measure number
 * appearing twice in the input simply cannot name a page start, so those candidates are dropped
 * rather than mis-injected: a movement that keeps OSMD's own capacity pagination is a far
 * smaller failure than pages breaking in the wrong places in both movements.
 */
export function heuristicBreaks(input: HeuristicInput): number[] {
  const { measures, capacityMeasures, tempoBpm, restrictTo } = input;
  const n = measures.length;
  if (n < MIN_PAGE_MEASURES * 2 || capacityMeasures <= 0 || tempoBpm <= 0) return [];

  // Prefix sums of beats, so any page's length is one subtraction.
  const prefix = new Array<number>(n + 1).fill(0);
  for (let i = 0; i < n; i++) {
    const b = measures[i].beats;
    prefix[i + 1] = prefix[i] + (Number.isFinite(b) && b > 0 ? b : 0);
  }
  const totalBeats = prefix[n];
  if (totalBeats <= 0) return [];

  const capacityBeats = capacityMeasures * (totalBeats / n);
  if (capacityBeats <= 0) return [];

  const allowed = restrictTo ? new Set(restrictTo) : null;
  const secondsPerBeat = 60 / tempoBpm;

  /** Score a candidate: `c` is the index of the measure that would START the new page. */
  const scoreCandidate = (start: number, c: number): number => {
    const lastOnPage = measures[c - 1];
    const turnSeconds = Math.min(lastOnPage.restBeatsAtEnd * secondsPerBeat, TURN_SECONDS_CAP);
    let score = turnSeconds * TURN_SECOND_POINTS;
    if (lastOnPage.isSectionEnd) score += SECTION_END_BONUS;
    if (measures[c].hasRehearsalMark) score += REHEARSAL_MARK_BONUS;
    const deviation = Math.abs(prefix[c] - prefix[start] - capacityBeats) / capacityBeats;
    return score - deviation * CAPACITY_MISS_PENALTY;
  };

  const breaks: number[] = [];
  let start = 0;
  while (true) {
    // Everything left fits on one page (allowing the same overfill tolerance) — stop.
    if (prefix[n] - prefix[start] <= capacityBeats * (1 + WINDOW_OVER_FRACTION)) break;

    const lower = prefix[start] + capacityBeats * (1 - WINDOW_UNDER_FRACTION);
    const upper = prefix[start] + capacityBeats * (1 + WINDOW_OVER_FRACTION);

    let best = -1;
    let bestScore = -Infinity;
    // A candidate must leave a real page behind it AND a real page in front of it.
    for (let c = start + MIN_PAGE_MEASURES; c <= n - MIN_PAGE_MEASURES; c++) {
      if (prefix[c] < lower) continue;
      if (prefix[c] > upper) break; // prefix is non-decreasing: no later candidate fits either
      if (allowed && !allowed.has(measures[c].number)) continue;
      const s = scoreCandidate(start, c);
      if (s > bestScore) {
        bestScore = s;
        best = c;
      }
    }

    if (best < 0) {
      // No candidate in the preferred window: either single measures larger than a page, or a
      // `restrictTo` whose next legal break lies outside it. Take the last candidate that still
      // FITS; failing that, the first one after the window.
      //
      // That second case is the one worth spelling out. With `restrictTo` set we would rather
      // overrun a page than stop paginating: giving up leaves the entire tail of the score on
      // one page, which is far worse than one page that runs long. Overrunning is also the
      // honest outcome — the engraver's system breaks are simply further apart than our
      // capacity, and breaking mid-system to hit capacity is exactly what `restrictTo` exists
      // to forbid. Either branch yields `c > start`, so the loop always advances.
      let fitting = -1;
      let firstAfter = -1;
      for (let c = start + MIN_PAGE_MEASURES; c <= n - MIN_PAGE_MEASURES; c++) {
        if (allowed && !allowed.has(measures[c].number)) continue;
        if (prefix[c] <= upper) {
          fitting = c;
        } else {
          firstAfter = c;
          break;
        }
      }
      best = fitting >= 0 ? fitting : firstAfter;
      if (best < 0) break; // nothing legal remains; the last page absorbs the tail
    }

    breaks.push(measures[best].number);
    start = best;
  }

  // Drop candidates whose number is not unique in the score — see the note above.
  const occurrences = new Map<number, number>();
  for (const m of measures) occurrences.set(m.number, (occurrences.get(m.number) ?? 0) + 1);
  const unambiguous = breaks.filter((n) => occurrences.get(n) === 1);
  return [...new Set(unambiguous)].sort((a, b) => a - b);
}

/* ──────────────────────────── 3. precedence ──────────────────────────── */

export interface BreakOverrides {
  added: number[];
  removed: number[];
}

export interface ResolveInput {
  publisher: number[];
  heuristic: number[];
  overrides: BreakOverrides;
  /**
   * The score's first measure number, when the caller knows it. A break on the first measure
   * is at best a no-op and at worst an empty page, so it is dropped — but only a caller that
   * has read the score knows whether that number is 0 (pickup) or 1.
   */
  firstMeasure?: number;
}

/**
 * Fold the three sources into one ascending set.
 *
 * PRECEDENCE, and why it is not a merge:
 *
 * 1. Publisher OR heuristic — never both. This is the deliberate choice the brief asks to be
 *    justified. The two systems do not produce composable answers: each computes its breaks
 *    ASSUMING its own earlier breaks, so a publisher break at m20 unioned with a heuristic
 *    break at m22 (computed as though m20 were not a break) yields a two-measure page. That is
 *    precisely OSMD's "nonsensical break after a single measure". Blending is therefore not a
 *    conservative middle path, it is the one option that is wrong regardless of which source
 *    was right. Since `publisherBreaks` already returns `[]` unless the layout is trusted, "is
 *    the publisher data good enough?" is answered before we get here, and this function only
 *    has to honour the answer: non-empty publisher wins wholesale.
 *
 * 2. User overrides win over both, and are applied AFTER the choice — the user typed a measure
 *    number and meant it, including when they meant "not there". An override is not evidence to
 *    be weighed, it is an instruction.
 *
 * `added` beats `removed` when a measure somehow appears in both. That state is incoherent —
 * the editor should never produce it — so the tie-break exists only to be deterministic, and it
 * resolves toward the additive reading because a spurious extra break is visible and one-tap
 * fixable, whereas a silently swallowed one looks like the feature is broken.
 */
export function resolveBreaks(a: ResolveInput): number[] {
  const base = a.publisher.length > 0 ? a.publisher : a.heuristic;
  const removed = new Set(a.overrides.removed);
  const out = new Set<number>();
  for (const m of base) if (!removed.has(m)) out.add(m);
  for (const m of a.overrides.added) out.add(m);
  if (a.firstMeasure !== undefined) out.delete(a.firstMeasure);
  return [...out].sort((x, y) => x - y);
}

/* ──────────────────────────── 4. injection ──────────────────────────── */

interface Edit {
  start: number;
  end: number;
  text: string;
}

/**
 * Write the chosen breaks into the MusicXML as `<print new-page="yes"/>`.
 *
 * The output is the input with edits spliced in — every byte we did not deliberately change is
 * preserved, which is what makes this safe to run on a user's imported file and safe to run
 * repeatedly.
 *
 * IDEMPOTENCE IS STRUCTURAL, not a guard: a measure that already begins with a `<print>` has
 * the attribute MERGED into that element rather than gaining a sibling, and a `<print>` whose
 * `new-page` is already `"yes"` produces no edit at all. So the second call is a no-op by
 * construction. Merging (rather than inserting alongside) is not optional either — MusicXML
 * allows at most one `<print>` at the head of a measure, and music21 puts a bare one carrying
 * page-layout and system-layout into measure 1 of every export. Adding a sibling there would
 * produce a file that is invalid and that discards the engraver's margins.
 *
 * Injection targets EVERY part's copy of the measure. Exporters disagree about whether a break
 * belongs in the first part or all of them, and a reader may honour either; writing all of them
 * is the intersection of the two conventions, and `analysePublisherLayout` dedupes on the way
 * back in so the round trip is stable.
 */
export function injectBreaks(xml: string, breakMeasures: number[]): string {
  const wanted = new Set(breakMeasures);
  if (wanted.size === 0) return xml;

  const edits: Edit[] = [];
  for (const m of scanMeasures(xml)) {
    if (m.number === null || !wanted.has(m.number)) continue;

    const next = m.nextTag;
    if (next && next.name === "print" && !next.closing) {
      const existing = attr(next.raw, "new-page");
      if (existing === "yes") continue; // already broken here — nothing to do
      const merged =
        existing === null
          ? // No `new-page` attribute: add one just before the tag's own terminator, which
            // may be `/>` or `>`.
            next.raw.replace(/\s*\/?>$/, (tail) =>
              tail.trimStart() === "/>" ? ' new-page="yes"/>' : ' new-page="yes">',
            )
          : // Present but "no": flip the value in place, leaving quoting and order alone.
            next.raw.replace(
              /(^|\s)(new-page\s*=\s*)("[^"]*"|'[^']*')/,
              (_all, lead: string, key: string) => `${lead}${key}"yes"`,
            );
      edits.push({ start: next.start, end: next.end, text: merged });
    } else {
      edits.push({ start: m.openEnd, end: m.openEnd, text: '<print new-page="yes"/>' });
    }
  }

  if (edits.length === 0) return xml;
  edits.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const e of edits) {
    out += xml.slice(cursor, e.start) + e.text;
    cursor = e.end;
  }
  return out + xml.slice(cursor);
}
