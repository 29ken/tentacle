/**
 * PER-PAGE reader: every user-defined page rendered at its OWN note size, so an 8-measure page fills
 * itself with BIG notes and a 15-measure page fills itself with small ones, while the user's exact
 * page turns are kept.
 *
 * WHEN A PIECE OPENS HERE: `readerMode.resolveReaderMode` — the piece's recorded choice, else the
 * single engraving if it carries ink that predates the choice, else per-page when the user has
 * hand-edited the page turns (the only case where pages hold different measure counts and one
 * engraving must leave the sparse ones half blank).
 *
 * WHY A SECOND READER AND NOT A FLAG ON `ScoreView`. `ScoreView` is ONE frozen engraving zoomed by
 * a transform — its whole design is that the score is laid out once and never re-flows on zoom. A
 * single OSMD render has ONE note size for the whole piece (OSMD justifies every system to the full
 * page width, so a sparse page comes out full-width-but-SHORT, never small-and-centred — CSS cannot
 * fake bigger notes on it). Per-page sizing therefore needs N SEPARATE renders — one measure-range
 * slice per page, each at its own unit-width — which is a different pipeline, not a mode of the
 * existing one. Building it PARALLEL kept the device-proven reader untouched while this one grew
 * its features; the two are interchangeable now, and `FullscreenScore` mounts one or the other.
 *
 * HOW A PAGE'S NOTES GET BIGGER WHILE THE PAGE FRAME STAYS ONE SIZE — the load-bearing arithmetic:
 *
 *   1. Parse the score ONCE. Render it whole at the base (preset) unit-width to read OSMD's own
 *      page turns (`naturalPageBreaks`) and page-0 capacity, then resolve the user's turn edits over
 *      that base (`resolveBreaks`) — identical to how the immersive `ScoreView` derives its layout.
 *   2. `perPageSizes` turns each resolved page's measure COUNT into a unit-width: a page with fewer
 *      measures than page-0 capacity gets FEWER units (a wider staff — bigger notes), more measures
 *      gets MORE units. This is `frozenLayout.unitsToFit` applied per page instead of once per piece.
 *   3. Slice-render each page on its own: set the capture host's width to `frozenPageWidthPx(units_k)`
 *      and `drawFromMeasureNumber`/`drawUpToMeasureNumber` to that page's positional range, so OSMD
 *      lays out ONLY those measures across `units_k` units of an A4 page. Grab the page's SVG.
 *   4. Present every captured page at ONE uniform on-screen A4 box of width `PAGE_W =
 *      frozenPageWidthPx(baseUnits)`. Because `frozenPageWidthPx` is linear in units, the normalizing
 *      scale for page k is simply `baseUnits / units_k`: a sparse page (units_k < base) is scaled UP
 *      (its notes grow), a dense page (units_k > base) scaled DOWN — and BOTH land in the identical
 *      `PAGE_W × PAGE_W·√2` frame. Uniform page pitch is what lets the flick physics, the filmstrip
 *      and the page counter work exactly as they do in the single-engraving reader.
 *
 * WHAT IS DELIBERATELY NOT HERE (later phases): no marks/ink overlay, no playback cursor, no
 * tap-a-note seek. This is a reader — page display, pinch-zoom, flick page-turn, page counter, and
 * the filmstrip (via the same `.score-host svg` the shell already serializes).
 *
 * PAGE TURNS ARE EDITABLE HERE (they were not in the very first cut). The shell's ⤵ button opens
 * the SAME `BreakEditor` the immersive reader uses; an edit RE-SLICES live — the per-page sizes are
 * recomputed and every page re-renders at its new size — WITHOUT re-parsing. The load path is split
 * for exactly this: parse + the whole-score NATURAL render happen once and their facts are pinned in
 * `parsedRef` (the natural page-turn base most of all — read ONCE from the un-sliced render and kept
 * stable, `ScoreView.naturalBreaksRef`'s rule, so the user's added/removed always resolve against
 * OSMD's own turns and not against an already-sliced/re-sized render), while a plain slice-render
 * loop (`sliceIntoPages`) runs again per override edit over the pinned OSMD instance. There is no ink
 * yet, so the editor is never `locked`; and because publisher turns are ignored in this reader (like
 * the immersive one — SIZE first, then fill), its provenance chips only ever read Computed or Yours.
 *
 * WHY THE FLICK MATH IS SHARED, NOT REWRITTEN. `pageSnap` (whole-page snap vs half-page
 * free-scroll-with-flick) and `fingerTurn` (flick-vs-drag) are pure and device-tuned; this reader
 * feeds them its own measured page tops so the two readers' thumbs feel one habit. Only the gesture
 * plumbing is re-stated here (trimmed of pen routing and seeking, which this phase has none of).
 */
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import { evictMusicXml, loadMusicXml, prepareFrozen, type AnnotationProps } from "../omr/ScoreView.tsx";
import { applyPageMargins, nextFrame } from "../ui/osmdView.ts";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import { buildSnapshot } from "./layout/snapshot.ts";
import { MarkOverlay } from "./layout/MarkOverlay.tsx";
import { StampPalette } from "./annot/StampPalette.tsx";
import { mergePerPageSnapshot, type PageSliceBoxes } from "./layout/perPageSnapshot.ts";
import {
  beatAtPagePoint,
  cursorRectForBeat,
  measureRectForBeat,
  sectionRectsForBeats,
  type SectionRect,
} from "./layout/perPageCursor.ts";
import { SectionBracket } from "./layout/SectionBracket.tsx";
import type { RenderGeometry } from "./layout/markRender.ts";
import type { LayoutSnapshot } from "./annot/anchors.ts";
import { notePenContact, usePenPresence } from "./layout/penPresence.ts";
import { fingerDrawLock, isPenPointer } from "./layout/penRouting.ts";
import { naturalPageBreaks } from "./layout/naturalBreaks.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { useReaderPrefs } from "../state/useReaderPrefs.ts";
import { createPageTurn, flipLayerStyle, type PageTurn } from "./reader/pageFlip.ts";
import { decoratePageWithMarks } from "./reader/pageMarks.ts";
import { readSheetFacts } from "./layout/scoreMeasures.ts";
import { resolveBreaks, type BreakOverrides } from "./layout/pageBreaks.ts";
import { loadOverrides, saveOverrides, type BreakContext } from "./layout/breakOverrides.ts";
import { BreakEditor } from "./layout/BreakEditor.tsx";
import { perPageSizes, type PageSize } from "./layout/perPageSizing.ts";
import { runningForPrinted } from "./layout/printedNumber.ts";
import { wrapBoxMoved, type WrapBox } from "./layout/wrapBox.ts";
import {
  CANONICAL_SCALE,
  FROZEN_PAGE_ASPECT,
  FROZEN_PAGE_WIDTH_UNITS,
  MAX_ENGRAVING_UNITS,
  clampView,
  fitPageContain,
  fitPageScale,
  fitSpreadContain,
  frozenPageWidthPx,
  frozenStaffSpacePx,
  scrollForZoom,
} from "./layout/frozenLayout.ts";
import {
  AT_FIT_TOLERANCE,
  nearestStop,
  settleHalfPageScroll,
  settleSnapScroll,
  snapStops,
  turnGestureActive,
  turnHalfPageActive,
  turnSnapActive,
} from "./layout/pageSnap.ts";
import {
  leftPageOfRow,
  pageBoxOrigins,
  rowOfPage,
  spreadRowCount,
  pageTurnStops,
} from "./layout/spreadRows.ts";
import { releaseVelocity, sampleIsFresh } from "./fingerTurn.ts";

/** A captured page: its slice-render SVG plus the static scale that normalizes it to `PAGE_W`. */
interface RenderedPage {
  /** The engraving unit-width this page was sliced at (fewer = bigger notes). Debug/inspection. */
  units: number;
  /**
   * `baseUnits / units` — the factor that scales this page's `frozenPageWidthPx(units)`-wide SVG up
   * to the uniform `PAGE_W`. `frozenPageWidthPx` is linear in units, so this is exact: a sparse
   * page (units < base) scales UP (bigger notes), a dense page DOWN, both into one A4 box.
   */
  innerScale: number;
  /** The page's OSMD SVG markup, re-inlined so pinch-zoom stays crisp vector (not a raster <img>). */
  svgHtml: string;
}

/** What the shell drives imperatively — the subset of `ScoreViewHandle` a pure reader needs. */
export interface PerPageScoreHandle {
  /** Scroll so page `index` (0-based) tops the viewport — the filmstrip's tap-to-jump.
   *  `instant` teleports instead of gliding: the strip is a scrubber, so its jumps skip the
   *  page-turn animation entirely. */
  scrollToPage(index: number, instant?: boolean): void;
  /** Double-tap zoom: 2× about the given client point, or back to fit if already zoomed in. */
  toggleZoomAt(clientX: number, clientY: number): void;
  /**
   * Open the page-turns editor (the immersive shell has no inline toolbar to reach it — same as
   * `ScoreViewHandle.openPageTurns`). Safe before the pages have landed: the panel appears once the
   * natural layout is known (`breakContext` set). An edit re-slices the pages live.
   */
  openPageTurns(): void;
  /**
   * The CURRENT layout, for migrating page-frame (pixel) ink onto the music before a note-size
   * change re-slices every page — `ScoreViewHandle.getMigrationContext`'s twin, so the shell runs
   * ONE unlock ceremony whichever reader is mounted. The merged snapshot carries per-page staff
   * spaces, and `pointToAnchor` reads them per page, so a mark migrates against the size of the page
   * it was actually drawn on. Null until the first slice has landed (migrating blind would misplace
   * every mark — the shell keeps the lock instead).
   */
  getMigrationContext(): { snapshot: LayoutSnapshot; geometry: RenderGeometry } | null;
}

/** The parsed score + the facts a re-slice reuses, so an override edit never re-parses (see the
 *  split load path). Pinned in a ref once, on the first natural render; stable for the mount. */
interface ParsedScore {
  /**
   * OSMD's RUNNING measure number, document order — the UNIQUE slice key `perPageSizes`' measure
   * list + `posOf`'s positional map need (printed numbers repeat across split bars). The natural
   * base slices in this basis directly; only the user's printed OVERRIDES are converted in via
   * `runningForPrinted`.
   */
  numbers: number[];
  /** The ENGRAVED number of each measure, same order as `numbers` — the printed↔running map. */
  printedNumbers: number[];
  /**
   * OSMD's OWN page turns at this size, read ONCE from the un-sliced whole-score render — the base
   * the user's edits resolve against, in TWO projections of the same page starts. Kept in a ref,
   * not recomputed per edit: re-reading it off an already-sliced render (which only holds ONE page's
   * measures) would fold the last slice into the "base" and make the same overrides resolve to a
   * different layout each edit — `ScoreView`'s rule.
   *
   * `naturalBasePrinted` is the editor's provenance list (PRINTED). `naturalBaseRunning` is the
   * SAME page starts as unique RUNNING numbers, resolved/sliced directly — never via
   * `runningForPrinted`, which would mis-map a page OSMD starts at a repeated printed number.
   */
  naturalBasePrinted: number[];
  naturalBaseRunning: number[];
  /** Measures OSMD fitted on natural page 0 at `baseUnits` — `perPageSizes`' fill anchor. */
  baseCapacity: number;
  /** First / last PRINTED measure numbers — the `BreakContext` range shown in the editor. */
  first: number;
  last: number;
  /** First RUNNING measure number — the slice pipeline's `resolveBreaks` first. */
  firstRunning: number;
  /** Pickup adjustment for the positional slice range (see where it is measured). */
  adj: number;
}

interface PerPageScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl: string;
  /**
   * The BASE (preset) page width in engraving units — the reference size every page's own size is
   * derived RELATIVE to (`perPageSizes`), and the width of the uniform on-screen A4 box. Default L.
   */
  engravingUnits?: number;
  /**
   * In landscape, lay the captured per-page boxes TWO-UP — an open book, two pages per row, rows
   * stacked down the page, a flick advancing one ROW. Off (or in portrait) keeps the single column.
   *
   * Purely a REARRANGEMENT of the already-captured page SVGs plus a new fit — nothing re-renders
   * OSMD (the pages are identical whichever way they sit), so flipping this on rotation or via the
   * shell's ⧉ toggle is free. Mirrors `ScoreView.spreadInLandscape`; the user's toggle lives on
   * `useSheetPrefs.landscapeSpread`, which the shell threads through to both readers.
   */
  spreadInLandscape?: boolean;
  /**
   * Page count + the page under the viewport — the shell's counter + filmstrip highlight. Deduped.
   *
   * `spread` is the ARRANGEMENT that page is being read in, not a second page: the shell counts in
   * pages and a two-up row reports its LEFT leaf, so without this the strip cannot tell that the
   * facing leaf is on screen too and would ring only half the open book.
   */
  onPageInfo?: (info: { count: number; current: number; spread: boolean }) => void;
  /** All page SVGs have landed (or a resize re-measured) — the shell (re)builds thumbnails on this. */
  onRendered?: () => void;
  /**
   * Turn the stacked pages into an annotation surface — the SAME `AnnotationProps` the immersive
   * `ScoreView` takes, so the shell hands ONE annotation object to whichever reader is mounted.
   *
   * Absent = a plain reader (a preview): no `MarkOverlay`, no palette, and the
   * touch handlers behave EXACTLY as they did before ink existed (a Pencil still turns pages, native
   * scroll still pans a zoomed page). Present = ink/stamps/eraser anchored PER PAGE at each page's
   * own note size (`perPageSnapshot`), page-frame pixel ink like the immersive reader, and a Pencil
   * that arms a writer on first contact. Page-frame ink LOCKS page-turn edits (the shell also hard-
   * locks the note-size button); a cross-size migrate is deferred to a later phase.
   */
  annotation?: AnnotationProps;
  /**
   * The playback cursor position — the WRITTEN beat (quarter notes from the top; the transport's
   * `onBeat`), or null/undefined to hide it. Drives a computed vertical line over the note sounding
   * at that beat (`perPageCursor`), the per-page equivalent of the immersive reader's OSMD cursor.
   * When it crosses onto a new page the reader follows (a smooth scroll, never while drawing).
   */
  cursorBeat?: number | null;
  /**
   * Seek by DRAGGING the cursor line — the immersive reader's gesture, reproduced here against the
   * computed line. A grab that lands on/near the line pins a drag (the nav touch handlers stand down
   * for it, exactly as they do for a pen stroke); the line previews under the finger and, on release,
   * this reports the written beat to seek to. Absent = read-only (the line only follows playback).
   */
  onSeekBeat?: (beat: number) => void;
  /**
   * Does a plain TAP on a note seek? Matches `ScoreView.seekOnTap`. The fullscreen shell passes
   * false — taps toggle chrome there, and seeking is the line drag — so this exists only so the two
   * readers take the same prop. A tap never seeks unless this is true.
   */
  seekOnTap?: boolean;
  /**
   * The stretch selected to play, as a written-beat window — drawn as the yellow trim bracket
   * (`SectionBracket`). Matches `ScoreView.sectionBeats`: a piece read either way gets the same
   * selection shown the same way, `pending` (start chosen, end not) included.
   */
  sectionBeats?: { from: number; to: number; pending?: boolean } | null;
}

/** Whole-page turns above this stay snap-per-flick; a page taller than the screen scrolls freely
 *  within and flicks whole pages — the same regime split `pageSnap` prices. */
const GAP_PX = 16; // canonical px between stacked pages, so page seams read as page seams
/** The playback cursor line — the immersive reader's blue, a thin vertical bar in frozen px (it
 *  rides the pinch transform, so this is its width at fit; zoom scales it with the notes). */
const CURSOR_COLOR = "#2563eb";
const CURSOR_W = 2.5;
/** The wash over the bar that is sounding. Light blue at half strength, under the notation and
 *  under the line — the immersive reader's second OSMD cursor (`CURSOR_OPTIONS`) in CSS, so the
 *  two readers highlight the same bar in the same colour. */
const BAR_WASH_COLOR = "rgba(147, 197, 253, 0.5)";
/** Stable empty, so "no section picked" never re-renders the bracket every pass. */
const NO_SECTION: SectionRect[] = [];
/** A one-finger touch that never travels this far is a TAP (the shell's chrome toggle), not a turn
 *  drag — matches `ScoreView.TURN_TAP_SLOP_PX` so the two readers agree on what a tap is. */
const TURN_TAP_SLOP_PX = 10;
/** How long a released turn's smooth settle owns the scroll — `ScoreView.TURN_SETTLE_MS`. */
const TURN_SETTLE_MS = 450;
/** How long after the last resize a rotation is considered finished — `ScoreView.ROTATE_SETTLE_MS`.
 *  iOS reports the settled viewport size late, so the first measurement during a spin can still be
 *  the previous orientation's; the trailing pass re-measures once the churn stops. */
const ROTATE_SETTLE_MS = 280;

/** TEMP DEBUG — mirror the shell's green overlay inputs, same channel `ScoreView` writes. */
const dbg = (patch: Record<string, unknown>): void => {
  const w = window as unknown as { __readerDbg?: Record<string, unknown> };
  w.__readerDbg = { ...(w.__readerDbg ?? {}), ...patch, t: Date.now() };
};

/** Identity of an override set — the re-slice gate compares these (`ScoreView.breakKeyOf`). */
const breakKeyOf = (o: BreakOverrides): string => `${o.added.join(",")}|${o.removed.join(",")}`;

/**
 * The parallel per-page reader. Mounts its own OSMD instance in an offscreen capture host, slices
 * one render per page at that page's unit-width, and stacks the captured SVGs into a scroll
 * container where every page is the same uniform A4 box.
 */
/** The reader grey behind the pages (`.score-immersive .score-wrap` in styles.css, itself taken
 *  from PdfReader). The page-turn layer paints it so it can stand in for the whole reader. */
const SCORE_GROUND = "#525659";

export const PerPageScoreView = forwardRef<PerPageScoreHandle, PerPageScoreViewProps>(
  function PerPageScoreView(
    {
      musicXmlUrl,
      engravingUnits = FROZEN_PAGE_WIDTH_UNITS,
      spreadInLandscape = false,
      onPageInfo,
      onRendered,
      annotation,
      cursorBeat,
      onSeekBeat,
      seekOnTap = false,
      sectionBeats,
    },
    ref,
  ) {
    /**
     * Which way this reader TURNS — the setting the player chose (Settings › page turns), which the
     * PDF reader has always honoured and scores did not. Vertical stacks the pages down the screen
     * and a flick moves down; horizontal lays them across it and a flick moves sideways.
     *
     * Everything downstream is written against "the axis": the layout comes from `pageBoxOrigins`,
     * the flick's snap grid from `pageTurnStops`, and the scroll position and finger travel are read
     * through the accessors below. The settle physics never learns about the axis at all — it works
     * on a list of numbers and a position, which is true either way.
     */
    const turnAxis = useSheetPrefs((st) => st.direction);
    const horizontal = turnAxis === "horizontal";
    /**
     * HOW a turn animates — the same device-local setting the scan reader honours, so a player who
     * asked for a book turn gets one on their engraved parts too rather than only on their scans.
     * Read through a ref by the once-registered touch listeners, like every other live setting here.
     */
    const pageAnim = useReaderPrefs((st) => st.pageAnim);
    const pageAnimRef = useRef(pageAnim);
    pageAnimRef.current = pageAnim;
    /**
     * The turn stops in SCROLL px — measured page (row) tops scaled by the live view.
     *
     * `originsYRef` holds CANONICAL px: the frozen layer is laid out at engraving size and the whole
     * stack put under one `scale(view)`, so every consumer of an origin multiplies by `viewRef`
     * before it can be compared with a scroll offset (see `parkOnPage`, `reportPageInfo`). The
     * settle always did, through `snapStops`; the `book` turn's own slot arithmetic did NOT, and
     * that is one measure disagreeing with another — which is exactly the bug this hoist exists to
     * make impossible. A page is ~2040 canonical px against a ~1000px scrollport, so the turn was
     * asking a finger to drag TWICE the screen to complete an arc, and then judging the release
     * against stops at twice their real spacing: the leaf tracked the thumb to about half its travel
     * and every release fell back. The turn could be dragged back and forth but never finished.
     *
     * Hoisted so `slotOfScroll`, the flip's `offsetOf` and the gesture's settle all read the SAME
     * list, the way `ScoreView` already does.
     */
    const turnStopsAt = useCallback(
      (v: number): number[] => snapStops(originsYRef.current, v),
      [],
    );
    /** The stage a `book` turn is played on — see `reader/pageFlip.ts`. */
    const flipLayerRef = useRef<HTMLDivElement>(null);
    const turnRef = useRef<PageTurn | null>(null);
    if (!turnRef.current) {
      // A SLOT here is a turn stop: one page in the single column, a whole row in a spread. The
      // cards are read out of the DOM rather than tracked, because they are React's to own and the
      // turn only ever needs them for the instant it clones them.
      turnRef.current = createPageTurn(() => {
        const layer = flipLayerRef.current;
        const wrap = wrapRef.current;
        if (!layer || !wrap) return null;
        // In SCROLL px: the scene shifts live rects by `at - offsetOf(slot)`, and `at` is read off
        // the scroll container — see `turnStopsAt`.
        const stops = turnStopsAt(viewRef.current);
        if (!stops.length) return null;
        const cards = [...wrap.querySelectorAll<HTMLElement>(".score-page-card")];
        const spread = spreadActiveRef.current;
        return {
          layer,
          host: wrap,
          axisHorizontal: horizontalRef.current,
          // An open book even on a row holding one page — a lone final leaf is a missing page, not
          // a different layout. See `spineOfSlot`.
          twoUp: spread,
          // Clamped, so a turn asked for past either cover measures a zero-length arc and never
          // arms — the covers are dead ends rather than a special case.
          offsetOf: (slot) => stops[Math.min(Math.max(slot, 0), stops.length - 1)] ?? 0,
          pagesIn: (slot) => {
            if (slot < 0 || slot >= stops.length) return null;
            const inSlot = spread
              ? [cards[slot * 2], cards[slot * 2 + 1]]
              : [cards[slot]];
            const got = inSlot.filter(Boolean);
            return got.length ? got : null;
          },
          // The marks live in ONE overlay beside the pages, not inside them — see `pageMarks.ts`.
          decoratePage: (copy, original) =>
            decoratePageWithMarks(
              copy,
              cards.indexOf(original),
              pageOriginsRef.current,
              layerRef.current,
            ),
        };
      });
    }
    const flip = turnRef.current;
    /** Which turn stop a scroll offset belongs to — the stops are not evenly spaced (a lone final
     *  page makes a shorter last row), so this is a nearest-stop search, not a division. */
    const slotOfScroll = useCallback(
      // `offset` is a SCROLL position, so the stops have to be too — see `turnStopsAt`.
      (offset: number): number => nearestStop(turnStopsAt(viewRef.current), offset),
      [turnStopsAt],
    );
    /** The axis, for the once-registered touch listeners — they must read the latest value without
     *  re-subscribing, exactly as they do for the spread and the pen. */
    const horizontalRef = useRef(horizontal);
    horizontalRef.current = horizontal;
    /** The scroll offset ALONG the turn axis, and how to set it. */
    // These read the REF, not the render value, and are therefore stable. The touch listeners are
    // registered once and the imperative handle is built once, so accessors that closed over the
    // state would freeze at their mount-time axis while the very same handlers read the fresh
    // `horizontalRef` for the gate and the settle — a live flip would half-apply.
    const readScroll = useCallback(
      (w: HTMLElement): number => (horizontalRef.current ? w.scrollLeft : w.scrollTop),
      [],
    );
    const writeScroll = useCallback((w: HTMLElement, v: number): void => {
      if (horizontalRef.current) w.scrollLeft = v;
      else w.scrollTop = v;
    }, []);
    /** A touch's position along the turn axis — what a swipe's distance is measured in. */
    const fingerPos = useCallback(
      (t: Touch): number => (horizontalRef.current ? t.clientX : t.clientY),
      [],
    );

    const baseUnits = engravingUnits;
    // The uniform on-screen page box, in canonical px (the size EVERY page presents at).
    const PAGE_W = frozenPageWidthPx(baseUnits);
    const PAGE_H = PAGE_W * FROZEN_PAGE_ASPECT;
    /** Canonical distance between one page's top and the next — the uniform page pitch. In the
     *  spread this is ALSO the row pitch: a row is exactly one page box tall. */
    /**
     * The step from one page (or spread row) to the next, in canonical px — a SLOT one scrollport
     * long along the turn axis, PdfReader's model. Anything shorter shows the neighbour: the fit
     * CONTAINS a page, so whatever the port has left over — padding, aspect slack, and in a sideways
     * landscape nearly a whole second page — is filled by the next page's edge ("the treble clef of
     * the next page", and landscape reading as two joined pages).
     *
     * Measured against the SCROLLPORT (`clientWidth`/`clientHeight`), not the padding-subtracted
     * fit box: the first attempt used the fit box, which in the common portrait case collapses the
     * slot to the page itself and the peek survives in the padding zone. Floored at page+gap so a
     * port shorter than a page still separates the sheets. Published from `refit` (where the fit is
     * known), guarded so it cannot ping-pong with the re-layout it triggers.
     */
    const [pagePitch, setPagePitch] = useState(PAGE_H + GAP_PX);
    /** Live pitch for the once-registered callbacks (`relayoutOrigins`, the touch listeners). */
    const pagePitchRef = useRef(pagePitch);
    pagePitchRef.current = pagePitch;
    /**
     * The scroller's LEADING padding along the turn axis, in canonical px — the amount the centering
     * lead has to give back (see `pageOrigins`).
     *
     * The slot is measured from the scrollport, but the content it holds starts INSIDE the padding,
     * so half the slot's leftover puts the page one padding past centre. Sideways this is 0 (the
     * wrap zeroes its own left/right padding, so the fit box and the slot are one box); up-down it
     * is `.score-wrap`'s 12px, which is why that axis needs the correction rather than the same
     * zeroing — zeroing would grow `availH`, change the fit, and make the two modes disagree about
     * how BIG the page is, which is the jump this is here to remove.
     */
    const [slotPad, setSlotPad] = useState(0);

    const wrapRef = useRef<HTMLDivElement>(null);
    /**
     * The scrollport ACROSS the turn axis, in on-screen px — what the pages must be centered in.
     *
     * ALONG the axis the slot arithmetic centers each unit (see `pageOrigins`); ACROSS it the stack
     * is centered by the sizer's `auto` margins, which only work on the INLINE axis. Turning
     * sideways makes the cross axis the BLOCK one, where `auto` resolves to 0 and the page hangs
     * from the top of the port with the whole leftover below it. Measured in `refit` (the one place
     * that reads the box) and read back during render for the sizer's top margin.
     */
    const availCrossRef = useRef(0);
    /** The SIZER (scroll footprint), for the pinch's per-frame imperative writes — see the twin
     *  machinery in `ScoreView`: a pinch renders nothing until the fingers lift. */
    const sizerRef = useRef<HTMLDivElement>(null);
    const naturalWRef = useRef(0);
    const naturalHRef = useRef(0);
    /** The SCALED layer (the one carrying the pinch transform, whose pixels ARE the snapshot's
     *  coordinates) — a seek drag measures client points against this rect, not the wrap's. */
    const layerRef = useRef<HTMLDivElement>(null);
    /** The drawn cursor line, so a grab can be hit-tested against its real on-screen rect (the
     *  immersive reader hit-tests OSMD's cursor element the same way). */
    const cursorElRef = useRef<HTMLDivElement>(null);
    /** Offscreen host OSMD engraves each slice into; its SVG is captured, never shown here. */
    const captureHostRef = useRef<HTMLDivElement>(null);
    /**
     * The parsed capture instance, kept ALIVE for the whole mount so an override edit re-slices it
     * without re-parsing (the natural render + parse is the expensive part; a re-slice is only cheap
     * per-page renders). Torn down on unmount / a piece change.
     */
    const captureOsmdRef = useRef<OpenSheetMusicDisplay | null>(null);
    /** The stable facts the re-slice reuses — see `ParsedScore`. Null until the first render lands. */
    const parsedRef = useRef<ParsedScore | null>(null);

    const [pages, setPages] = useState<RenderedPage[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    /**
     * The MERGED per-page snapshot the marks layer resolves + places against — one page per slice,
     * each tagged with its OWN staff space and its boxes remapped into the uniform box
     * (`perPageSnapshot`). Swapped ATOMICALLY with `pages` at the end of a slice pass, so a re-slice
     * never shows marks against a half-built layout. Null before the first slice / when nothing
     * engraved; `MarkOverlay` mounts only once it (and an `annotation`) exist.
     */
    const [snapshot, setSnapshot] = useState<LayoutSnapshot | null>(null);

    // ---- annotation: the pen/finger wiring, mirroring the immersive `ScoreView` ------------
    const penSeen = usePenPresence((s) => s.seen);
    const penMode = usePenPresence((s) => s.penMode);
    const setPenMode = usePenPresence((s) => s.setPenMode);
    /** Latch that a Pencil is present — and ONLY that; it arms no writer. See the twin in
     *  `ScoreView` for why (the raster reader's "the pen writes with the tools closed" rule), and
     *  what the latch still drives: the ✋ read button and the ✐ finger/pen toggle. */
    const notePenSeen = (): void => {
      usePenPresence.getState().note();
    };
    /** The Pencil ON THE GLASS: the sighting, plus handing the writing over so a finger armed as
     *  the writer is demoted. Split from the sighting because a HOVER must never revoke the "Draw
     *  with finger" toggle — see the twin in `ScoreView` and `notePenContact`. */
    const notePenWriting = (): void => {
      notePenContact("pen");
    };
    /** Is a FINGER the navigator right now — a tool armed AND the Pencil is the writer (`penMode`) —
     *  so the finger pans/turns while the pen draws on the (touch-action:none) overlay. A ref: the
     *  once-registered touch listeners must read the latest value without re-subscribing. */
    const navByFingerRef = useRef(false);
    navByFingerRef.current = !!annotation && annotation.tool !== "select" && penMode;
    /** Freeze only when the FINGER IS THE WRITER — `fingerDrawLock`, PdfReader's own predicate.
     *  Pencil-writes/finger-navigates keeps the finger's flick turns; see the twin in `ScoreView`. */
    const toolArmed = !!annotation && annotation.tool !== "select";
    const fingerWrites = fingerDrawLock(toolArmed, penMode);
    const toolArmedRef = useRef(false);
    toolArmedRef.current = fingerWrites;
    /** The RAW armed signal (any tool, whichever pointer is the writer) for the wrap's stylus
     *  scroll guard — with a tool armed the pen is a WRITER wherever it lands, so its native
     *  scroll must die even off the marks overlay. See the twin in `ScoreView`. */
    const annotToolArmedRef = useRef(false);
    annotToolArmedRef.current = toolArmed;
    /** True while a stroke is under THE PEN — the wrap's touch listeners STAND DOWN for its
     *  duration so a resting palm can't scroll the sheet out from under the line (iOS answers that
     *  with a `pointercancel` that snaps the line off). A finger-drawn stroke deliberately does not
     *  raise it, so a second finger can pinch to zoom while "Draw with finger" is on. Set by
     *  `MarkOverlay.onStrokeActiveChange`. */
    const penStrokeActiveRef = useRef(false);
    /** The same signal as a re-rendering STATE — the cursor's page-follow reads it as a dependency so
     *  a page the cursor crossed onto mid-stroke gets scrolled into view the moment the pen lifts (the
     *  ref alone can't, since lifting it triggers no render). Flipped together with the ref below. */
    const [penStrokeActive, setPenStrokeActive] = useState(false);

    // ---- two-page landscape spread (mirrors `ScoreView`) ---------------------------------
    /**
     * Is the device in landscape? Tracked off `matchMedia("(orientation: landscape)")` — the same
     * signal `FullscreenScore` reads — rather than off the container's aspect, so a rotation flips
     * the spread deterministically (the resize that follows only re-measures the box). Seeded at
     * mount and updated on the media query's `change`.
     */
    const [landscape, setLandscape] = useState(
      () => window.matchMedia?.("(orientation: landscape)").matches ?? false,
    );
    useEffect(() => {
      const mq = window.matchMedia?.("(orientation: landscape)");
      if (!mq) return;
      const onChange = (e: MediaQueryListEvent) => setLandscape(e.matches);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    }, []);
    /**
     * The open-book arrangement is live: the user's toggle is on, we are landscape, and there is
     * more than one page to face. A derived value (cheap, and it must change with `landscape`, the
     * prop, and `pages`), mirrored into a ref for the fit/report/turn paths that run outside React's
     * render (they read the ref; the JSX reads the value).
     */
    const spreadActive = spreadInLandscape && landscape && pages.length > 1;
    const spreadActiveRef = useRef(spreadActive);
    spreadActiveRef.current = spreadActive;
    /** Page count, as a ref the count/report paths read — in a spread `originsYRef` holds ROW tops,
     *  so its length is the row count, not the page count the shell's counter shows. */
    const pageCountRef = useRef(0);
    pageCountRef.current = pages.length;

    /**
     * Per-page box TOP-LEFTS for the CURRENT arrangement — the SAME closed form the JSX lays the
     * boxes out with (`pageBoxOrigins`), so the marks layer's `pageOrigins` can never drift from
     * where the pages actually sit. Recomputed when the pages land or the spread flips; the boxes'
     * SIZE is uniform (`PAGE_W×PAGE_H`) either way, only their origins move.
     */
    const pageOrigins = useMemo(
      // The pitch is measured ALONG the current axis (see `pagePitch`), so it is the step between
      // turn units for either arrangement. Each unit is then CENTERED in its slot — the PDF
      // reader's presentation — by a half-of-the-leftover lead-in. The lead is added HERE, to the
      // box origins the render and the marks geometry both consume, and deliberately NOT to the
      // flick stops (`pageTurnStops` computes its own, uncentered grid): a stop is a SLOT start, so
      // landing on it shows the unit centered.
      //
      // BOTH AXES, and they must agree to the pixel: flipping the turn mode is a display change, so
      // the page cannot jump. Up-down used to skip the lead entirely and hang the page from the top
      // of its slot with the whole leftover below it (top 12 / bottom 33 where sideways read 23/22)
      // — the visible shift on every flip. `slotPad` is what keeps the two identical: the scroller's
      // leading padding still insets the content up-down (sideways it is zeroed, see the wrap), so
      // half the slot's leftover would sit the page one padding too far DOWN, exactly the error the
      // sideways fix removed along the other axis.
      () => {
        const raw = pageBoxOrigins(pages.length, spreadActive, PAGE_W, GAP_PX, pagePitch, turnAxis);
        const horiz = turnAxis === "horizontal";
        // A spread's row is two leaves WIDE but still one page TALL, so only the sideways unit grows.
        const unitAlong = horiz ? (spreadActive ? PAGE_W * 2 + GAP_PX : PAGE_W) : PAGE_H;
        const lead = Math.max(0, Math.floor((pagePitch - unitAlong) / 2) - slotPad);
        if (lead <= 0) return raw;
        return raw.map((o) => (horiz ? { x: o.x + lead, y: o.y } : { x: o.x, y: o.y + lead }));
      },
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [pages.length, spreadActive, PAGE_W, PAGE_H, pagePitch, slotPad, horizontal, turnAxis],
    );
    /** The same origins for the once-built page turn, whose reader callback closes over the first
     *  render — a memo read there would be the mount-time arrangement forever. */
    const pageOriginsRef = useRef(pageOrigins);
    pageOriginsRef.current = pageOrigins;
    /**
     * What `MarkOverlay` resolves + places against: the merged snapshot's per-page scales, the
     * arrangement's origins, and the UNIFORM page box (pixel anchors normalise against it, so page-
     * frame ink is independent of the single-vs-spread arrangement). Null until the first slice.
     */
    const geometry: RenderGeometry | null = useMemo(() => {
      if (!snapshot) return null;
      return {
        staffSpacePx: snapshot.staffSpacePx,
        staffSpacePxByPage: snapshot.staffSpacePxByPage,
        pageOrigins,
        pageSizePx: { width: PAGE_W, height: PAGE_H },
      };
    }, [snapshot, pageOrigins, PAGE_W, PAGE_H]);

    /**
     * The live layout, mirrored into a ref for `getMigrationContext`. The imperative handle's deps
     * are `[applyView]`, so a method closing over the `snapshot` state or the `geometry` memo would
     * hand the shell the FIRST slice's layout forever — and migrating ink against a stale layout
     * misplaces every mark. Written during render, exactly as `navByFingerRef` above is.
     */
    const migrationRef = useRef<{ snapshot: LayoutSnapshot; geometry: RenderGeometry } | null>(null);
    migrationRef.current = snapshot && geometry ? { snapshot, geometry } : null;

    /**
     * The playback cursor line, in the scaled layer's own frozen pixels (the overlay rides the same
     * pinch transform, so no per-zoom recompute). Positioned from the merged snapshot's beat-carrying
     * notes + the page's on-screen box origin; null when there is no cursor beat or no note to place
     * it on. `perPageCursor` is the tested geometry; this only adds the origin offset.
     */
    /**
     * The beat the line is being DRAGGED to, or null when no seek drag is in flight. While set it
     * OVERRIDES `cursorBeat` for display, so the line tracks the finger live and the shell's playback
     * beat (which keeps arriving during the drag) can't fight it. Released on pointer up/cancel.
     */
    const [dragBeat, setDragBeat] = useState<number | null>(null);
    const shownBeat = dragBeat ?? cursorBeat ?? null;
    const cursorLine = useMemo(() => {
      if (shownBeat == null || !snapshot) return null;
      const r = cursorRectForBeat(snapshot.notes, snapshot.measures, shownBeat);
      if (!r) return null;
      const o = pageOrigins[r.page] ?? { x: 0, y: 0 };
      return { left: o.x + r.x, top: o.y + r.yTop, height: Math.max(0, r.yBottom - r.yTop), page: r.page };
    }, [shownBeat, snapshot, pageOrigins]);

    /** The picked section's boxes, in the same layer pixels — the yellow trim bracket. */
    const sectionRects: readonly SectionRect[] = useMemo(() => {
      if (!sectionBeats || !snapshot) return NO_SECTION;
      return sectionRectsForBeats(
        snapshot.notes,
        snapshot.measures,
        sectionBeats.from,
        sectionBeats.to,
      );
    }, [sectionBeats?.from, sectionBeats?.to, snapshot]);

    /** The bar the line stands in, in the same layer pixels — the wash drawn under it. */
    const cursorBar = useMemo(() => {
      if (shownBeat == null || !snapshot) return null;
      const r = measureRectForBeat(snapshot.notes, snapshot.measures, shownBeat);
      if (!r) return null;
      const o = pageOrigins[r.page] ?? { x: 0, y: 0 };
      return { left: o.x + r.x, top: o.y + r.y, width: Math.max(0, r.width), height: Math.max(0, r.height) };
    }, [shownBeat, snapshot, pageOrigins]);

    /**
     * Follow the music across pages. When the cursor crosses onto a NEW page during playback, bring
     * that page into view — once per page (keyed on the page index, not the beat), so a single smooth
     * scroll fires per page of music rather than fighting the reader every beat. Never mid-stroke: a
     * pen drawing must not be yanked out from under the hand. Uses the same page→stop→origin mapping
     * as the imperative `scrollToPage`, so a spread scrolls the row, a column the page.
     */
    const cursorPageRef = useRef<number | null>(null);
    useEffect(() => {
      const page = cursorLine?.page ?? null;
      // `cursorPageRef` holds the last page we actually SCROLLED to, so every skip returns WITHOUT
      // recording it — otherwise a page first reached mid-stroke (pen active) would be marked seen
      // and, since a pen lift changes no `cursorLine?.page`, never scrolled to. `penStrokeActive` is
      // a dep precisely so lifting the pen re-runs this and the reader catches up to the current page.
      if (page == null || page === cursorPageRef.current) return;
      if (penStrokeActive) return; // don't yank a page out from under a drawing hand — retry on lift
      if (dragBeat != null) return; // a seek drag owns the view; never scroll under the finger
      const wrap = wrapRef.current;
      const origins = originsYRef.current;
      if (!wrap || origins.length === 0) return;
      cursorPageRef.current = page; // commit only now that a real scroll follows
      const stop = spreadActiveRef.current ? rowOfPage(page) : page;
      const i = Math.max(0, Math.min(origins.length - 1, stop));
      const to = origins[i] * viewRef.current;
      wrap.scrollTo(horizontal ? { left: to, behavior: "smooth" } : { top: to, behavior: "smooth" });
    }, [cursorLine?.page, penStrokeActive, dragBeat]);

    // ---- seek by dragging the cursor line (the immersive reader's gesture) ----------------
    /**
     * The written beat under a CLIENT point, or null off the music. Mirrors `ScoreView.beatAt`: undo
     * the pinch scale against the scaled layer's own rect, find which page BOX the point is in (both
     * axes — in a spread the two leaves share a y-band, so a y-only test always picks the right-hand
     * page and seeks the wrong bar), then ask the tested `beatAtPagePoint` for that page's nearest
     * note. `snapshot` coordinates ARE the scaled layer's pixels, so no other conversion is needed.
     */
    const beatAtClientPoint = useCallback(
      (clientX: number, clientY: number): number | null => {
        const layer = layerRef.current;
        if (!layer || !snapshot) return null;
        const scale = viewRef.current;
        if (!(scale > 0)) return null;
        const r = layer.getBoundingClientRect();
        const lx = (clientX - r.left) / scale;
        const ly = (clientY - r.top) / scale;
        let page = -1;
        for (let i = 0; i < pageOrigins.length; i++) {
          const o = pageOrigins[i];
          if (!o) continue;
          if (lx >= o.x && lx <= o.x + PAGE_W && ly >= o.y && ly <= o.y + PAGE_H) page = i;
        }
        if (page < 0) return null; // in a gap between pages/leaves — not a seek
        const o = pageOrigins[page] ?? { x: 0, y: 0 };
        return beatAtPagePoint(snapshot.notes, snapshot.measures, page, lx - o.x, ly - o.y);
      },
      [snapshot, pageOrigins, PAGE_W, PAGE_H],
    );

    /**
     * The live drag. A ref (not state) so the once-registered touch listeners can read it without
     * re-subscribing, and so `onTouchStart` can stand the nav gestures down for its duration exactly
     * as it does for a pen stroke — otherwise the same finger would pan/turn the sheet while dragging.
     */
    const seekDragRef = useRef<{ pointerId: number; beat: number | null; x: number; y: number } | null>(
      null,
    );
    /** Latched by a drag-drop so the click it generates never reaches the shell's chrome toggle. */
    const suppressClickRef = useRef(false);
    /** Is the pointer within grabbing distance of the drawn line? The immersive reader's ±22/±10 px
     *  slop, in CLIENT px (the line's on-screen rect already includes the pinch scale). */
    const nearCursorLine = (clientX: number, clientY: number): boolean => {
      const el = cursorElRef.current;
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return (
        clientX >= r.left - 22 && clientX <= r.right + 22 && clientY >= r.top - 10 && clientY <= r.bottom + 10
      );
    };

    const onSeekPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
      // Discharge a stale suppression first. `endSeekDrag` latches one expecting a trailing click to
      // consume it — but iOS synthesizes NO click after a touch that actually dragged, so after every
      // real line drag the latch survives and would eat the NEXT tap (the shell's chrome toggle). A
      // genuine drop-click always arrives before the next pointerdown, so clearing here is safe.
      suppressClickRef.current = false;
      if (!onSeekBeat || loading) return;
      if (seekDragRef.current || pinchActiveRef.current || penStrokeActiveRef.current) return;
      // A finger is the NAVIGATOR once the Pencil is the writer — it must pan/turn, never seek.
      if (e.pointerType === "touch" && navByFingerRef.current) return;
      if (!nearCursorLine(e.clientX, e.clientY)) return; // grabs elsewhere still scroll the sheet
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      seekDragRef.current = { pointerId: e.pointerId, beat: null, x: e.clientX, y: e.clientY };
      setDragBeat(shownBeat); // pin the line where it is; moves refine it
    };

    const onSeekPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
      const drag = seekDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      // A finger never holds perfectly still, so require real movement before this counts as a drag —
      // the same slop the turn gesture uses to tell a tap from a swipe. Below it the touch stays a
      // TAP: no seek, no swallowed click, so the shell's chrome toggle still fires.
      if (Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= TURN_TAP_SLOP_PX) return;
      const beat = beatAtClientPoint(e.clientX, e.clientY);
      if (beat == null) return; // dragged off the music — hold the last good position
      drag.beat = beat;
      setDragBeat(beat);
    };

    /** End the drag: seek to where it was dropped, and release the display override so the line goes
     *  back to following playback. Also the pointercancel path (iOS steals a pointer freely), which
     *  must NOT seek — a cancelled gesture is not a choice. */
    const endSeekDrag = (e: ReactPointerEvent<HTMLDivElement>, commit: boolean): void => {
      const drag = seekDragRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      seekDragRef.current = null;
      setDragBeat(null);
      // The drop also fires a click. In the fullscreen shell a click TOGGLES CHROME, so dropping a
      // dragged line would flash the bars — latch it and swallow that one click. ONLY when the drag
      // actually moved (`drag.beat` is set by the first pointermove): a bare TAP inside the grab band
      // pins a drag too, and latching for it would swallow a tap that neither seeks nor toggles the
      // chrome — a dead strip down the sheet wherever the cursor happens to sit.
      if (drag.beat != null) suppressClickRef.current = true;
      if (commit && drag.beat != null) onSeekBeat?.(drag.beat);
    };

    const onSeekClick = (e: ReactMouseEvent<HTMLDivElement>): void => {
      if (suppressClickRef.current) {
        suppressClickRef.current = false;
        e.stopPropagation(); // the click that ends a line drag is not a tap
        return;
      }
      // A plain tap seeks only when the host asks for it (the fullscreen shell does not — taps are
      // its chrome toggle, and seeking there is the line drag above).
      if (!seekOnTap || !onSeekBeat || loading) return;
      const beat = beatAtClientPoint(e.clientX, e.clientY);
      if (beat != null) onSeekBeat(beat);
    };

    // ---- page turns (the SAME editor the immersive reader uses) --------------------------
    /**
     * The user's page-turn edits, held in STATE (not re-read from storage each render) so an edit
     * re-slices through the effect below. Seeded from storage at mount and re-seeded on a piece
     * change (the load effect). Persisted on every change via `saveOverrides`.
     */
    const [overrides, setOverrides] = useState<BreakOverrides>(() => loadOverrides(musicXmlUrl));
    const overridesRef = useRef(overrides);
    overridesRef.current = overrides;
    /** The editor panel's open/closed — the ⤵ button flips it via the imperative handle. */
    const [showBreaks, setShowBreaks] = useState(false);
    /**
     * The layout facts the editor tells its provenance story from — `{ publisher: [], computed:
     * <stable natural turns>, first, last }`. Publisher is `[]` here exactly as in the immersive
     * reader (this reader ignores the engraver's turns — SIZE first, then fill), so the editor's
     * chips only ever read Computed or Yours. Set once, on the first render; stable across edits.
     */
    const [breakContext, setBreakContext] = useState<BreakContext | null>(null);
    /**
     * Which override set the SHOWN pages reflect — the re-slice gate (mirrors
     * `ScoreView.appliedBreaksRef`). Null until the first slice lands, so the re-slice effect can
     * never race the load; equal to the pending key means "already showing this", so a no-op edit
     * (or the mount's own re-seed) does not re-fire.
     */
    const appliedBreakKeyRef = useRef<string | null>(null);
    /** Bumped when the first slice lands, so the re-slice effect looks again at edits made
     *  while it was rendering (see the load effect). */
    const [seededTick, setSeededTick] = useState(0);

    // Transform scale (the pinch), and the scale at which one page fits the reading viewport.
    const [view, setView] = useState(1);
    const viewRef = useRef(1);
    const fitRef = useRef(1);
    /** The user's zoom as a MULTIPLE of page-fit, so a rotation/resize keeps their chosen zoom. */
    const userFactorRef = useRef(1);
    /**
     * The flick snap grid, canonical (pre-scale) tops: one per PAGE in the single column, one per
     * ROW in the spread (the two pages of a row share a top, so a flick turns a whole open book).
     * Recomputed by `relayoutOrigins` whenever the pages land or the arrangement flips.
     */
    const originsYRef = useRef<number[]>([]);
    /** Scroll to apply AFTER React re-sizes the scaled layer (a pinch changes scale + scroll together). */
    const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
    const pinchActiveRef = useRef(false);

    const onPageInfoRef = useRef(onPageInfo);
    onPageInfoRef.current = onPageInfo;
    const onRenderedRef = useRef(onRendered);
    onRenderedRef.current = onRendered;
    const lastPageInfoRef = useRef<{ count: number; current: number; spread: boolean } | null>(null);
    /**
     * The turn axis the pages are currently ARRANGED along, and the page to put back once they have
     * been re-arranged along a new one — see the geometry effect. The latch is scoped to one flip
     * (dropped on the next frame) so a later re-layout for an unrelated reason — a re-slice, a
     * rotation — can never drag the reader back to a page it has since left.
     */
    const axisAppliedRef = useRef(horizontal);
    const axisKeepPageRef = useRef<number | null>(null);
    const axisKeepRafRef = useRef(0);
    /**
     * The same latch for a ROTATION, which rearranges the stops without changing the axis — see
     * the resize observer. Scoped to one resize BURST rather than to one frame: iOS reports the
     * settled viewport late, so the passes that matter arrive over a couple of hundred
     * milliseconds rather than in one commit.
     *
     * Taken at whichever signal of the rotation arrives first, because the two race. The media
     * query's `change` (which flips `spreadActive`) usually lands before the ResizeObserver is
     * delivered, and the geometry pass it triggers ends in `reportPageInfo` — which would have
     * overwritten `lastPageInfoRef` with the page the carried-over offset happens to name, i.e.
     * with the wrong answer, before the observer ever got to ask. So the geometry effect latches
     * for a spread flip and the observer latches for everything else; whoever is second finds it
     * already set and leaves it alone.
     */
    const rotateKeepPageRef = useRef<number | null>(null);
    /** The wrap's box at the last SETTLED fit — what tells a rotation from a keyboard (wrapBox.ts). */
    const fittedBoxRef = useRef<WrapBox | null>(null);
    /** The spread arrangement the pages are currently laid out in — the `axisAppliedRef` of the
     *  rotation, and the thing that tells the geometry pass a rotation is what woke it. */
    const spreadAppliedRef = useRef(spreadActive);

    const applyView = useCallback((scale: number) => {
      const v = clampView(scale, fitRef.current);
      viewRef.current = v;
      setView(v);
    }, []);

    /** `syncTouchAction`, published out of the gesture effect so the imperative fit/grid paths (and
     *  every render) can re-ask it — see its own comment for why the answer has to be standing
     *  before a touch arrives rather than written once one has. */
    const syncTouchActionRef = useRef<(() => void) | null>(null);

    /**
     * Rebuild the flick snap grid for the CURRENT arrangement — row tops in the spread, page tops in
     * the single column. Reads the refs (not the render values) so it can run from the imperative
     * fit/report paths as well as the layout effect. The pitch is read through `pagePitchRef`
     * because it is no longer constant — it tracks the scrollport (see `pagePitch`).
     */
    const relayoutOrigins = useCallback(() => {
      // One stop per TURN UNIT along the axis — derived from the same closed form the boxes are
      // placed with, so the grid can never drift from the layout.
      originsYRef.current = pageTurnStops(
        pageCountRef.current,
        spreadActiveRef.current,
        PAGE_W,
        GAP_PX,
        pagePitchRef.current, // the LIVE slot — this callback is registered once
        horizontalRef.current ? "horizontal" : "vertical",
      );
      // A grid that just appeared (or vanished) is the finger changing hands — see `syncTouchAction`.
      syncTouchActionRef.current?.();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- reads live values through refs
    }, []);

    /** Recompute the reading fit for the current viewport and re-derive the view from it. */
    const refit = useCallback(() => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      const cs = window.getComputedStyle(wrap);
      const padLeft = parseFloat(cs.paddingLeft) || 0;
      const padTop = parseFloat(cs.paddingTop) || 0;
      const availW = wrap.clientWidth - padLeft - (parseFloat(cs.paddingRight) || 0);
      const availH = wrap.clientHeight - padTop - (parseFloat(cs.paddingBottom) || 0);
      // The reading fit, three ways — matching the immersive `ScoreView`:
      //  - SPREAD on (landscape + toggle + >1 page): contain one whole ROW (two page-widths wide),
      //    so the open book fills the glass and a flick turns a row;
      //  - landscape, spread off: fill the WIDTH (page taller than the screen → half-page turns);
      //  - portrait / narrow: contain ONE whole page.
      // The spread decision is `spreadActiveRef` (matchMedia landscape), kept in lock-step with the
      // JSX arrangement; the portrait/landscape split for the non-spread fit still reads the measured
      // box, so a split-screen window fits to its real shape.
      // The width-fill (landscape, no spread) is VERTICAL-ONLY: it makes the page taller than the
      // glass on purpose and leans on a one-finger drag scrolling freely down it. Sideways, the turn
      // gate measures across — the whole-page regime always wins, every drag becomes a turn, and the
      // bottom of the page is stranded. So sideways fits the WHOLE page.
      const landscape = availW > availH && !horizontalRef.current;
      const readFit =
        (spreadActiveRef.current
          ? fitSpreadContain(availW, availH, baseUnits)
          : landscape
            ? fitPageScale(availW, baseUnits)
            : fitPageContain(availW, availH, baseUnits)) ?? fitPageScale(availW, baseUnits);
      if (readFit == null) return;
      fitRef.current = readFit;
      // What the CROSS axis has to give — the sizer's top margin centers the stack in it when the
      // turn axis is sideways (see `availCrossRef`); the inline axis is `margin: 0 auto`'s job.
      availCrossRef.current = horizontalRef.current ? availH : availW;
      // The slot: one SCROLLPORT along the turn axis, in canonical px — see `pagePitch`.
      const port = horizontalRef.current ? wrap.clientWidth : wrap.clientHeight;
      // The floor is the turn UNIT itself: a page (plus a seam), or sideways with the spread on,
      // the whole open book — a slot smaller than its unit would overlap consecutive units.
      const floor =
        horizontalRef.current && spreadActiveRef.current
          ? PAGE_W * 2 + GAP_PX * 2
          : (horizontalRef.current ? PAGE_W : PAGE_H) + GAP_PX;
      const nextPitch = Math.round(Math.max(floor, readFit > 0 ? port / readFit : 0));
      setPagePitch((prev) => (Math.abs(prev - nextPitch) > 0.5 ? nextPitch : prev));
      // The leading padding the centering lead must give back, in the same canonical px the pitch is
      // in — see `slotPad`. Measured rather than assumed, so it is simply 0 on the axis whose padding
      // the wrap zeroes and there is no constant to keep in step with the stylesheet.
      const nextPad = readFit > 0 ? Math.round((horizontalRef.current ? padLeft : padTop) / readFit) : 0;
      setSlotPad((prev) => (prev !== nextPad ? nextPad : prev));
      applyView(readFit * userFactorRef.current);
      // The fit moved, so the turn gate may have — and a fit that lands on the same view number
      // renders nothing to re-ask it (see `syncTouchAction`).
      syncTouchActionRef.current?.();
    }, [applyView, baseUnits]);

    /** Report {count, current} when either changes — the shell's counter + filmstrip highlight. */
    const reportPageInfo = useCallback(() => {
      const cb = onPageInfoRef.current;
      const wrap = wrapRef.current;
      const origins = originsYRef.current; // ROW tops in a spread, PAGE tops in the single column
      const count = pageCountRef.current; // always the PAGE count — what the shell's "x of N" shows
      if (!cb || !wrap || origins.length === 0 || count === 0) return;
      const scale = viewRef.current;
      if (!(scale > 0)) return;
      // Nearest stop to the viewport top — a ROW index in the spread, a PAGE index otherwise.
      let nearest = 0;
      let best = Infinity;
      for (let i = 0; i < origins.length; i++) {
        const d = Math.abs(origins[i] * scale - readScroll(wrap));
        if (d < best - 1e-6) {
          best = d;
          nearest = i;
        }
      }
      // The counter/filmstrip count in PAGES, so a spread's row reports its LEFT leaf as current;
      // the single column's stop already IS the page. The arrangement rides along so the shell can
      // reconstruct the facing leaf — see `onPageInfo`.
      const spread = spreadActiveRef.current;
      const current = spread ? leftPageOfRow(nearest) : nearest;
      const last = lastPageInfoRef.current;
      // `spread` is part of the dedup key: a rotation can flip the arrangement while the reader
      // stays on the same page, and a report suppressed there would strand the strip's highlight
      // in the previous orientation's shape.
      if (last && last.count === count && last.current === current && last.spread === spread) return;
      lastPageInfoRef.current = { count, current, spread };
      cb({ count, current, spread });
    }, []);

    /**
     * Park the reader on `page` along the CURRENT axis, instantly and without animation.
     *
     * The inverse of `reportPageInfo`'s nearest-stop search — same stops, same scale — so a park is
     * a fixed point of the report: land on a page's stop and the very next report names that page
     * again. That is what lets a restore be re-applied across several passes of one flip without
     * the target drifting.
     */
    const parkOnPage = useCallback(
      (page: number) => {
        const wrap = wrapRef.current;
        const origins = originsYRef.current;
        if (!wrap || origins.length === 0) return;
        // Clamp to a real PAGE, then map to its STOP — the row it sits on in a spread (both leaves
        // share a top), the page itself in the single column. Exactly `scrollToPage`'s mapping.
        const p = Math.max(0, Math.min(pageCountRef.current - 1, Math.round(page)));
        const stop = spreadActiveRef.current ? rowOfPage(p) : p;
        const i = Math.max(0, Math.min(origins.length - 1, stop));
        writeScroll(wrap, origins[i] * viewRef.current);
      },
      [writeScroll],
    );

    useImperativeHandle(
      ref,
      () => ({
        scrollToPage(index: number, instant = false) {
          const wrap = wrapRef.current;
          const origins = originsYRef.current;
          if (!wrap || origins.length === 0) return;
          // Clamp to a real PAGE, then map to its STOP: the row it sits on in a spread (both leaves
          // of a row scroll to the same top), the page itself in the single column.
          const page = Math.max(0, Math.min(pageCountRef.current - 1, Math.round(index)));
          const stop = spreadActiveRef.current ? rowOfPage(page) : page;
          const i = Math.max(0, Math.min(origins.length - 1, stop));
          const to = origins[i] * viewRef.current;
          const behavior: ScrollBehavior = instant ? "auto" : "smooth";
          // The REF, not the render value — this handle is built once (see `writeScroll`), so a
          // captured `horizontal` freezes at the axis the reader mounted with. Flip "Page turn"
          // in the ⚙ menu and every jump that comes through here — a filmstrip thumbnail, a
          // bookmark, the Bluetooth pedal — would scroll the wrong axis of a container that no
          // longer overflows that way, i.e. move nothing and read as a dead tap.
          wrap.scrollTo(horizontalRef.current ? { left: to, behavior } : { top: to, behavior });
        },
        toggleZoomAt(clientX: number, clientY: number) {
          const wrap = wrapRef.current;
          const f = fitRef.current;
          if (!wrap || !(f > 0)) return;
          const r = wrap.getBoundingClientRect();
          const focal = { x: clientX - r.left, y: clientY - r.top };
          const zoomedIn = viewRef.current > f * 1.1;
          const target = zoomedIn ? f : clampView(f * 2, f);
          pendingScrollRef.current = scrollForZoom(
            { left: wrap.scrollLeft, top: wrap.scrollTop },
            focal,
            viewRef.current,
            target,
          );
          userFactorRef.current = target / f;
          applyView(target);
        },
        openPageTurns() {
          setShowBreaks(true);
        },
        getMigrationContext() {
          return migrationRef.current;
        },
      }),
      [applyView],
    );

    /**
     * Slice-render every page for a given override set, at each page's own unit-width, into the
     * uniform box — the pipeline's SECOND half, factored out so it runs both on the first load and
     * on every page-turn EDIT (a re-slice) over the same pinned OSMD instance, never re-parsing.
     *
     * Reuses `parsedRef` (the stable natural base + measure list + capacity) and `captureOsmdRef`
     * (the already-loaded score), so a re-slice is only cheap per-page renders — exactly the initial
     * loop, minus the parse. `isCancelled` is the caller's cancel token (unmount, a piece change, or
     * a newer edit superseding this one); it is polled between pages, and every page render sits
     * behind an `await nextFrame()`, so a superseded slice can only bail at a page boundary — never
     * mid-render, which is what keeps two overlapping edits from interleaving on the one instance.
     */
    const sliceIntoPages = useCallback(
      async (ov: BreakOverrides, isCancelled: () => boolean): Promise<void> => {
        const osmd = captureOsmdRef.current;
        const host = captureHostRef.current;
        const parsed = parsedRef.current;
        if (!osmd || !host || !parsed) return;
        const { numbers, printedNumbers, naturalBaseRunning, baseCapacity, firstRunning, adj } = parsed;

        // Slice in the UNIQUE RUNNING basis: the natural base is already running (never round-tripped
        // through printed, which would mis-map a page OSMD starts at a repeated printed number). The
        // stored overrides are the editor's PRINTED numbers, so convert JUST those back to the running
        // number of the first bar carrying each (`runningForPrinted`) before folding them in — a break
        // naming no real bar drops out, exactly as the resolver already drops it. `perPageSizes`/`posOf`
        // then key on the running list. (Same source + precedence the immersive `ScoreView` uses:
        // publisher ignored, natural is the base.)
        const toRunning = (xs: readonly number[]): number[] =>
          xs.map((p) => runningForPrinted(p, numbers, printedNumbers)).filter((n): n is number => n !== undefined);
        const breaks = resolveBreaks({
          publisher: [],
          heuristic: naturalBaseRunning,
          overrides: { added: toRunning(ov.added), removed: toRunning(ov.removed) },
          firstMeasure: firstRunning,
        });
        const sizes = perPageSizes({ breaks, measures: numbers, baseUnits, baseCapacity });
        if (sizes.length === 0) throw new Error("no pages to render");
        dbg({ pp: { n: sizes.length, base: baseUnits, cap: baseCapacity, u: sizes.map((s) => Math.round(s.units)) } });

        // RUNNING measure number → 1-based POSITIONAL index — `drawFrom/UpToMeasureNumber` are
        // positional (they map to Min/MaxMeasureToDrawIndex), NOT measure numbers, so a pickup bar
        // or a numbering gap would slice the wrong measures without this. (`perPageSizes` already
        // handed us running numbers, converted from the editor's printed breaks above.)
        const posOf = (running: number, fallbackFromEnd: boolean): number => {
          const exact = numbers.indexOf(running);
          if (exact >= 0) return exact + 1;
          // No exact match (a break number that names no present measure): take the nearest real
          // measure on the correct side so the slice never runs empty.
          if (fallbackFromEnd) {
            for (let i = numbers.length - 1; i >= 0; i--) if (numbers[i] <= running) return i + 1;
            return 1;
          }
          for (let i = 0; i < numbers.length; i++) if (numbers[i] >= running) return i + 1;
          return numbers.length;
        };

        // One slice-render per page, at that page's unit-width, into the uniform box.
        const captured: RenderedPage[] = [];
        // Each page's engraved boxes, captured from THAT slice's graphic (the marks layer's per-page
        // geometry — `perPageSnapshot`). Built per slice because each is a separate render at its own
        // note size; merged into one snapshot after the loop.
        const sliceBoxes: PageSliceBoxes[] = [];
        for (let i = 0; i < sizes.length; i++) {
          if (isCancelled()) return;
          const pg: PageSize = sizes[i];
          const fromPos = posOf(pg.startMeasure, false) - adj;
          const toPos = posOf(pg.endMeasure, true) - adj;
          osmd.setOptions({ drawFromMeasureNumber: fromPos, drawUpToMeasureNumber: toPos });
          applyPageMargins(osmd); // setOptions re-runs the compact preset, which zeroes them
          osmd.zoom = CANONICAL_SCALE;
          // The units² fit is an APPROXIMATION of OSMD's real line/page breaking, so a
          // borderline-dense page can spill its last system onto a 2nd OSMD page — which would be
          // silently DROPPED (only the first svg is captured). Widen the page (smaller notes → more
          // fits) until it's a single page or we hit the legibility clamp; at MAX we accept the
          // honest clip for a genuinely over-dense page (the rare case — the point is UNDER-filled
          // pages, which never spill).
          let units = pg.units;
          for (let attempt = 0; ; attempt++) {
            host.style.width = `${frozenPageWidthPx(units)}px`;
            osmd.render();
            if (host.querySelectorAll("svg").length <= 1) break;
            if (units >= MAX_ENGRAVING_UNITS || attempt >= 4) break;
            units = Math.min(MAX_ENGRAVING_UNITS, units * 1.15);
          }
          const svg = host.querySelector("svg");
          // Linear in units, so this is exact: scale a units-wide page up to the base-wide box. The
          // SAME factor tags this page's staff space + remaps its boxes in the merge below.
          const innerScale = units > 0 ? baseUnits / units : 1;
          captured.push({ units, innerScale, svgHtml: svg ? svg.outerHTML : "" });
          // Read this slice's engraved geometry straight off the graphic THIS render just produced,
          // before the next page overwrites it. `frozenStaffSpacePx()` is the slice's own (base)
          // px-per-unit; `mergePerPageSnapshot` folds in `innerScale`. `pageOrigins` here is
          // page-local ([0,0]) — the real on-screen origins are the uniform-box grid, applied later.
          const built = buildSnapshot({
            graphic:
              (osmd as unknown as { GraphicSheet?: unknown }).GraphicSheet ??
              (osmd as unknown as { graphic?: unknown }).graphic,
            pxPerUnit: frozenStaffSpacePx(),
            pageOrigins: [{ x: 0, y: 0 }],
            pageSizePx: { width: PAGE_W, height: PAGE_H },
            captureBeats: true, // this reader has no live engraving to place a cursor on
          });
          sliceBoxes.push({ notes: built.snapshot.notes, measures: built.snapshot.measures, innerScale });
          // Yield between renders so N slice-renders stay chunked + cancellable rather than one
          // long blocking burst on a many-page score.
          await nextFrame();
        }
        if (isCancelled()) return;

        // The single merged snapshot the marks layer speaks — per-page staff spaces + remapped boxes.
        const merged = mergePerPageSnapshot(sliceBoxes, frozenStaffSpacePx(), {
          width: PAGE_W,
          height: PAGE_H,
        });

        // Swap the whole page set at once (a re-slice keeps the OLD pages on screen — under the open
        // editor — until the new ones are ready, so an edit never flashes to blank). A provisional
        // single-column grid so nothing reads empty origins before commit; the geometry effect below
        // recomputes it for the LIVE arrangement (rows vs column) once `pages`/`pageCountRef` land.
        // Snapshot goes in the SAME commit so a mark is never resolved against a stale/half layout.
        originsYRef.current = pageTurnStops(
          captured.length,
          false, // provisional: no spread until the layout effect below reads the live arrangement
          PAGE_W,
          GAP_PX,
          pagePitchRef.current,
          horizontalRef.current ? "horizontal" : "vertical",
        );
        setSnapshot(merged);
        setPages(captured);
        setLoading(false);
      },
      // PAGE_W/PAGE_H/pagePitch/baseUnits are all derived from `engravingUnits`, constant per mount
      // (a size change REMOUNTS this reader — the shell keys on it).
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [baseUnits],
    );

    // ---- parse ONCE (+ the whole-score natural render), then the first slice ----------------
    // Split from the slice loop above so a page-turn edit re-slices without paying the parse again.
    useEffect(() => {
      let cancelled = false;
      const host = captureHostRef.current;
      if (!host) return;
      setLoading(true);
      setError(null);
      setPages([]);
      setSnapshot(null);
      originsYRef.current = [];
      lastPageInfoRef.current = null;
      // A new page set is a new document as far as the stops are concerned, so a rotation latch
      // that never got its settled pass must not survive into it and drag the reader somewhere.
      rotateKeepPageRef.current = null;
      parsedRef.current = null;
      appliedBreakKeyRef.current = null; // synchronous, BEFORE the re-slice effect can read it
      // Re-seed the user's turns for THIS piece (a new URL drops the old piece's edits). Reading
      // storage here — not only in the useState initializer — is what makes a piece change without
      // a remount start from the new piece's saved turns. Equal-value on a fresh mount (the gate
      // above is null, so the re-slice effect it triggers early-returns — no double slice).
      const seeded = loadOverrides(musicXmlUrl);
      overridesRef.current = seeded;
      setOverrides(seeded);
      setShowBreaks(false);
      setBreakContext(null);

      const osmd = new OpenSheetMusicDisplay(host, {
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
      });
      captureOsmdRef.current = osmd;

      void (async () => {
        try {
          const xml = await loadMusicXml(musicXmlUrl);
          if (cancelled) return;
          prepareFrozen(osmd);
          try {
            await osmd.load(xml);
          } catch (err) {
            // Not a score OSMD can read: drop it from both cache tiers (see ScoreView) so the
            // next open re-fetches instead of failing from disk forever.
            evictMusicXml(musicXmlUrl);
            throw err;
          }
          if (cancelled) return;

          // Whole-score natural render at the BASE size — reads OSMD's own page turns and the
          // page-0 capacity the per-page fit scales from. Drawing everything is one O(score) frame
          // (the honest cost of learning the natural layout); the per-page slices are each cheap.
          host.style.width = `${PAGE_W}px`;
          osmd.setOptions({ drawFromMeasureNumber: 1, drawUpToMeasureNumber: Number.MAX_SAFE_INTEGER });
          applyPageMargins(osmd);
          osmd.zoom = CANONICAL_SCALE;
          osmd.render();
          if (cancelled) return;

          const facts = readSheetFacts((osmd as unknown as { Sheet?: unknown }).Sheet);
          // Two parallel lists in document order. `numbers` is OSMD's RUNNING count — unique, so it
          // stays the slice key `posOf`/`perPageSizes` use. `printedNumbers` is what OSMD engraves
          // (`printedNumber.ts`): the editor's currency and the basis `naturalBasePrinted` is in.
          // They differ only for editions with a pickup/offset/split-bar numbering.
          const numbers = facts.measures.map((m) => m.number);
          const printedNumbers = facts.measures.map((m) => m.printed ?? m.number);
          if (numbers.length === 0) throw new Error("no measures to render");
          const built = buildSnapshot({
            graphic:
              (osmd as unknown as { GraphicSheet?: unknown }).GraphicSheet ??
              (osmd as unknown as { graphic?: unknown }).graphic,
            pxPerUnit: frozenStaffSpacePx(),
            pageOrigins: [], // origins are irrelevant to naturalPageBreaks (it reads page + measure)
            pageSizePx: { width: PAGE_W, height: PAGE_H },
          });
          // OSMD's own page turns, read HERE, from the un-sliced render — the stable base every
          // later edit resolves against (pinned in `parsedRef`, never re-read from a sliced render).
          // TWO projections of the SAME page starts: PRINTED for the editor's provenance, RUNNING
          // for slicing. Slicing must NOT come from the printed base mapped back through
          // `runningForPrinted` — that first-match round-trip collapses a page that OSMD starts at a
          // LATER occurrence of a repeated printed number (split bars, a two-movement part numbered
          // 1..30 twice) onto the earlier bar. The running page starts are already unique here.
          const naturalBasePrinted = naturalPageBreaks(built.snapshot.measures);
          const naturalBaseRunning = naturalPageBreaks(built.snapshot.measures, (m) => m.measure);
          // Range shown/typed in the editor → PRINTED, matching `naturalBasePrinted` and the
          // engraving; the slice pipeline resolves against the RUNNING first.
          const first = printedNumbers[0];
          const firstRunning = numbers[0];
          const last = printedNumbers[printedNumbers.length - 1];
          const baseCapacity = built.measuresOnFirstPage;
          // OSMD normally maps `drawFrom/UpToMeasureNumber` to index = number − 1, which `posOf`'s
          // +1 cancels. BUT when the first bar is a pickup (`ImplicitMeasure`), OSMD's render drops
          // that −1 and uses the raw number — so on those scores the +1 must be removed or every
          // slice shifts a measure (wrong/duplicated bars at every seam). Pickups are ubiquitous in
          // this repertoire, so detect it once and adjust.
          const implicit = Boolean(
            (osmd as unknown as { Sheet?: { SourceMeasures?: Array<{ ImplicitMeasure?: boolean }> } })
              .Sheet?.SourceMeasures?.[0]?.ImplicitMeasure,
          );
          parsedRef.current = {
            numbers,
            printedNumbers,
            naturalBasePrinted,
            naturalBaseRunning,
            baseCapacity,
            first,
            firstRunning,
            last,
            adj: implicit ? 1 : 0,
          };
          // The editor's provenance context — publisher `[]` (this reader ignores engraver turns),
          // computed = the stable natural base, in PRINTED numbers. Stable across edits, set once.
          setBreakContext({ publisher: [], computed: naturalBasePrinted, first, last });

          // First slice, at the seeded turns. `appliedBreakKeyRef` records it so the re-slice effect
          // fires only on a genuine LATER change, never for this initial set (see its gate).
          await sliceIntoPages(seeded, () => cancelled);
          if (cancelled) return;
          appliedBreakKeyRef.current = breakKeyOf(seeded);
          // The editor is live while that slice renders (the shell opens it at mount on the
          // save-time review, and its ⚙ row is never gated on the cover), and an edit made then
          // is saved but reaches the re-slice effect while its gate is still null — so it was
          // dropped, and the pages stayed at the seeded turns until the NEXT edit applied both.
          // Nothing re-runs that effect on its own once the gate is set (its inputs have not
          // changed), so this does: it compares the applied key against the current one and
          // slices only if they differ — a no-op for every load with no edit in it.
          setSeededTick((t) => t + 1);
        } catch (err) {
          if (!cancelled) {
            setError(err instanceof Error ? err.message : String(err));
            setLoading(false);
            // Collapse the shell's page counter + filmstrip (both gate on count > 1) so they don't
            // keep showing the previous reader's stale pages behind the error.
            onPageInfoRef.current?.({ count: 0, current: 0, spread: false });
          }
        }
      })();

      return () => {
        cancelled = true;
        parsedRef.current = null;
        captureOsmdRef.current = null;
        try {
          osmd.clear();
        } catch {
          /* teardown races the render — harmless */
        }
      };
      // eslint-disable-next-line react-hooks/exhaustive-deps -- PAGE_W/PAGE_H/pagePitch derive from
      // baseUnits, which is engravingUnits; a size change REMOUNTS this reader (the shell keys on it).
    }, [musicXmlUrl, baseUnits]);

    /**
     * Re-slice when the user EDITS the page turns.
     *
     * Gated on `appliedBreakKeyRef` (set by the first slice) so it can never race the load, and it
     * compares KEYS not object identity because an edit hands a fresh overrides object. Reuses the
     * pinned OSMD/parse — only the per-page sizes and their slice-renders change; the natural base
     * is untouched. Its own cancel token supersedes an in-flight re-slice if the user edits again.
     * `seededTick` re-runs it once the first slice has landed, for an edit made during that slice.
     */
    const breakKey = breakKeyOf(overrides);
    useEffect(() => {
      if (appliedBreakKeyRef.current === null || appliedBreakKeyRef.current === breakKey) return;
      if (!parsedRef.current || !captureOsmdRef.current) return;
      let cancelled = false;
      void (async () => {
        try {
          await sliceIntoPages(overridesRef.current, () => cancelled);
          if (cancelled) return;
          appliedBreakKeyRef.current = breakKey;
        } catch (err) {
          if (!cancelled) setError(err instanceof Error ? err.message : String(err));
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [breakKey, sliceIntoPages, seededTick]);

    // Geometry pass: after the pages land OR the spread arrangement flips (the ⧉ toggle / a
    // rotation / going from one page to many) — rebuild the snap grid for the live arrangement,
    // re-fit to it, and re-report. A LAYOUT effect so it runs after React commits the new box
    // positions and before paint. No re-slice: the captured SVGs are identical in either
    // arrangement, only their tops and the fit scale change.
    useLayoutEffect(() => {
      if (pages.length === 0) return;
      /**
       * KEEP THE READER'S PAGE ACROSS A TURN-AXIS FLIP.
       *
       * The two arrangements scroll on DIFFERENT axes, so no offset carries over: turning sideways
       * leaves `scrollLeft` at the 0 it has sat at all along, while the vertical offset is clamped
       * away with the overflow it belonged to. The reader was therefore thrown to the front of the
       * score for changing a display setting. The PAGE INDEX is the one quantity both arrangements
       * agree on, so latch it — from the last report, taken before this pass re-measures anything —
       * and put the reader back on it once the new arrangement is laid out.
       */
      if (axisAppliedRef.current !== horizontal) {
        axisAppliedRef.current = horizontal;
        axisKeepPageRef.current = lastPageInfoRef.current?.current ?? null;
      }
      // …and the same, once, for the OPEN-BOOK arrangement, which a rotation flips. Read here,
      // at the top of the pass, for exactly the reason the axis latch is: below this line the
      // stops are rebuilt and re-reported, and the reported page would be whatever the stale
      // offset resolves to under the new arrangement. `rotateKeepPageRef` is dropped by the
      // resize observer, not here — the rotation is still in progress.
      if (spreadAppliedRef.current !== spreadActive) {
        spreadAppliedRef.current = spreadActive;
        rotateKeepPageRef.current ??= lastPageInfoRef.current?.current ?? null;
      }
      relayoutOrigins();
      refit();
      // Re-applied on EVERY pass the flip triggers, not only the first: `refit` publishes a new
      // slot for the new axis, and that re-runs this effect with MOVED stops — parking against the
      // pass before would strand the reader between pages. Safe to repeat because the park is a
      // fixed point of the report (see `parkOnPage`), and bounded because the latch is dropped on
      // the next frame, by which time every synchronous pass of this flip has run.
      if (axisKeepPageRef.current != null) {
        parkOnPage(axisKeepPageRef.current);
        cancelAnimationFrame(axisKeepRafRef.current);
        axisKeepRafRef.current = requestAnimationFrame(() => {
          axisKeepPageRef.current = null;
        });
      } else if (rotateKeepPageRef.current != null) {
        // A ROTATION rearranges the stops for the same reason a flip does — `refit` publishes a
        // new slot for the new viewport, and `spreadActive` flips with the orientation — but it
        // keeps the axis, so the browser carries the old offset over as a raw pixel count and it
        // simply names a different page in the new arrangement. Same latch, same fixed point; the
        // resize observer owns taking it and dropping it, because a rotation's passes arrive over
        // a couple of hundred milliseconds rather than in one commit.
        parkOnPage(rotateKeepPageRef.current);
      }
      reportPageInfo();
      // `horizontal` is a dep for the same reason `spreadActive` is: flipping the turn axis is a
      // rearrangement, so the snap grid and the fit must be rebuilt for it. `pagePitch` is a dep
      // because `refit` PUBLISHES it: the first pass computes the slot, this effect re-runs, and
      // `relayoutOrigins` rebuilds the flick stops at the published pitch — without it the stops
      // stay at the mount-time pitch while the boxes move to the new one, and every snap lands
      // off a page (the bug the first slot attempt shipped).
    }, [pages, spreadActive, horizontal, pagePitch, relayoutOrigins, refit, reportPageInfo, parkOnPage]);

    // Never let the axis latch's release outlive the reader.
    useEffect(() => () => cancelAnimationFrame(axisKeepRafRef.current), []);

    // Thumbnails pass: only a NEW page set (a load or a re-slice) changes the SVGs, so only that
    // rebuilds the shell's filmstrip. A spread flip must NOT fire this — the SVGs are unchanged, and
    // re-serializing them on every rotation would thrash the filmstrip for nothing.
    useLayoutEffect(() => {
      if (pages.length === 0) return;
      onRenderedRef.current?.();
    }, [pages]);

    // Fit before the FIRST paint so the layer never flashes at scale 1 (a 2000px page in a 390px
    // container) for a frame.
    useLayoutEffect(() => {
      refit();
      // eslint-disable-next-line react-hooks/exhaustive-deps -- mount only; the observer drives the rest
    }, []);

    // Re-fit on a container size change (rotation, split-screen). Pure transform — the pages are
    // already captured, so this only re-scales; a re-report keeps the page counter honest. The
    // thumbnails are NOT rebuilt (the page SVGs never change on resize), so `onRendered` stays out.
    //
    // …AND KEEP THE READER'S PAGE, which a bare re-fit does not. Every stop this reader has moves
    // when the viewport does: `refit` publishes a new `pagePitch` (one scrollport in canonical px)
    // and a rotation also flips `spreadActive`, so the stops are re-derived at a new spacing under
    // a new scale. WebKit has no scroll anchoring — it carries the offset across as a raw pixel
    // count, clamped and nothing more — so that number then names whichever stop it happens to
    // land nearest in the new arrangement, and the reader was thrown several pages away from the
    // music the player was in the middle of. The PAGE INDEX is the one quantity both orientations
    // agree on, so it is latched before anything re-measures and re-applied on every pass of the
    // burst; the immersive `ScoreView` solves the same problem the same way.
    useEffect(() => {
      const wrap = wrapRef.current;
      if (!wrap || typeof ResizeObserver === "undefined") return;
      let raf = 0;
      let settle = 0;
      // `settled` = the churn has stopped, so this pass measured the NEW orientation and the latch
      // can be released. The rAF pass is not settled: it exists to keep the fit responsive during
      // the spin, off metrics that on iOS may still be the previous orientation's.
      const pass = (settled: boolean): void => {
        refit();
        // Park here as well as in the geometry effect: a resize that leaves the slot unchanged
        // publishes no new `pagePitch`, so that effect never re-runs — but the fit SCALE moved
        // underneath the same canonical origins, which is enough on its own to strand the reader
        // between two pages.
        //
        // …but only if the wrap's box actually moved. The visualViewport backup fires for the
        // software keyboard too, whose rise leaves this box alone; parking then threw the sheet
        // to the nearest stop under the player's finger as they began a text note (wrapBox.ts).
        // On a real rotation iOS can hand the rAF pass the OLD box; the settled pass sees the new
        // one and parks then, which is the pass whose metrics were trustworthy all along.
        const box = { width: wrap.clientWidth, height: wrap.clientHeight };
        const rotated = wrapBoxMoved(fittedBoxRef.current, box);
        if (rotated && rotateKeepPageRef.current != null) parkOnPage(rotateKeepPageRef.current);
        if (settled) {
          rotateKeepPageRef.current = null;
          fittedBoxRef.current = box;
        }
        reportPageInfo();
      };
      const schedule = (): void => {
        // LATCH THE PAGE FIRST, before any code path re-measures — `lastPageInfoRef` still holds
        // the page the reader was actually on. Once per burst (`== null`): a rotation fires this
        // repeatedly, and by the second call the rAF pass has already re-fitted, so re-latching
        // would capture exactly the corrupt reading this exists to avoid.
        if (rotateKeepPageRef.current == null) {
          rotateKeepPageRef.current = lastPageInfoRef.current?.current ?? null;
        }
        cancelAnimationFrame(raf);
        window.clearTimeout(settle);
        raf = requestAnimationFrame(() => pass(false));
        settle = window.setTimeout(() => pass(true), ROTATE_SETTLE_MS);
      };
      const ro = new ResizeObserver(schedule);
      ro.observe(wrap);
      // BACKUP TRIGGERS. On iOS WKWebView the wrap's box updates a beat after the viewport turns,
      // so a ResizeObserver on it can fire with stale metrics or miss the rotation altogether.
      // `orientationchange` and `visualViewport`'s own `resize` are the reliable "the device
      // actually rotated" signals; they only decide WHEN — the fit still measures the wrap.
      const vv = window.visualViewport;
      window.addEventListener("orientationchange", schedule);
      vv?.addEventListener("resize", schedule);
      return () => {
        cancelAnimationFrame(raf);
        window.clearTimeout(settle);
        rotateKeepPageRef.current = null; // a burst that never settled must not leak into the next
        ro.disconnect();
        window.removeEventListener("orientationchange", schedule);
        vv?.removeEventListener("resize", schedule);
      };
    }, [refit, reportPageInfo, parkOnPage]);

    // Apply a pinch's scroll compensation only AFTER React re-sized the scaled layer.
    useLayoutEffect(() => {
      const wrap = wrapRef.current;
      const pending = pendingScrollRef.current;
      if (!wrap || !pending) return;
      pendingScrollRef.current = null;
      wrap.scrollLeft = pending.left;
      wrap.scrollTop = pending.top;
      wrap.scrollLeft = pending.left;
    }, [view]);

    // ---- pinch-zoom + one-finger flick page-turn (the shared pure physics) -----------------
    useEffect(() => {
      const wrap = wrapRef.current;
      if (!wrap) return;
      let startDist = 0;
      let startView = 1;
      // The pinch tracks its MIDPOINT — zoom about wherever the fingers are, pan by their travel.
      let pinchRect = { left: 0, top: 0 };
      let prevMid = { x: 0, y: 0 };
      let latestMid = { x: 0, y: 0 };
      let turning = false;
      let turnHalf = false;
      let turnStart = { y: 0, top: 0, moved: false };
      /** Where a NO-PEEK swipe would have dragged the sheet to. `book` and `instant` leave the
       *  container alone, so the settle has no scroller to read its distance back off — this is it. */
      let turnVirtual = 0;
      let turnSamples: {
        prev: { pos: number; t: number } | null;
        last: { pos: number; t: number } | null;
      } = { prev: null, last: null };
      // Where a live settle is heading, so consecutive flicks compose into consecutive turns
      // (mid-animation the offset rounds back to the start page) — `ScoreView`'s proven fix.
      let settleTarget: number | null = null;
      let settleClear = 0;
      let raf = 0;
      let latestDist = 0;
      // One-finger hand-driven PAN state — live only while `navByFingerRef` is true (a Pencil owns
      // drawing, so the finger navigates the zoomed page the browser can no longer scroll for us).
      let panning = false;
      let panStart = { x: 0, y: 0, left: 0, top: 0 };
      /** The turn unit the current pan/pinch began on — see `clampToUnit`. */
      let gestureUnit = 0;

      const dist = (a: Touch, b: Touch) =>
        Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      /**
       * The touches that count as FINGERS — dropping the Apple Pencil (`touchType: "stylus"`), so a
       * pen drawing a line does not read as a one-finger turn and a pen-plus-palm does not read as a
       * pinch. Filtered ONLY while a tool is ARMED, when the pen is a writer: in read mode the
       * Pencil is a hand holding a pointer and navigates exactly like a finger — PdfReader's rule —
       * so its swipes go through the same claimed (and, zoomed, unit-clamped) gestures instead of
       * the native scroll, where a zoomed pen swipe free-scrolled across page boundaries.
       */
      const fingers = (list: TouchList): Touch[] => {
        const filter = annotToolArmedRef.current;
        const out: Touch[] = [];
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          if (!filter || (t as unknown as { touchType?: string }).touchType !== "stylus") out.push(t);
        }
        return out;
      };
      /** Measured page-top snap stops at the CURRENT scale — recomputed per gesture so a resize
       *  reflow can never leave the turn on stale offsets. */
      const turnStops = (): number[] => turnStopsAt(viewRef.current);
      /** Clamp a ZOOMED scroll position to the turn unit it is on — see the twin in `ScoreView`
       *  (`pdfZoom.clampTranslation`'s analog): a zoomed pan may roam its unit's slot but never
       *  reveal the next one. The last unit runs to the content's end. */
      const clampToUnit = (
        pos: number,
        v: number,
        viewportPx: number,
        maxScroll: number,
        /** The unit LATCHED at gesture start — never re-derived from `pos`; deriving from the raw
         *  candidate made the clamp teleport a full viewport at a stop boundary. See the twin in
         *  `ScoreView`. */
        unit: number,
      ): number => {
        const stops = turnStopsAt(v);
        if (stops.length < 2) return Math.min(Math.max(pos, 0), Math.max(0, maxScroll));
        const k = Math.min(Math.max(unit, 0), stops.length - 1);
        const lo = stops[k];
        const hi = Math.max(lo, (k + 1 < stops.length ? stops[k + 1] : maxScroll + viewportPx) - viewportPx);
        return Math.min(Math.max(pos, lo), hi);
      };
      /** Which unit the viewport is on RIGHT NOW — read from the real scroll position at gesture
       *  start, with a 1px epsilon for fractional stops. */
      const unitIndexAt = (pos: number, v: number): number => {
        const stops = turnStopsAt(v);
        let k = 0;
        for (let i = 0; i < stops.length; i++) {
          if (stops[i] <= pos + 1) k = i;
          else break;
        }
        return k;
      };
      /** Is the ZOOMED-pan regime in force — past the fit floor's tolerance? (This reader is
       *  always the immersive one; there is no inline/live-stage mount to exempt.) */
      const zoomedPanActive = (v: number): boolean => v > fitRef.current * (1 + AT_FIT_TOLERANCE);

      /**
       * Does the HAND own a one-finger touch here, whatever it turns out to be — a turn, a zoomed
       * pan, a pen-mode navigation swipe? The same three claims `onTouchStart` makes, asked of the
       * reader's state instead of a touch, so the answer is known BEFORE a finger lands.
       */
      const handOwnsFinger = (): boolean => {
        if (navByFingerRef.current) return true;
        if (zoomedPanActive(viewRef.current)) return true;
        return turnGestureActive({
          view: viewRef.current,
          fit: fitRef.current,
          stops: turnStops(),
          viewportPx: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
        });
      };
      /**
       * Hand the scroller to the browser, or take it away — BETWEEN gestures, not during one.
       *
       * WebKit resolves `touch-action` when a touch STARTS (`.score-wrap.marking` in styles.css says
       * so, and `PdfReader` freezes its scroller declaratively for exactly this reason). The `none`
       * these handlers write in `onTouchStart` is therefore already too late for the gesture it is
       * written in: the browser decided at touch-down — when the previous gesture's `""` was still
       * standing — that this wrap scrolls, and it will do so the moment the main thread is late
       * answering the first `touchmove` (the only thing holding it off is `preventDefault`).
       *
       * SPAMMING `book` TURNS IS EXACTLY THAT RACE. A book turn clones whole engraved pages on the
       * main thread to build its leaf, and tears the scene down on the next touch — so when turns
       * come back to back, one flick's first move lands a frame late, WebKit's scrolling thread has
       * already taken the touch, and the sheet FREE-SCROLLS under a leaf that is turning on top of
       * it. The release then commits its page, and the native momentum carries the reader off it
       * again. `slide` hides the same bug (a stolen drag looks like the drag it replaced, and the
       * settle repairs the position at release); `book` and `instant`, which must not move the sheet
       * at all, show it plainly.
       *
       * So the wrap is `touch-action: none` from the moment the hand owns the finger — before any
       * touch — and only genuinely un-claimed states (pinched out below the fit, no measured grid
       * yet) hand the scroll back. Written as `""` rather than `"auto"` so `.score-wrap.marking`
       * still applies when a writer is armed.
       */
      const syncTouchAction = (): void => {
        wrap.style.touchAction = handOwnsFinger() ? "none" : "";
      };
      syncTouchActionRef.current = syncTouchAction;
      syncTouchAction();

      // One pinch frame, all IMPERATIVE — see `ScoreView`'s twin for the full rationale. React
      // rendered per pinch frame re-placed every page box and mark at the display rate (the lag
      // and "shaking"); the slices never change during a zoom, so nothing needs React until the
      // fingers lift. Sizer BEFORE scroll, so the browser cannot clamp against the old size.
      const applyPinch = () => {
        raf = 0;
        if (!pinchActiveRef.current || startDist <= 0) return;
        const before = viewRef.current;
        const wish = (startView * latestDist) / startDist;
        const target = clampView(wish, fitRef.current);
        const zoomed = scrollForZoom(
          { left: wrap.scrollLeft, top: wrap.scrollTop },
          latestMid,
          before,
          target,
        );
        // Pressed against the fit floor the scale is dead and the pinch is a pure two-finger
        // PAN — in the whole-page snap regime that pan dragged the sheet off its slot until the
        // release settle hauled it back. Suppress the midpoint-travel pan there; the half-page
        // regime and any zoomed-in view keep it. See the twin in `ScoreView`.
        let dx = latestMid.x - prevMid.x;
        let dy = latestMid.y - prevMid.y;
        if (wish < target) {
          const floorArgs = {
            view: target,
            fit: fitRef.current,
            stops: turnStops(),
            viewportPx: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
          };
          if (turnSnapActive(floorArgs)) {
            dx = 0;
            dy = 0;
          }
        }
        let left = zoomed.left - dx;
        let top = zoomed.top - dy;
        // Zoomed past fit the pinch, too, may never carry the sheet onto the next unit — see
        // the twin in `ScoreView`. Analytic max-scroll: the sizer is resized THIS frame, so the
        // DOM's scrollWidth still holds the old footprint.
        if (zoomedPanActive(target)) {
          if (horizontalRef.current) {
            left = clampToUnit(
              left,
              target,
              wrap.clientWidth,
              Math.max(0, naturalWRef.current * target - wrap.clientWidth),
              gestureUnit,
            );
          } else {
            top = clampToUnit(
              top,
              target,
              wrap.clientHeight,
              Math.max(0, naturalHRef.current * target - wrap.clientHeight),
              gestureUnit,
            );
          }
        }
        prevMid = latestMid;
        viewRef.current = target;
        const sizer = sizerRef.current;
        const layer = layerRef.current;
        if (sizer && layer) {
          sizer.style.width = `${naturalWRef.current * target}px`;
          sizer.style.height = `${naturalHRef.current * target}px`;
          layer.style.transform = `scale(${target})`;
        }
        wrap.scrollLeft = left;
        wrap.scrollTop = top;
      };

      const onTouchStart = (e: TouchEvent) => {
        // A stroke is under THE PEN — do not let a concurrent finger/palm start a pan, pinch or
        // turn, any of which scrolls the sheet and cancels the line. Cleared the instant it ends.
        // A FINGER-drawn stroke does not raise this: there a second touch is a pinch, and the
        // overlay has already abandoned the stroke (see `secondFingerNavigates`). The one-finger
        // branches below stay unreachable while the finger writes — they need `!toolArmedRef`.
        if (penStrokeActiveRef.current) return;
        const f = fingers(e.touches);
        if (f.length === 2) {
          const d = dist(f[0], f[1]);
          if (d <= 0) return;
          // A SECOND finger outranks a pinned line drag — this is a pinch, not a seek. (pointerdown
          // precedes touchstart, and the cursor line is drawn from the first beat onward, so a pinch
          // whose first finger happens to land near the line would otherwise arrive here already
          // "dragging" and lose its zoom.) Clear the display override TOO: `endSeekDrag` early-returns
          // once the ref is null, so nothing else would ever release `dragBeat` — the line would
          // freeze and the page-follow stay disabled for the rest of the mount.
          seekDragRef.current = null;
          setDragBeat(null);
          turning = false; // a second finger promotes a nascent turn into a pinch…
          panning = false; // …and a hand-driven pan too
          startDist = d;
          startView = viewRef.current;
          latestDist = d;
          gestureUnit = unitIndexAt(readScroll(wrap), viewRef.current);
          pinchActiveRef.current = true;
          const r = wrap.getBoundingClientRect();
          pinchRect = { left: r.left, top: r.top }; // the wrap does not move during a pinch
          latestMid = {
            x: (f[0].clientX + f[1].clientX) / 2 - pinchRect.left,
            y: (f[0].clientY + f[1].clientY) / 2 - pinchRect.top,
          };
          prevMid = latestMid;
          wrap.style.touchAction = "none";
          return;
        }
        if (f.length !== 1) return;
        // SELF-HEAL for a dropped pinch end — see the twin in `ScoreView`: commit the scale the
        // imperative frames left in the DOM so state, refs and styles agree, then proceed.
        if (pinchActiveRef.current) {
          pinchActiveRef.current = false;
          setView(viewRef.current);
        }
        const gateArgs = {
          view: viewRef.current,
          fit: fitRef.current,
          stops: turnStops(),
          // The viewport ALONG the turn axis: how far one turn has to carry the sheet.
          viewportPx: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
        };
        const paged = turnSnapActive(gateArgs);
        const half = turnHalfPageActive(gateArgs);
        dbg({
          ppgate: {
            v: +viewRef.current.toFixed(4),
            f: +fitRef.current.toFixed(4),
            n: gateArgs.stops.length,
            pitch: gateArgs.stops.length > 1 ? Math.round(gateArgs.stops[1] - gateArgs.stops[0]) : -1,
            vh: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
            paged,
            half,
          },
        });
        // At the reading fit a one-finger swipe TURNS pages (hand-driven, so a native flick's
        // momentum can't fight the settle) — whether or not a Pencil owns drawing, the finger
        // navigates while the pen writes on the overlay. Checked BEFORE the pen-mode pan.
        // A pinned line drag owns this ONE finger: turning would scroll the music out from under it
        // and land the seek on a bar the user never aimed at. (A second finger cancels the drag
        // above, so this only stands down the genuine one-finger drag.)
        if (!seekDragRef.current && !toolArmedRef.current && (paged || half)) {
          turnHalf = half;
          if (settleTarget != null) {
            writeScroll(wrap, settleTarget); // finish an in-flight settle before measuring
            settleTarget = null;
          }
          turning = true;
          turnStart = { y: fingerPos(f[0]), top: readScroll(wrap), moved: false };
          turnVirtual = turnStart.top;
          // A turn still playing is over the moment a new one begins: its scroll was committed when
          // the finger lifted, so dropping the layer leaves the reader where that turn reached and
          // this swipe measures from there. That is what makes rapid flicks compose.
          flip.clear();
          turnSamples = { prev: null, last: { pos: readScroll(wrap), t: performance.now() } };
          wrap.style.touchAction = "none";
          return;
        }
        // One finger, zoomed in, and the Pencil has taken over drawing: pan the magnified page BY
        // HAND, since the overlay above is `touch-action: none` and native scroll is off. ALSO
        // claimed — pen or no pen — whenever the reader is ZOOMED past fit: PdfReader parity,
        // where a zoomed pan is hand-driven and clamped so it can never run into the next page.
        // At fit (read mode) the touch is left alone for the turn/native path above.
        if (
          !seekDragRef.current &&
          (navByFingerRef.current || (!toolArmedRef.current && zoomedPanActive(viewRef.current)))
        ) {
          panning = true;
          // Never leave the pinch flag down without committing the DOM's scale to state.
          if (pinchActiveRef.current) {
            pinchActiveRef.current = false;
            setView(viewRef.current);
          }
          gestureUnit = unitIndexAt(readScroll(wrap), viewRef.current);
          panStart = { x: f[0].clientX, y: f[0].clientY, left: wrap.scrollLeft, top: wrap.scrollTop };
          wrap.style.touchAction = "none";
        }
      };

      const onTouchMove = (e: TouchEvent) => {
        // While a tool is armed the Apple Pencil NEVER drives a native scroll or page turn — it
        // is writing (PdfReader's host-level guard; see the twin in `ScoreView` for the full
        // story). A pen landing on the bare wrap — the grey letterbox beside a page, the seam
        // between pages — begins its touch with nothing to stop the native pan, which
        // free-scrolls the sheet under the pen and answers a fast re-contact with the
        // `pointercancel` that kills the young stroke. Only the native gesture is cancelled —
        // the pointer stream still flows. Read mode is left alone: a Pencil swipe with nothing
        // to write turns the page like a finger.
        if (e.cancelable && annotToolArmedRef.current) {
          for (let i = 0; i < e.touches.length; i += 1) {
            if ((e.touches[i] as Touch & { touchType?: string }).touchType === "stylus") {
              e.preventDefault();
              break;
            }
          }
        }
        const f = fingers(e.touches);
        if (turning) {
          // A stroke took over under the pen (a resting palm reached here first) — stand the turn
          // down so its lift does not slide the sheet out from under the line. A seek drag that got
          // pinned after this turn began (the grab lands on the line mid-gesture) claims it the same
          // way, so the sheet never scrolls while the cursor is being dragged.
          if (penStrokeActiveRef.current || seekDragRef.current) {
            turning = false;
            syncTouchAction();
            flip.cancel(); // whatever was in the air belongs to a gesture that is no longer a turn
            return;
          }
          if (f.length !== 1) return;
          e.preventDefault(); // keep native scroll (and its momentum) out of the gesture
          const dy = fingerPos(f[0]) - turnStart.y; // travel ALONG the turn axis
          if (Math.abs(dy) > TURN_TAP_SLOP_PX) turnStart.moved = true;
          const next = turnStart.top - dy;
          // WHERE THE DRAG GOES depends on what a turn is supposed to look like. `slide` drags the
          // sheet itself. `instant` must not move it a pixel — a peek that springs back is exactly
          // the animation that setting switches off. `book` moves the LEAF instead, and the sheet
          // underneath stays put until the turn is committed. Half-page turns keep the old
          // behaviour whatever the setting says: half a page is not a leaf, and there is nothing
          // there to flip.
          const anim = pageAnimRef.current;
          const noPeek = anim !== "slide" && !turnHalf;
          if (noPeek) {
            turnVirtual = next;
            if (anim === "book") flip.drag(slotOfScroll(turnStart.top), turnStart.top, next);
          } else {
            writeScroll(wrap, next);
          }
          turnSamples.prev = turnSamples.last;
          turnSamples.last = { pos: next, t: performance.now() };
          return;
        }
        if (panning) {
          if (f.length !== 1) return;
          e.preventDefault();
          let left = panStart.left - (f[0].clientX - panStart.x);
          let top = panStart.top - (f[0].clientY - panStart.y);
          // Zoomed, the pan stays on its unit — the cross axis needs nothing, its content is one
          // page wide/tall and the browser's own clamp is already the page edge.
          if (zoomedPanActive(viewRef.current)) {
            const v = viewRef.current;
            if (horizontalRef.current) {
              left = clampToUnit(left, v, wrap.clientWidth, wrap.scrollWidth - wrap.clientWidth, gestureUnit);
            } else {
              top = clampToUnit(top, v, wrap.clientHeight, wrap.scrollHeight - wrap.clientHeight, gestureUnit);
            }
          }
          wrap.scrollLeft = left;
          wrap.scrollTop = top;
          return;
        }
        if (!pinchActiveRef.current || f.length !== 2) return;
        e.preventDefault();
        latestDist = dist(f[0], f[1]);
        latestMid = {
          x: (f[0].clientX + f[1].clientX) / 2 - pinchRect.left,
          y: (f[0].clientY + f[1].clientY) / 2 - pinchRect.top,
        };
        if (!raf) raf = requestAnimationFrame(applyPinch);
      };

      const onTouchEnd = (e: TouchEvent) => {
        const f = fingers(e.touches);
        if (turning) {
          if (f.length >= 1) return; // a finger (or a stylus lifting) remains — keep the turn
          turning = false;
          syncTouchAction();
          const samples = turnSamples;
          turnSamples = { prev: null, last: null };
          const cancelledTouch = e.type === "touchcancel";
          // A TAP (never moved past slop) is the shell's chrome toggle — no settle, so the click
          // that follows arrives with the sheet exactly where it was. A stroke that took over
          // mid-drag gets the same stand-down, and so does a cursor-line seek drag (the reference's
          // `|| seekDragRef.current`): a settle would slide the music out from under the line.
          if (
            (!turnStart.moved && !cancelledTouch) ||
            penStrokeActiveRef.current ||
            seekDragRef.current
          ) {
            // A wobble big enough to arm a turn but small enough to still be a tap: put the leaf
            // back down rather than leaving it standing at a few degrees.
            flip.cancel();
            return;
          }
          const velocity =
            !cancelledTouch && sampleIsFresh(samples.last, performance.now())
              ? releaseVelocity(samples.prev, samples.last)
              : 0;
          const settle = turnHalf ? settleHalfPageScroll : settleSnapScroll;
          const horiz = horizontalRef.current;
          const anim = pageAnimRef.current;
          const noPeek = anim !== "slide" && !turnHalf;
          const target = settle({
            stops: turnStops(),
            startScroll: turnStart.top,
            // A no-peek turn never moved the container, so the swipe is judged against the offset it
            // WOULD have dragged to — the same number `slide` reads straight off the scroller.
            pos: noPeek ? turnVirtual : readScroll(wrap),
            velocity,
            // How far the sheet can travel ALONG the axis — the settle clamps to it.
            maxScroll: horiz
              ? wrap.scrollWidth - wrap.clientWidth
              : wrap.scrollHeight - wrap.clientHeight,
          });
          // A LEAF IS ALREADY IN THE AIR: the release only decides whether it lands over or falls
          // back, and committing is honest only if the settle agrees with the leaf that is actually
          // turning. The turn jumps the scroll itself, so nothing is scheduled here.
          if (flip.live()) {
            settleTarget = null;
            flip.release(slotOfScroll(target), target);
            return;
          }
          if (target === readScroll(wrap)) {
            settleTarget = null;
            return;
          }
          // `book` with no leaf yet — a flick fast enough that no touchmove ever armed one. Build
          // the turn now and play it out; a page turn should look the same however briskly it is
          // asked for.
          if (anim === "book" && !turnHalf) {
            settleTarget = null;
            if (flip.jump(slotOfScroll(readScroll(wrap)), slotOfScroll(target), target)) return;
          }
          settleTarget = target;
          window.clearTimeout(settleClear);
          settleClear = window.setTimeout(() => {
            settleTarget = null;
          }, TURN_SETTLE_MS);
          // `instant` teleports; everything else glides.
          const behavior: ScrollBehavior = anim === "instant" ? "auto" : "smooth";
          wrap.scrollTo(horiz ? { left: target, behavior } : { top: target, behavior });
          return;
        }
        if (panning) {
          if (f.length === 1) return; // still one finger down — keep panning
          panning = false;
          syncTouchAction();
          return;
        }
        if (!pinchActiveRef.current) return;
        if (f.length >= 2) {
          // The surviving PAIR may differ (a third finger was down) — re-base on it, or the next
          // move's midpoint jump pans the sheet by the inter-finger distance in one frame.
          const d = dist(f[0], f[1]);
          if (d > 0) {
            startDist = d;
            startView = viewRef.current;
            latestDist = d;
            latestMid = {
              x: (f[0].clientX + f[1].clientX) / 2 - pinchRect.left,
              y: (f[0].clientY + f[1].clientY) / 2 - pinchRect.top,
            };
            prevMid = latestMid;
          }
          return;
        }
        if (raf) {
          cancelAnimationFrame(raf);
          raf = 0;
        }
        pinchActiveRef.current = false;
        syncTouchAction(); // the new scale may have handed the finger back, or taken it
        if (fitRef.current > 0) userFactorRef.current = viewRef.current / fitRef.current;
        // The ONE render the gesture pays for — reconciles boxes/marks/cursor at the settled
        // scale; the imperative frames already put sizer/layer/scroll exactly here.
        setView(viewRef.current);
        // A pinch released at the fit floor was a pure pan — settle to the nearest stop so the
        // reader never rests mid-seam in the whole-page snap regime. Distance-only, and never in
        // the half-page regime or zoomed past tolerance. See the twin in `ScoreView`.
        const exitArgs = {
          view: viewRef.current,
          fit: fitRef.current,
          stops: turnStops(),
          viewportPx: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
        };
        if (turnSnapActive(exitArgs)) {
          const pos = readScroll(wrap);
          const target = settleSnapScroll({
            stops: exitArgs.stops,
            startScroll: pos,
            pos,
            velocity: 0,
            maxScroll: horizontalRef.current
              ? wrap.scrollWidth - wrap.clientWidth
              : wrap.scrollHeight - wrap.clientHeight,
          });
          if (target !== pos) {
            settleTarget = target;
            window.clearTimeout(settleClear);
            settleClear = window.setTimeout(() => {
              settleTarget = null;
            }, TURN_SETTLE_MS);
            wrap.scrollTo(
              horizontalRef.current
                ? { left: target, behavior: "smooth" }
                : { top: target, behavior: "smooth" },
            );
          }
        }
      };

      wrap.addEventListener("touchstart", onTouchStart, { passive: false });
      wrap.addEventListener("touchmove", onTouchMove, { passive: false });
      wrap.addEventListener("touchend", onTouchEnd);
      wrap.addEventListener("touchcancel", onTouchEnd);
      return () => {
        wrap.removeEventListener("touchstart", onTouchStart);
        wrap.removeEventListener("touchmove", onTouchMove);
        wrap.removeEventListener("touchend", onTouchEnd);
        wrap.removeEventListener("touchcancel", onTouchEnd);
        if (raf) cancelAnimationFrame(raf);
        window.clearTimeout(settleClear);
        pinchActiveRef.current = false;
        syncTouchActionRef.current = null;
        wrap.style.touchAction = "";
      };
    }, []);

    // Re-ask who owns the finger after every render — the fit, the zoom, the page grid and the
    // pen/finger split all change here, and `touch-action` has to be right BEFORE the next touch
    // rather than fixed up inside it (see `syncTouchAction`). Cheap: a few numbers and the stop
    // list, and this reader renders on gesture ends, not on gesture frames.
    useEffect(() => {
      syncTouchActionRef.current?.();
    });

    // The scaled stack's canonical footprint. In the spread the surface is TWO pages wide (a row)
    // and as many rows tall as the pages fill; the single column is one page wide, one row per page.
    const rowsShown = spreadActive ? spreadRowCount(pages.length) : pages.length;
    // The footprint spans whole SLOTS — every turn unit owns one full screenful along the axis,
    // the last included, so the final turn rests ON the last page instead of clamping short of it.
    const turnUnits = spreadActive ? rowsShown : pages.length;
    const naturalW = horizontal
      ? turnUnits * pagePitch
      : spreadActive
        ? PAGE_W * 2 + GAP_PX
        : PAGE_W;
    const naturalH = horizontal ? PAGE_H : turnUnits * pagePitch;
    naturalWRef.current = naturalW;
    naturalHRef.current = naturalH;

    // The palette shows only when its stamp/colour callbacks are present — the SAME gate `ScoreView`
    // uses, so the shell toggles the tool bar by passing them only while marking. `onToolChange` is
    // always present (a Pencil can arm a writer from read mode), which is why it is not part of this.
    const paletteControls =
      annotation?.onToolChange && annotation.onStampChange && annotation.onInkColorChange
        ? {
            onToolChange: annotation.onToolChange,
            onStampChange: annotation.onStampChange,
            onInkColorChange: annotation.onInkColorChange,
          }
        : null;

    /** During a pinch the DOM is authoritative — an unrelated re-render (a beat tick) must paint
     *  the live ref value or it snaps the zoom back mid-gesture. See ScoreView's twin. */
    const paintView = pinchActiveRef.current ? viewRef.current : view;

    /**
     * Half the CROSS-axis leftover, so a sideways-turning reader sits its page in the middle of the
     * glass instead of hanging it from the top. Zero when the axis is up-down (the cross axis is
     * then the inline one, which `margin: 0 auto` already centers) and zero once the stack is
     * TALLER than the port — a zoomed-in page must pan from its top edge, not from a margin.
     * `availCrossRef` is written by `refit`, which also publishes the fit that re-renders this.
     */
    const crossLead = horizontal
      ? Math.max(0, Math.round((availCrossRef.current - naturalH * paintView) / 2))
      : 0;

    return (
      <div
        className="score-viewer score-immersive"
        style={{ position: "relative", margin: 0, flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }}
      >
        <div
          // Frozen while the finger writes OR any stroke is live — see the twin in `ScoreView`.
          className={fingerWrites || penStrokeActive ? "score-wrap marking" : "score-wrap"}
          ref={wrapRef}
          onScroll={reportPageInfo}
          // The Pencil reaches HERE (not the marks overlay) while the reader is in read mode — the
          // overlay takes no events when the tool is `select`, so first pen contact lands on the
          // sheet. Latch it so the bar drops its ✋ and the ✐ toggle appears, exactly as the
          // immersive `ScoreView` does — and arm NOTHING: in read mode a pen tap is the shell's
          // chrome toggle. A hovering pen fires moves before contact — latch on that too.
          onPointerDown={(e: ReactPointerEvent<HTMLDivElement>) => {
            if (annotation && isPenPointer(e.pointerType)) notePenWriting();
            onSeekPointerDown(e); // a grab ON the cursor line starts a seek drag; elsewhere scrolls
          }}
          onClick={onSeekClick}
          onPointerUp={(e: ReactPointerEvent<HTMLDivElement>) => endSeekDrag(e, true)}
          // A cancelled pointer (iOS steals one on a scroll/system gesture) is not a choice — drop
          // the drag WITHOUT seeking, leaving playback where it was.
          onPointerCancel={(e: ReactPointerEvent<HTMLDivElement>) => endSeekDrag(e, false)}
          onPointerMove={(e: ReactPointerEvent<HTMLDivElement>) => {
            onSeekPointerMove(e);
            if (annotation && !penSeen && isPenPointer(e.pointerType)) notePenSeen();
          }}
          style={{
            flex: "1 1 auto",
            minHeight: 0,
            maxHeight: "none",
            marginTop: 0,
            borderRadius: 0,
            // NO padding along the TURN AXIS. `.score-wrap`'s 12px inset the scrolled content from
            // the port's leading edge, while the slot arithmetic centers each unit in a slot
            // measured from the PORT — so sideways every page sat exactly one padding to the RIGHT
            // of centre (and, at the far end of the scroll, the same distance left of it: the
            // padding is pure scrollable slop along the axis). Vertically the same inset is
            // symmetric top and bottom of the STACK, so it never showed. Zeroing it here rather
            // than correcting the lead keeps one honest measure — `refit`'s fit box and the slot
            // become the same box — instead of two that must agree.
            ...(horizontal ? { paddingLeft: 0, paddingRight: 0 } : null),
          }}
        >
          {loading && <NotationSkeleton />}
          {error && <p className="status-bad mono">Could not render score: {error}</p>}

          {/* Sizer carries the scaled stack's footprint so the container scrolls the right distance;
              centered when narrower than the viewport (auto margins collapse once wider) — and, when
              the turn axis is sideways, centered ACROSS it too (see `crossLead`: `auto` margins do
              nothing on the block axis, so the page would hang from the top of the port). */}
          <div ref={sizerRef} style={{ position: "relative", width: naturalW * paintView, height: naturalH * paintView, margin: `${crossLead}px auto 0` }}>
            {/* The scaled layer — one transform over every page, so pinch costs nothing per page. */}
            <div ref={layerRef} style={{ position: "absolute", left: 0, top: 0, width: naturalW, height: naturalH, transform: `scale(${paintView})`, transformOrigin: "0 0" }}>
              {pages.map((pg, i) => {
                // Where this page's uniform box sits — read from the SAME `pageBoxOrigins` closed form
                // the marks layer's `pageOrigins` uses, so a mark on page k lands exactly on box k.
                // Single column: stacked, left-aligned. Spread: left/right leaves of a row, a lone
                // final page in its own row. Same captured SVG either way; only its box moves.
                const o = pageOrigins[i] ?? { x: 0, y: 0 };
                return (
                  // Class `score-host` so the shell's filmstrip finds these SVGs exactly as it finds
                  // the single-engraving reader's (`.score-host svg`). One uniform A4 box per page.
                  <div
                    key={i}
                    className="score-host score-page-card"
                    style={{ position: "absolute", left: o.x, top: o.y, width: PAGE_W, height: PAGE_H, overflow: "hidden", background: "#fff" }}
                  >
                    {/* Normalize this page's own-size SVG up/down to the uniform box (baseUnits/units). */}
                    <div
                      style={{ position: "absolute", left: 0, top: 0, width: frozenPageWidthPx(pg.units), transform: `scale(${pg.innerScale})`, transformOrigin: "0 0" }}
                      dangerouslySetInnerHTML={{ __html: pg.svgHtml }}
                    />
                  </div>
                );
              })}
              {/* The bar that is sounding — drawn BEFORE the line so the line stays crisp on top of
                  it. Same layer, same pixels, so it rides the pinch transform with the notation. */}
              {cursorBar && (
                <div
                  aria-hidden
                  style={{
                    position: "absolute",
                    left: cursorBar.left,
                    top: cursorBar.top,
                    width: cursorBar.width,
                    height: cursorBar.height,
                    background: BAR_WASH_COLOR,
                    pointerEvents: "none",
                  }}
                />
              )}
              {/* The picked section, bracketed on the music — same layer, same pixels, same
                  component as the immersive reader draws (see SectionBracket). */}
              <SectionBracket
                rects={sectionRects}
                pageOrigins={pageOrigins}
                openOnly={Boolean(sectionBeats?.pending)}
              />
              {/* The playback cursor — a sibling of the pages in the scaled layer (so it rides the
                  pinch transform and shares the pages' pixel space), positioned by `perPageCursor`
                  from the merged snapshot. Non-interactive: it only shows the play position; seeking
                  is a later increment. Drawn under the marks layer so ink sits on top of it. */}
              {cursorLine && (
                <div
                  aria-hidden
                  ref={cursorElRef}
                  style={{
                    position: "absolute",
                    left: cursorLine.left,
                    top: cursorLine.top,
                    width: CURSOR_W,
                    height: cursorLine.height,
                    background: CURSOR_COLOR,
                    borderRadius: CURSOR_W,
                    // Never takes events itself: the GRAB is hit-tested against this element's rect by
                    // the wrap's pointer handler, so the line stays draggable without becoming an
                    // obstacle that swallows a pinch, a page flick or a pen stroke that crosses it.
                    pointerEvents: "none",
                  }}
                />
              )}
              {/* The marks layer — a sibling of the pages INSIDE the scaled layer, covering the whole
                  uniform stack, so it rides the one pinch transform and its coordinates ARE the stack's
                  own pixels (the same relationship the single-engraving reader's overlay has to its
                  host). `framePages`: these frozen slice pages never reflow on zoom, so freehand ink is
                  page-anchored (never clipped to one measure), exactly as the immersive reader. */}
              {annotation && snapshot && geometry && (
                <MarkOverlay
                  marks={annotation.marks}
                  snapshot={snapshot}
                  geometry={geometry}
                  hostSize={{ width: naturalW, height: naturalH }}
                  viewScale={view}
                  framePages
                  tool={annotation.tool}
                  stampSymbol={annotation.stampSymbol}
                  inkColor={annotation.inkColor}
                  layer={annotation.layer ?? "student"}
                  onAdd={annotation.onAdd}
                  onTextAt={annotation.onTextAt}
                  onErase={annotation.onErase}
                  eraserMode={annotation.eraserMode}
                  onReplace={annotation.onReplace}
                  onSkipped={annotation.onSkippedChange}
                  penSeen={penMode}
                  onPenSeen={notePenWriting}
                  tapeColor={annotation.tapeColor}
                  tapeStraight={annotation.tapeStraight}
                  inkWidthScale={annotation.inkWidthScale}
                  onStrokeActiveChange={(a, byPen) => {
                    // Only a PEN stroke stands the touch listeners down (the palm guard). Beside a
                    // drawing FINGER a second touch is a pinch, and the overlay has already thrown
                    // that stroke away — see `secondFingerNavigates` and the twin in `ScoreView`.
                    penStrokeActiveRef.current = a && byPen;
                    setPenStrokeActive(a); // the cursor-follow effect depends on this to retry on lift
                  }}
                />
              )}
            </div>
          </div>
        </div>

        {/* The `book` turn's stage: empty and display:none until a swipe builds a turn in it. Its
            ground is the reader's own, because while a turn is in the air it stands in for the
            whole reader (see `reader/pageFlip.ts`). */}
        {pageAnim === "book" && (
          <div ref={flipLayerRef} style={flipLayerStyle(SCORE_GROUND)} aria-hidden />
        )}

        {/* Offscreen capture host — OSMD engraves each slice here; its SVG is copied out, never shown.
            width:0 + overflow:hidden clips it while the inner .osmd page keeps its explicit width. */}
        <div
          aria-hidden
          style={{ position: "absolute", left: 0, top: 0, width: 0, height: 0, overflow: "hidden", opacity: 0, pointerEvents: "none" }}
        >
          <div ref={captureHostRef} />
        </div>

        {loading && !error && (
          <div style={coverStyle}>
            <span className="spinner" />
            <div style={{ fontWeight: 700 }}>Rendering pages…</div>
          </div>
        )}

        {/* The shared violin tool bar — the SAME `StampPalette` the immersive reader renders, shown
            only while marking (the stamp/colour callbacks are present). Text is not offered: an
            engraved page has no stable pixel raster to type onto (`PdfReader` is the text surface). */}
        {annotation && paletteControls && (
          <StampPalette
            tool={annotation.tool}
            // A frozen engraving IS a stable page: pixel anchors survive it, and the composer panel
            // docks clear of the keyboard — the two reasons this was withheld are both answered.
            allowText
            onToolChange={paletteControls.onToolChange}
            stampSymbol={annotation.stampSymbol}
            onStampChange={paletteControls.onStampChange}
            inkColor={annotation.inkColor}
            onInkColorChange={paletteControls.onInkColorChange}
            inkWidthScale={annotation.inkWidthScale}
            onInkWidthScaleChange={annotation.onInkWidthScaleChange}
            penStyle={annotation.penStyle}
            onPenStyleChange={annotation.onPenStyleChange}
            tapeColor={annotation.tapeColor}
            onTapeColorChange={annotation.onTapeColorChange}
            tapeStraight={annotation.tapeStraight}
            onTapeStraightChange={annotation.onTapeStraightChange}
            eraserMode={annotation.eraserMode}
            onEraserModeChange={annotation.onEraserModeChange}
            canUndo={annotation.canUndo ?? false}
            canRedo={annotation.canRedo ?? false}
            onUndo={annotation.onUndo ?? (() => {})}
            onRedo={annotation.onRedo ?? (() => {})}
            penMode={penMode}
            onPenModeChange={setPenMode}
            topInset={annotation.paletteTopInset ?? 0}
            bottomInset={annotation.paletteBottomInset ?? 0}
          />
        )}

        {/* The SAME page-turns editor the immersive reader uses, opened by the shell's ⤵ button. An
            edit persists + re-slices live (the effect above). LOCKED once page-frame (pixel) ink
            exists: an edit re-slices, re-sizing every page and sliding the music out from under ink
            that is pinned to fixed page fractions — the exact counterpart of the immersive reader's
            lock (note/stamp marks ride their measure through a re-slice, so they lock nothing). The
            note-SIZE button is hard-locked by the shell for the same reason (no cross-size migrate in
            this phase). The panel is `position:absolute` anchored to this `.score-viewer`, over the
            pages; it stops click propagation so editing never toggles the shell's chrome. Renders
            only once `breakContext` is known, so its provenance story is never shown before layout. */}
        {showBreaks && breakContext && (
          <BreakEditor
            context={breakContext}
            overrides={overrides}
            locked={!!annotation && annotation.marks.some((m) => m.anchor.kind === "pixel")}
            lockedReason="Page turns are locked because you’ve drawn on this score. Erase your drawings to change them."
            onChange={(next) => {
              // Persist first, then set state: the write is synchronous, so a piece re-opened after
              // a crash between the two still has the edit the user just saw. The state change is
              // what triggers the re-slice.
              saveOverrides(musicXmlUrl, next);
              setOverrides(next);
            }}
            onClose={() => setShowBreaks(false)}
          />
        )}
      </div>
    );
  },
);

const coverStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 6,
  background: "#fff",
  color: "#111",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 12,
  padding: 24,
};
