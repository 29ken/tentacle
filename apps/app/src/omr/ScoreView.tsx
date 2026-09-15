/**
 * The MusicXML reader: one frozen engraving, zoomed by a viewport transform.
 *
 * WHAT CHANGED AND WHY (this is the load-bearing part of the file). Until now every zoom did
 * `osmd.zoom = z; osmd.render()`. OSMD derives its page width from the container —
 * `pageWidth = containerPx / zoom / UnitInPixels` — so that line re-laid-out the entire score
 * on every pinch, every zoom button, and every rotation: measures moved between systems,
 * systems moved between pages, and every coordinate in the layout changed. Three separate
 * costs followed from it. Zooming a large score was a multi-second blocking frame. An
 * over-aggressive auto-fit could push OSMD into a pathologically narrow page and leave a blank
 * sheet, which is why this file grew a retry loop and a blank-guard. And nothing could be
 * anchored to the engraving, because the engraving was never the same twice.
 *
 * So the layout is now FROZEN (see `library/layout/frozenLayout.ts`): the host has an explicit
 * pixel width, which makes the page width in engraving units a constant we choose rather than
 * a consequence of the device, and OSMD gets a concrete `pageFormat` so it genuinely paginates
 * instead of producing one endless strip. Zoom is a CSS transform over that fixed surface.
 * Panning and pinching cost nothing, a mark cannot drift relative to its note (both scale by
 * the same factor), and the auto-fit is one division instead of a render-measure-bisect loop.
 *
 * WHAT WAS PRESERVED, deliberately, because each was hard-won:
 *   - the progressive/chunked first render (`renderProgressively`) — content first, so a
 *     thousand-measure piece is readable in a frame or two;
 *   - the instant-reopen snapshot and the XML/render caches;
 *   - the blank-sheet retry guard. It fires far less often now (only a real render can fail,
 *     and zoom no longer triggers one) but the live-stage takeover can still hand OSMD a
 *     zero-sized container mid-transition, so it stays;
 *   - the playback cursor, tap-a-note seeking, drag-the-line seeking, and the live-stage
 *     auto-fit — the last of which now fits the DRAWN CONTENT rather than the page, which is
 *     what keeps a two-bar scale filling the stage instead of sitting in the corner of an A4
 *     sheet.
 *
 * WHAT REGRESSED, stated rather than hidden: the score no longer reflows to the device width.
 * A phone shows an A4 page scaled to fit its width — which at the old phone default zoom was
 * within a few percent of the same note size, so reading is largely unchanged — but a desktop
 * now gets a page-shaped engraving instead of one very wide line per system. That is the
 * trade the whole feature rests on, and it is the same one every PDF-based reader this
 * audience uses has already made.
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
} from "react";
import { OpenSheetMusicDisplay } from "opensheetmusicdisplay";
import {
  applyCursorStyle,
  applyPageMargins,
  CURSOR_OPTIONS,
  estimateParseMs,
  hideCursor,
  nextFrame,
  placeCursorAtBeat,
  recordParseMs,
  renderProgressively,
  type ProgressiveRender,
  type RenderProgress,
} from "../ui/osmdView.ts";
import { ExpandIcon, MinusIcon, PlusIcon } from "../ui/icons.tsx";
import { SmoothBar } from "../ui/SmoothBar.tsx";
import { beatAtPoint } from "../ui/osmdGeom.ts";
import { NotationSkeleton } from "../ui/Skeleton.tsx";
import {
  clearPersistedXml,
  evictPersistedXml,
  looksLikeMusicXml,
  readPersistedXml,
  writePersistedXml,
} from "./xmlStore.ts";
import { useDownloads } from "../state/useDownloads.ts";
import {
  CANONICAL_SCALE,
  FROZEN_PAGE_FORMAT,
  FROZEN_PAGE_WIDTH_UNITS,
  MAX_VIEW_FACTOR,
  MIN_VIEW_FACTOR,
  OSMD_UNIT_PX,
  clampView,
  fitContentScale,
  fitPageScale,
  FROZEN_PAGE_ASPECT,
  frozenPageWidthPx,
  frozenStaffSpacePx,
  liveStageScale,
  readingFitScale,
  scrollForZoom,
  unitsToFit,
  viewPercent,
} from "../library/layout/frozenLayout.ts";
import { densestPageMeasures } from "../library/layout/pageFit.ts";
import { buildSnapshot, type FrozenSnapshot } from "../library/layout/snapshot.ts";
import { sectionRectsForBeats, type SectionRect } from "../library/layout/perPageCursor.ts";
import { SectionBracket } from "../library/layout/SectionBracket.tsx";
import { naturalPageBreaks } from "../library/layout/naturalBreaks.ts";
import { PAGES_PER_ROW, turnStopPage } from "../library/layout/spreadRows.ts";
import { pageAtBeat, pageStartBeats } from "../library/layout/cursorPaging.ts";
import { pageHeightFromRect } from "../library/layout/readerGeometry.ts";
import { createPageTurn, flipLayerStyle, type PageTurn } from "../library/reader/pageFlip.ts";
import { FLIP_MS } from "../library/bookFlip.ts";
import { decoratePageWithMarks } from "../library/reader/pageMarks.ts";
import { useReaderPrefs } from "../state/useReaderPrefs.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { measuredIndexAt, measuredTopFor, pageTopFor } from "../library/layout/pageAlign.ts";
import { wrapBoxMoved, type WrapBox } from "../library/layout/wrapBox.ts";
import { isDrawnSnapshot, trimToBudget } from "./cacheBudget.ts";
import { readSheetFacts } from "../library/layout/scoreMeasures.ts";
import {
  analysePublisherLayout,
  heuristicBreaks,
  injectBreaks,
  resolveBreaks,
  type BreakOverrides,
} from "../library/layout/pageBreaks.ts";
import { MarkOverlay } from "../library/layout/MarkOverlay.tsx";
import { releaseVelocity, sampleIsFresh } from "../library/fingerTurn.ts";
import {
  AT_FIT_TOLERANCE,
  nearestStop,
  settleHalfPageScroll,
  settleSnapScroll,
  snapStops,
  turnGestureActive,
  turnHalfPageActive,
  turnSnapActive,
} from "../library/layout/pageSnap.ts";
import { fingerDrawLock, isPenPointer, type AnnotTool } from "../library/layout/penRouting.ts";
import { notePenContact, usePenPresence } from "../library/layout/penPresence.ts";
import { BreakEditor } from "../library/layout/BreakEditor.tsx";
import {
  EMPTY_OVERRIDES,
  isEmptyOverrides,
  loadOverrides,
  saveOverrides,
  type BreakContext,
} from "../library/layout/breakOverrides.ts";
import { StampPalette, type EraserMode, type PenStyle } from "../library/annot/StampPalette.tsx";
import type { MarkSplice } from "../library/annot/markDoc.ts";
import { pageAtPoint, type RenderGeometry } from "../library/layout/markRender.ts";
import type { LayoutSnapshot } from "../library/annot/anchors.ts";
import type { Anchor, Mark, StampSymbol } from "../library/annot/types.ts";
import { useTf } from "../i18n.ts";

interface Overlay {
  left: number;
  top: number;
  width: number;
  height: number;
  measure: number;
}

/** Everything the marks layer needs. Absent = a plain read-only reader, as before. */
export interface AnnotationProps {
  marks: readonly Mark[];
  tool: AnnotTool;
  stampSymbol: StampSymbol;
  inkColor: string;
  layer?: "student" | "teacher";
  onAdd: (mark: Mark) => void;
  /**
   * A tap with the TEXT tool landed at this (pixel) anchor — the surface should ask for the words
   * and add the finished mark through `onAdd`. Absent = this shell offers no text notes, and the
   * reader passes nothing down, so such a tap does nothing.
   */
  onTextAt?: (anchor: Anchor) => void;
  onErase: (ids: string[], gesture?: string) => void;
  /**
   * The eraser's two modes and the edit the precise one makes — see `MarkOverlay.eraserMode`
   * and `annot/erasePrecise.ts`. A shell that omits `onReplace` keeps the whole-stroke
   * eraser whatever `eraserMode` says, because cutting a stroke REPLACES a mark with the
   * pieces of it and a shell that cannot apply that must not appear to offer it.
   */
  eraserMode?: EraserMode;
  onReplace?: (edits: MarkSplice[], gesture?: string) => void;
  onEraserModeChange?: (mode: EraserMode) => void;
  /** Marks the current layout cannot place. Surfaced so they are never silently missing. */
  onSkippedChange?: (count: number) => void;
  /**
   * Tool-bar controls. ALL THREE PRESENT means "render the shared `StampPalette` for me";
   * omit them and the caller is expected to supply its own chrome and drive `tool`,
   * `stampSymbol` and `inkColor` itself — which is what the props above already allow.
   *
   * Grouped as an opt-in rather than made required because the palette is a full-screen
   * overlay: a caller embedding a small annotated preview wants the marks without a tool bar
   * floating over its layout.
   */
  onToolChange?: (tool: AnnotTool) => void;
  onStampChange?: (symbol: StampSymbol) => void;
  onInkColorChange?: (color: string) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  /**
   * Clearance handed to the palette for a shell whose own chrome overlays the reader's edges —
   * `StampPalette` docks on any of the four edges, and without the shell's top-bar height here a
   * top-docked palette sits buried under that bar (see `StampPalette.topInset`, built for exactly
   * this). Inline readers have no overlay chrome and omit these.
   */
  paletteTopInset?: number;
  paletteBottomInset?: number;
  /**
   * The rest of the palette's state, for full `PdfReader` parity: the pen's style (ballpoint vs
   * fountain), the tape strip's colour and straight/freeform mode, and the width slider — a
   * MULTIPLIER over each tool's default width. Each control is optional: a shell that omits its
   * change handler simply does not offer it (`StampPalette` hides the corresponding UI — the
   * tape tool, notably, appears only when `onTapeColorChange` is supplied).
   */
  penStyle?: PenStyle;
  onPenStyleChange?: (style: PenStyle) => void;
  tapeColor?: string;
  onTapeColorChange?: (color: string) => void;
  tapeStraight?: boolean;
  onTapeStraightChange?: (straight: boolean) => void;
  inkWidthScale?: number;
  onInkWidthScaleChange?: (scale: number) => void;
}

interface ScoreViewProps {
  /** Absolute URL of the MusicXML to render. */
  musicXmlUrl?: string;
  /** Raw MusicXML to render directly (e.g. a generated scale). Takes precedence. */
  musicXml?: string;
  /** music21 measure numbers the pipeline flagged for review (1-based). */
  flaggedMeasures?: number[];
  /**
   * Playback position to mark with OSMD's cursor line, in quarter-note beats from
   * the top of the piece (the unit `ExpectedNote.beat_start` uses). null/undefined
   * hides the line.
   */
  cursorBeat?: number | null;
  /**
   * Seek: tap anywhere on the notation (or drag the cursor line itself) to call
   * this with the beat that was landed on. Omit to disable seeking.
   */
  onSeekBeat?: (beat: number) => void;
  /**
   * The stretch the player has selected to play, as a written-beat window — drawn as the yellow
   * trim bracket (`SectionBracket`) around the bars it covers. The window is the one the transport
   * will actually slice, so the bracket and the run can never disagree. Null/omitted draws nothing.
   *
   * `pending` = only the START has been chosen and the window is just that bar: the bracket then
   * shows its opening handle alone, no closing handle and no wash.
   */
  sectionBeats?: { from: number; to: number; pending?: boolean } | null;
  /**
   * Whether a plain TAP seeks (the default). The fullscreen shell turns this off so a tap can
   * toggle its chrome instead — dragging the cursor line (and the shell's own scrubber) remain
   * the seek gestures there, which is how every PDF/video surface this audience uses behaves.
   * With this off, taps are left to bubble to the shell; the click that follows a line-drag is
   * still swallowed AND stopped, so dropping the line never doubles as a chrome toggle.
   */
  seekOnTap?: boolean;
  /**
   * Scale the engraving to fill the available section instead of holding the manual zoom.
   * Turned on while a piece plays live (the notation takes over the screen — `.live-stage`).
   * Now a pure transform fit over the frozen layout, computed from the DRAWN CONTENT's
   * bounding box: a short scale spreads across the stage, a long score comes out below the
   * page-fit scale and is left to scroll, cursor-followed, exactly as before. The pre-fit
   * zoom is restored when this turns back off.
   */
  autoFit?: boolean;
  /**
   * Render only the first screen and never scroll — a lightweight PREVIEW that never
   * pays the whole-score layout (the freeze on a thousand-measure piece). Shows a
   * "open full screen" hint; `onRequestFullscreen` wires the hint to the reader.
   */
  previewOnly?: boolean;
  onRequestFullscreen?: () => void;
  /** User's manual page-break edits, applied over whatever source `pageBreaks` chose. */
  breakOverrides?: BreakOverrides;
  /**
   * The frozen page's width in engraving units — the note-SIZE knob (see
   * `frozenLayout.ENGRAVING_SIZES`; fewer units = bigger notes, fewer measures per line).
   * Default is L (`FROZEN_PAGE_WIDTH_UNITS`), today's calibrated look — every caller that
   * passes nothing renders exactly what it always did.
   *
   * Respected AT MOUNT: a size change is a different engraving, not a different view of this
   * one, so the shell REMOUNTS the reader (`key={size}`) and the whole parse→render→paginate
   * pipeline reruns against the new page. There is deliberately no hot-swap path — half the
   * state here (snapshots, page origins, break capacity) is derived from one engraving.
   */
  engravingUnits?: number;
  /** Turn the sheet into an annotation surface. */
  annotation?: AnnotationProps;
  /**
   * Fill the parent instead of sitting inline, and drop the top tool bar.
   *
   * For `FullscreenScore`, which mounts this reader inside a full-screen shell and supplies its
   * own chrome (transport, exit, mark-up). The engraving, freeze, pinch-zoom, cursor, page-frame
   * ink and page-break lock are all this component's — the shell only wraps them. The zoom bar is
   * dropped because pinch is the zoom gesture on that surface; the page-turn editor goes with it
   * (its entry lives on that bar), which is fine there — fullscreen reads and marks, the inline
   * reader is where pagination is edited. Inline callers omit this and are completely unaffected.
   */
  immersive?: boolean;
  /**
   * In immersive landscape, lay the frozen pages TWO-UP — an open book. Purely an
   * arrangement of the already-engraved pages (CSS + re-measure, never a re-render), so
   * page-anchored ink stays exact in both orientations. Off = landscape keeps the
   * half-page width-fill. The user's toggle; see `useSheetPrefs.landscapeSpread`.
   */
  spreadInLandscape?: boolean;
  /**
   * Page count + the page under the viewport, reported after each real render and as the user
   * scrolls. What a shell's page counter and filmstrip highlight read. Deduplicated — fires only
   * when something here actually changes.
   *
   * `spread` is the ARRANGEMENT that page is being read in, not a second page: the shell counts in
   * pages and a two-up row reports its LEFT leaf, so without this the strip cannot tell that the
   * facing leaf is on screen too and would ring only half the open book.
   */
  onPageInfo?: (info: { count: number; current: number; spread: boolean }) => void;
  /**
   * A real engraving render just landed (first layout, a pagination reflow, the blank-sheet
   * self-heal). The signal a shell uses to (re)build page thumbnails — scroll and zoom never
   * fire it, because the engraving is frozen and only these events change the pixels.
   */
  onRendered?: () => void;
  /**
   * The note-size state, reported whenever it settles. `auto` is on exactly when the user has
   * CUSTOM page-turn overrides — the note size is then DERIVED to fit their fullest page rather
   * than taken from the `engravingUnits` preset (see the derive loop), and the shell labels its
   * size button "Fit" instead of the preset letter and stops cycling presets blindly. `units` is
   * the size actually rendered; `densest`/`capacity` are the fullest user page and the modeled
   * page capacity behind the decision — surfaced for the debug overlay, not required by the shell.
   */
  onDerivedSize?: (info: DerivedSizeInfo) => void;
}

/** What `onDerivedSize` reports — see the prop. */
export interface DerivedSizeInfo {
  /** The user has custom page turns, so the size is fitted to them rather than a preset. */
  auto: boolean;
  /** The engraving units actually in force (preset units when `auto` is false). */
  units: number;
  /** Measures on the fullest user page — the binding constraint when `auto`. 0 when not. */
  densest: number;
  /** Modeled page capacity at `units` — what `densest` is fitted against. 0 when not `auto`. */
  capacity: number;
}

/** What a shell can ask of the reader imperatively. */
export interface ScoreViewHandle {
  /** Scroll so page `index` (0-based) tops the viewport — the filmstrip's tap-to-jump.
   *  `instant` teleports instead of gliding: the strip is a scrubber, so its jumps skip the
   *  page-turn animation entirely. */
  scrollToPage(index: number, instant?: boolean): void;
  /**
   * Open the page-turns editor (the immersive shell has no inline toolbar to reach it).
   * Safe to call before pagination has settled — the panel appears once the layout's
   * publisher/computed story is known. The save flow calls this right after a save, so
   * "where do the pages turn" is SHOWN with its defaults rather than asked as a question.
   */
  openPageTurns(): void;
  /** Double-tap zoom: 2× about the given client point, or back to fit if already in. */
  toggleZoomAt(clientX: number, clientY: number): void;
  /**
   * The CURRENT frozen layout, as the pair the marks machinery speaks (`placeAnchored`'s
   * snapshot + `drawMarks`' geometry) — what a shell needs to re-anchor pixel marks before a
   * size change re-lays the score out (`annot/markMigrate.ts`). Null before the first layout:
   * a migration run blind against no geometry would misplace every mark, so the shell must
   * decline the unlock instead. Read from the refs, not the memoized state, so the handle
   * (whose deps don't include the layout) always hands back the latest measure pass.
   */
  getMigrationContext(): { snapshot: LayoutSnapshot; geometry: RenderGeometry } | null;
  /**
   * Drop the user's custom page-turn overrides — the shell's "a preset was picked, so let size
   * drive the turns again" action. Reverts pagination to the current preset's computed turns and
   * snaps the derived note size back to the preset (last action wins). No-op when the reader is
   * not managing overrides (a generated scale, a preview) or when there are none.
   */
  clearBreakOverrides(): void;
}

// Stable defaults so callers passing nothing don't churn the load effect.
const NO_FLAGS: number[] = [];
const NO_OVERRIDES: BreakOverrides = { added: [], removed: [] };
/** Stable empty, so "no section picked" never re-renders the overlay every pass. */
const NO_SECTION: SectionRect[] = [];

/**
 * What one pagination pass produced: whether the renderer must redraw, and the layout facts
 * behind the decision.
 *
 * The context is returned even when nothing was reflowed — a score that already breaks exactly
 * where we would still has a publisher/computed/user story the editor has to be able to tell,
 * and that story is only knowable here, where the XML and OSMD's parsed sheet are both in hand.
 */
interface PaginationResult {
  reflowed: boolean;
  context: BreakContext | null;
  /** The XML now loaded into OSMD, when this pass replaced it. */
  loaded: string | null;
  /**
   * Why the turns are READ-ONLY, or undefined when they can be edited. A very long score skips the
   * reflow pass (`BREAK_REFLOW_MAX_MEASURES`) because injecting a break set costs a second load +
   * render — multi-second and blocking on a symphony movement. That is the right call, but it used
   * to null the whole context, which left the ⤵ button opening NOTHING: a dead control with no
   * explanation, on exactly the scores whose page turns a player most wants to see.
   */
  lockedReason?: string;
}
const NO_PAGINATION: PaginationResult = { reflowed: false, context: null, loaded: null };

/** Identity of an override set, for "has the user changed the pagination since we applied it?". */
const breakKeyOf = (o: BreakOverrides): string => `${o.added.join(",")}|${o.removed.join(",")}`;

/**
 * Zoom presets, as multiples of "the page fits the width".
 *
 * The old viewer stepped an OSMD zoom by 0.2 and clamped it to 2.0 because each step cost a
 * whole re-layout, so the range had to be small enough to be usable. A transform costs
 * nothing, so the step is now a RATIO — the same perceived jump at every scale, which a fixed
 * additive step is not — and the range is whatever is useful (see MIN/MAX_VIEW_FACTOR).
 */
const ZOOM_STEP_RATIO = 1.25;

/**
 * Above this many measures, skip the page-break reflow pass.
 *
 * Choosing our own breaks costs a second `osmd.load` + `render` when the chosen set differs
 * from what is already in the file. That is nothing on a scale or a minuet and a multi-second
 * blocking frame on a symphony movement — and the longer the score, the more likely it came
 * from a publisher with real engraved layout that we honour without any reflow at all. 400
 * measures is comfortably past the etudes and sonata movements this audience reads, so the
 * cap only ever fires on material where OSMD's own capacity-based pagination is the right
 * answer anyway.
 */
const BREAK_REFLOW_MAX_MEASURES = 400;

// A single OSMD render can momentarily fail or come out empty during the live-stage takeover:
// the section may not have finished laying out, so the container is zero-sized and OSMD draws
// blank. `render()` clears the SVG up front, so a failed pass leaves a BLANK sheet that
// nothing re-draws — only the playback cursor keeps moving over it (its position comes from
// OSMD's in-memory layout, which survives). Rather than freeze on that blank, the viewer
// re-runs the layout on the next few frames; this bounds the retries so a genuinely
// un-renderable score can't loop forever. (Far rarer now that zoom never re-renders — the
// pathological-narrow-page failure this originally guarded is structurally gone.)
const RENDER_MAX_RETRIES = 10;

/** Slice of the immersive progress bar owned by the MusicXML parse (the layout owns the
 *  rest) — roughly their relative costs on a big score. */
const PARSE_SHARE = 0.3;

// How long after the last resize to re-measure and re-fit. iOS reports the settled viewport size
// late after a rotation, so a fit taken on the frame the resize fired can read the OLD orientation's
// dimensions; re-fitting once the churn stops corrects it. Long enough to outlast the rotate
// animation (~200ms) plus iOS's own settling, short enough not to be seen as lag.
const ROTATE_SETTLE_MS = 280;

/**
 * How long a released page-turn's smooth settle owns the scroll — the old fullscreen reader's
 * proven value. Long enough for WebKit's smooth `scrollTo` over one page-height to land, short
 * enough that a stale settle record (or a held-off cursor-follow) cannot linger noticeably.
 */
const TURN_SETTLE_MS = 450;

/**
 * How long a `book` turn owns the scroll — its own animation, not the smooth-settle window.
 *
 * A leaf flies for `FLIP_MS`, which is LONGER than a smooth `scrollTo` takes to land. Holding the
 * cursor-follow for only `TURN_SETTLE_MS` would let playback scroll the reader while the leaf is
 * still in the air — and because the turn commits its scroll up front, the follow would be moving
 * the hidden page out from under the leaf that is about to land on it.
 */
const BOOK_HOLD_MS = Math.max(TURN_SETTLE_MS, FLIP_MS);

/**
 * Travel below which a one-finger touch is still a TAP — the shell's chrome toggle, not a turn
 * drag. Matches `PdfReader`'s 10px slop so the two readers agree on what a tap is, and sits a
 * hair under `fingerTurn.FLICK_MIN_TRAVEL_PX` by design (see its comment): anything this
 * surface treats as a tap can never reach the flick decision.
 */
const TURN_TAP_SLOP_PX = 10;

/**
 * Derived-size fit band + convergence guards — see `deriveUnits`.
 *
 * When the user hand-edits page turns, one note size is derived so their FULLEST page fills a
 * screen page (`unitsToFit`). The size is left alone while the fullest page sits in the band
 * `[capacity·FILL_BAND_LOW, capacity]` — full enough not to look half-blank, not so full it
 * overflows. Outside it, one re-derive re-renders at the fitted size.
 *
 * The loop cannot run away: the units² capacity model is a fixed point, so a correct derive lands
 * IN the band and the next pass is a no-op (see `frozenLayout.unitsToFit`'s convergence test). The
 * two guards are belt-and-braces for model error and for the legibility clamp — `DERIVE_EPSILON`
 * stops a re-render for a sub-unit change (and stops a page pinned at the clamp from re-deriving
 * forever), and `MAX_DERIVE_ITERS` caps the total re-renders charged to any one break edit, reset
 * when the overrides change. Three is comfortably more than the one a well-behaved score needs.
 */
const FILL_BAND_LOW = 0.85;
const DERIVE_EPSILON = 1.5;
const MAX_DERIVE_ITERS = 3;

/**
 * How wide one OPEN BOOK is, in canonical px — two leaves, and NO gutter between them.
 *
 * Ken's rule, and it is what the stacked arrangement always did: there the host is exactly two
 * pages wide, so a row's leaves sit flush and the opening reads as one sheet of paper folded
 * once. Turning sideways used to slip `PAGE_SEAM_PX` between them, so the SAME score showed a
 * gap one way round and none the other. A page card carries its own hairline edge and drop
 * shadow (see `.score-immersive [id^="osmdCanvasPage"]`), so the join is still legible without
 * spending 16px on it — and this is exactly the width `fitSpreadContain` fits, which the old
 * seam quietly overflowed.
 */
const spreadWidePx = (pageWidthPx: number): number => pageWidthPx * PAGES_PER_ROW;

/** The reader grey behind the pages (`.score-immersive .score-wrap` in styles.css, itself taken
 *  from PdfReader). The page-turn layer paints it so it can stand in for the whole reader. */
const SCORE_GROUND = "#525659";

/**
 * Cache fetched MusicXML by URL so re-opening a score (or remounting after a
 * zoom/navigation change) skips the network round-trip and re-download. Failed
 * fetches are evicted so a later attempt can retry. LRU-bounded: big scores are
 * multi-MB strings and a browse session would otherwise grow this forever.
 *
 * Backed by a durable Cache Storage tier (xmlStore) so a score the player has
 * already viewed renders from disk on the next app launch — the server only ever
 * parses and serves it once.
 */
/** One cached source, with its size once it has resolved — see `XML_CACHE_MAX_CHARS`. */
interface XmlEntry {
  text: Promise<string>;
  /** Characters, or 0 while the fetch is still in flight (it counts against nothing yet). */
  chars: number;
}
const xmlCache = new Map<string, XmlEntry>();
const XML_CACHE_MAX = 20;
/**
 * …and a size budget alongside the count, because twenty entries is not a size: a big
 * orchestral part is multi-MB of text and twenty of them is tens of MB held for the life of the
 * process. Generous enough to keep a practice session's pieces (a typical movement is a few
 * hundred KB), and cheap to be wrong about in the tight direction: every source has a durable
 * Cache Storage tier under it, so an eviction here costs a disk read, not a download.
 */
const XML_CACHE_MAX_CHARS = 8_000_000;
// Exported so the parallel per-page reader (`PerPageScoreView`) shares one XML cache + durable
// tier with this one — a piece opened in either reader is fetched, persisted and pinned once.
export function loadMusicXml(url: string): Promise<string> {
  const hit = xmlCache.get(url);
  if (hit) {
    // Refresh recency (Map preserves insertion order — oldest is first).
    xmlCache.delete(url);
    xmlCache.set(url, hit);
    return hit.text;
  }
  const pending = (async () => {
    const persisted = await readPersistedXml(url);
    if (persisted != null) return persisted;
    // Downloaded-for-offline pieces live in a non-evicting bucket keyed by URL —
    // consult it before the network so a saved piece opens offline (and never
    // silently loses its "downloaded" guarantee to LRU eviction of the view cache).
    const pinned = await useDownloads.getState().pinnedXml(url);
    if (pinned != null) return pinned;
    const r = await fetch(url);
    if (!r.ok) throw new Error(`could not load MusicXML (${r.status})`);
    const text = await r.text();
    // A 200 that isn't a score (a captive portal's splash, a proxy's HTML error page) must
    // neither reach OSMD as "the piece" nor be persisted under its URL — the durable tier
    // is read before the network with no TTL, so one bad body would otherwise brick this
    // score until the FIFO happened to evict it. (xmlStore refuses it too; failing here
    // gives the reader a plain message instead of OSMD's parse error.)
    if (!looksLikeMusicXml(text)) throw new Error("the server did not return MusicXML");
    void writePersistedXml(url, text); // persist for future launches (fire-and-forget)
    return text;
  })();
  pending.catch(() => xmlCache.delete(url));
  const entry: XmlEntry = { text: pending, chars: 0 };
  xmlCache.set(url, entry);
  // The size is only known once the body is in hand, so the budget is applied THEN — measuring
  // the map while a multi-MB fetch is still in flight would let it through unweighed.
  void pending
    .then((text) => {
      entry.chars = text.length;
      trimToBudget(xmlCache, XML_CACHE_MAX, XML_CACHE_MAX_CHARS, (e) => e.chars);
    })
    .catch(() => {});
  trimToBudget(xmlCache, XML_CACHE_MAX, XML_CACHE_MAX_CHARS, (e) => e.chars);
  return pending;
}

/**
 * Forget a URL's MusicXML in BOTH tiers — the session map and the durable store — for the
 * one verdict the fetch-time sniff can't give: OSMD refusing to parse what came back. Left
 * in place, that body would be served from disk on every open of the piece, forever.
 */
export function evictMusicXml(url: string): void {
  xmlCache.delete(url);
  void evictPersistedXml(url);
}

/**
 * Cache the RENDERED sheet (OSMD's SVG markup) by URL, so reopening a score paints
 * instantly instead of re-parsing + re-laying-out on the phone (the ~1-2s "rerender").
 * Visual only: OSMD still spins up behind the snapshot to restore interactivity
 * (tap-a-note, cursor), then we drop it. LRU-bounded — rendered SVGs are large.
 *
 * The natural SIZE is cached alongside the markup now that the sheet sits inside a scaled
 * layer: the layer has to be sized before the snapshot can be positioned, and without the
 * remembered size the instant paint would appear at the wrong scale for a frame — which
 * defeats the point of having it.
 */
interface RenderSnapshot {
  html: string;
  width: number;
  height: number;
}
const renderCache = new Map<string, RenderSnapshot>();
const RENDER_CACHE_MAX = 20;
/**
 * …and the size budget that makes the count mean something. One entry is the markup for a WHOLE
 * engraved score, so twenty of them is unbounded in the way that matters: the map is module
 * scope, nothing releases it on unmount, and the sign-out purge is its only caller
 * (`clearScoreCaches`). Sized to hold several ordinary pieces — the instant re-open this cache
 * exists for is worth a few MB — while a browse through twenty parts evicts as it goes.
 */
const RENDER_CACHE_MAX_CHARS = 16_000_000;
/** Keep a render as the instant-reopen snapshot — only if it drew (see `isDrawnSnapshot`);
 *  a blank one would be painted with the spinner skipped on the next open. */
function cacheRender(key: string, snap: RenderSnapshot): void {
  if (!isDrawnSnapshot(snap.html, snap.height)) return;
  renderCache.delete(key);
  renderCache.set(key, snap);
  trimToBudget(renderCache, RENDER_CACHE_MAX, RENDER_CACHE_MAX_CHARS, (s) => s.html.length);
}

/**
 * Forget every cached score — both in-memory maps and the durable tier.
 *
 * For the sign-out purge (library/purgeLibrary.ts). All three caches are keyed by URL
 * rather than by account, so on a shared device they handed the next student the scores
 * the previous one had open — the in-memory pair within the same app run, the durable one
 * for good.
 */
export function clearScoreCaches(): void {
  xmlCache.clear();
  renderCache.clear();
  void clearPersistedXml();
}

/**
 * Renders MusicXML with OpenSheetMusicDisplay onto a frozen, paginated page, with a
 * transform-based zoom, an overlay highlight on flagged measures, an optional playback
 * cursor + tap-to-seek, and an optional marks layer.
 *
 * The page renders on a white canvas regardless of app theme so notation stays legible.
 */
export const ScoreView = forwardRef<ScoreViewHandle, ScoreViewProps>(function ScoreView({
  musicXmlUrl,
  musicXml,
  flaggedMeasures = NO_FLAGS,
  cursorBeat,
  onSeekBeat,
  sectionBeats,
  seekOnTap = true,
  autoFit = false,
  previewOnly = false,
  onRequestFullscreen,
  breakOverrides = NO_OVERRIDES,
  engravingUnits = FROZEN_PAGE_WIDTH_UNITS,
  annotation,
  immersive = false,
  spreadInLandscape = false,
  onPageInfo,
  onRendered,
  onDerivedSize,
}: ScoreViewProps, ref) {
  const tf = useTf();
  // Content key (not array identity) so an inline `flaggedMeasures={[]}` from a
  // parent that re-renders every frame (e.g. during live play) doesn't reload OSMD.
  const flaggedKey = flaggedMeasures.join(",");
  const hostRef = useRef<HTMLDivElement>(null);
  const snapshotRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const osmdRef = useRef<OpenSheetMusicDisplay | null>(null);
  const loadedRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  /** Parse+first-layout progress behind the immersive render cover (inline keeps the skeleton). */
  const [progress, setProgress] = useState<RenderProgress>({ value: 0 });
  /**
   * Has a Pencil ever touched this device? Reactive state (not a ref) precisely so the tool bar
   * can hide its ✋ read button and the marks overlay can hand scrolling back to the finger the
   * instant a Pencil first lands. One-way and persisted — see `penRouting.ts` for why the latch is
   * the right shape and why there is no earlier signal to use.
   */
  // A Pencil is a device-global fact (see penPresence.ts), not a per-open one — otherwise opening
  // each new piece re-shows the ✋ button even with a Pencil already in use.
  const penSeen = usePenPresence((s) => s.seen);
  // Routing asks "is the Pencil the writing tool right now", which is `penMode` — user-revocable,
  // because no API reports a Pencil being put down. `penSeen` only decides whether the toggle that
  // revokes it is worth showing. See `library/layout/penPresence.ts`.
  const penMode = usePenPresence((s) => s.penMode);
  const setPenMode = usePenPresence((s) => s.setPenMode);
  /**
   * Latch that a Pencil is present — and ONLY that. `PdfReader.notePenSeen`'s rule, ported here.
   *
   * It used to also arm a writer through `onToolChange`, so the first pen contact on a sheet in
   * read mode entered marking mode on its own. That is the raster reader's fixed bug ("the pen
   * writes even though the annotation tool isn't on") in the notation reader: the shell's tap
   * handler stands down while marking, so the Pencil's tap — which on the finger simply toggles
   * the top/bottom banners — instead popped the size-lock consent and flipped the mode, and every
   * pen tap after it drew. Writing is now the same single visible choice as in the PDF reader: the
   * ✎ button. What the latch still drives is the finger/pen split — the ✋ read button drops and
   * the ✐ toggle appears (see `penPresence.penMode`).
   */
  const notePenSeen = (): void => {
    usePenPresence.getState().note();
  };
  /**
   * The Pencil is ON THE GLASS — the sighting, plus the one thing a sighting may not do: hand the
   * writing over, demoting a finger that was armed as the writer.
   *
   * Kept separate from `notePenSeen` because the difference is the whole rule. A HOVER latches the
   * sighting (an M-series Pencil emits pen moves from above the glass, and dropping the ✋ as it
   * approaches is right), but must never take finger-drawing away — a Pencil resting beside the
   * iPad would revoke the toggle seconds after the user asked for it. A CONTACT is the user
   * choosing the pen. So: hovers call `notePenSeen`, downs call this. See `notePenContact`.
   */
  const notePenWriting = (): void => {
    notePenContact("pen");
  };
  /**
   * Is a FINGER the navigator right now — a tool is armed AND a Pencil is in use, so the pen owns
   * drawing on the overlay (which is `touch-action: none`, see MarkOverlay) and a touch can no
   * longer scroll the sheet natively? When true the wrap's own touch listeners pan and pinch the
   * sheet by hand; when false (read mode, or a finger-only session where the finger draws) they
   * stand down and native scroll / finger drawing behave exactly as before. A ref because those
   * listeners are registered once and must read the latest value without re-subscribing.
   */
  const navByFingerRef = useRef(false);
  navByFingerRef.current = !!annotation && annotation.tool !== "select" && penMode;
  /**
   * Freeze the sheet only when the FINGER IS THE WRITER — `fingerDrawLock`, the same predicate
   * PdfReader's scroll lock and zoom gates share. Two regimes (Ken, matching PdfReader):
   *   - Draw-with-finger ON (`penMode` off): a finger's drag is a STROKE, so the sheet must hold
   *     completely still — the `marking` class kills native scroll and this ref stands the
   *     hand-driven turn down.
   *   - Pencil writes, finger navigates (`penMode` on): the finger keeps its full navigation —
   *     flick turns included. The blanket toolArmed freeze killed those flicks; the pen itself
   *     never triggers a turn anyway (`fingers()` filters stylus touches out of the gesture).
   */
  const toolArmed = !!annotation && annotation.tool !== "select";
  const fingerWrites = fingerDrawLock(toolArmed, penMode);
  const toolArmedRef = useRef(false);
  toolArmedRef.current = fingerWrites;
  /** The RAW armed signal (any tool, whichever pointer is the writer) for the wrap's stylus
   *  scroll guard below — with a tool armed the pen is a WRITER wherever it lands, so its native
   *  scroll must die even where the marks overlay is not under it. A ref for the once-registered
   *  touch listeners. */
  const annotToolArmedRef = useRef(false);
  annotToolArmedRef.current = toolArmed;
  /**
   * True while the marks overlay has a stroke under THE PEN. The wrap's own touch listeners read
   * it to STAND DOWN for the stroke's duration: a resting palm reaches those listeners as a
   * one-finger touch and would start a hand-driven pan that scrolls the sheet out from under the
   * Pencil, which iOS punishes with a `pointercancel` that breaks the line. A ref because the
   * listeners are registered once and must see the latest value without re-subscribing.
   *
   * A FINGER-drawn stroke deliberately does NOT raise it, which is what lets a second finger pinch
   * to zoom while "Draw with finger" is on: there is no line to protect from a palm, because the
   * overlay abandons that stroke the instant the second finger lands (`secondFingerNavigates`).
   * Ordering-proof both ways — whichever of `touchstart` and `pointerdown` WebKit delivers first,
   * this flag was already false.
   */
  const penStrokeActiveRef = useRef(false);
  /** The same signal as re-rendering STATE, for the wrap's `marking` class: touch-action is
   *  resolved when a touch STARTS, so the freeze must already be in the DOM when a palm lands
   *  mid-stroke — a ref cannot re-render it on. */
  const [penStrokeLive, setPenStrokeLive] = useState(false);

  /**
   * The engraving units the frozen layout is ACTUALLY rendered at — the prop is only the seed.
   *
   * They part company when the user has custom page turns: the size is then DERIVED to fit their
   * fullest page (`deriveUnits` below), so every frozen-layout call site reads this state, not the
   * `engravingUnits` prop. A preset change remounts the reader (the shell keys on size), so this
   * re-seeds from the new prop at mount and needs no in-place reset for that case. A ref shadows it
   * for the render path and the derive, which run outside React's state timing.
   */
  const [effectiveUnits, setEffectiveUnits] = useState(engravingUnits);
  const effectiveUnitsRef = useRef(effectiveUnits);
  effectiveUnitsRef.current = effectiveUnits;
  // The prop, as a ref, so the derive can snap back to the preset when overrides clear without
  // taking `engravingUnits` as a dependency everywhere.
  const propUnitsRef = useRef(engravingUnits);
  propUnitsRef.current = engravingUnits;

  // The frozen rendering's own pixel size — what the scaled layer is sized from.
  const [natural, setNatural] = useState({ width: frozenPageWidthPx(effectiveUnits), height: 0 });
  /** Mirror for the pinch's per-frame imperative writes — a rAF handler cannot read state. */
  const naturalRef = useRef(natural);
  naturalRef.current = natural;
  /** The SIZER (scroll footprint) and the SCALED LAYER, for the same imperative writes: a pinch
   *  re-rendering React per frame re-placed every mark and page box at 120Hz — the reported lag
   *  and "shaking". The pinch now writes transform/size/scroll directly and commits ONE setView
   *  when the fingers lift. */
  const sizerRef = useRef<HTMLDivElement>(null);
  const scaledLayerRef = useRef<HTMLDivElement>(null);
  /**
   * The scrollport ACROSS the turn axis, in on-screen px — what the sheet must be centered in.
   *
   * ALONG the axis the slot arithmetic centers each turn unit (see `slotLeadIn`); ACROSS it the
   * sizer's `auto` margins do it — but those only work on the INLINE axis. Turning sideways makes
   * the cross axis the BLOCK one, where `auto` resolves to 0 and the page hangs from the top of the
   * port with the whole leftover below it. Measured in `refit` (the one place that reads the box)
   * and read back during render for the sizer's top margin. Twin of `PerPageScoreView`'s.
   */
  const availCrossRef = useRef(0);
  // The engraved geometry, rebuilt once per real render (never per zoom — that is the point).
  const [frozen, setFrozen] = useState<FrozenSnapshot | null>(null);
  const frozenRef = useRef<FrozenSnapshot | null>(null);
  // Transform scale, and the scale at which the page exactly fits the container's width.
  const [view, setView] = useState(1);
  const [fit, setFit] = useState(1);
  const viewRef = useRef(1);
  const fitRef = useRef(1);
  /**
   * The user's zoom, remembered as a MULTIPLE of page-fit rather than as an absolute scale.
   * That is what makes a rotation or a split-screen resize keep the zoom the user chose:
   * the container changes, the page-fit scale changes with it, and "1.5x page width" still
   * means the same thing on screen. Storing an absolute scale would re-zoom the sheet every
   * time the window moved.
   */
  const userFactorRef = useRef(1);
  const preFitFactorRef = useRef<number | null>(null);
  const [pageSizePx, setPageSizePx] = useState({
    width: frozenPageWidthPx(effectiveUnits),
    height: 0,
  });
  // Mirror of the frozen page size for the scroll-alignment layout effect, which runs off an
  // `alignTick` bump (not off `pageSizePx`) and must read the current value without depending on it.
  const pageSizePxRef = useRef(pageSizePx);
  pageSizePxRef.current = pageSizePx;
  /**
   * Bumped after a SETTLED rotation/resize re-fit to trigger the one-page scroll snap. A tick
   * (rather than doing the snap inline in the resize handler) is what guarantees the snap runs in
   * a layout effect AFTER React has resized the scaled layer to the new fit — measuring the scroll
   * against the old size would land it on the wrong page.
   */
  const [alignTick, setAlignTick] = useState(0);
  /**
   * The page the reader was on when a rotation/resize burst STARTED, latched before anything
   * re-fits. See the resize effect: this is the only value that survives the rescale intact —
   * `scrollTop` does not, so the snap cannot re-derive it afterwards. Null = no burst in flight.
   */
  const preRotatePageRef = useRef<number | null>(null);
  /** The wrap's box at the last SETTLED fit — what tells a rotation from a keyboard (wrapBox.ts). */
  const fittedBoxRef = useRef<WrapBox | null>(null);

  /**
   * The page-break editor, keyed by the score's own URL.
   *
   * No new prop, deliberately: `musicXmlUrl` already identifies the piece, is stable across
   * sessions, and is absent exactly where the editor makes no sense — a generated scale
   * (`musicXml`) has nowhere to persist an edit TO and no user who would want one. So the
   * editor turns itself on for library pieces and stays out of the way everywhere else.
   *
   * It is also suppressed on the live stage (`autoFit`) and in previews: repaginating the
   * score under a player mid-performance is the one moment this feature must not fire.
   */
  const breakScoreId = !previewOnly && !autoFit ? (musicXmlUrl ?? null) : null;
  const [showBreaks, setShowBreaks] = useState(false);
  const [breakContext, setBreakContext] = useState<BreakContext | null>(null);
  /** Why the page turns are read-only (a score too long to re-paginate), or null when editable. */
  const [breakLockedReason, setBreakLockedReason] = useState<string | null>(null);
  const [storedOverrides, setStoredOverrides] = useState<BreakOverrides>(EMPTY_OVERRIDES);
  useEffect(() => {
    setStoredOverrides(breakScoreId ? loadOverrides(breakScoreId) : EMPTY_OVERRIDES);
    setShowBreaks(false);
  }, [breakScoreId]);
  // The editor's stored edits win where it is available; the prop remains the way a caller
  // that manages its own pagination (tests, a future teacher view) drives this.
  const effectiveOverrides = breakScoreId ? storedOverrides : breakOverrides;

  // Latest props as refs, so the one render path below can stay stable (identity-wise).
  const flaggedRef = useRef(flaggedMeasures);
  flaggedRef.current = flaggedMeasures;
  const cursorBeatRef = useRef(cursorBeat);
  cursorBeatRef.current = cursorBeat;
  const overridesRef = useRef(effectiveOverrides);
  overridesRef.current = effectiveOverrides;
  // The resolved layout facts (first/last measure, publisher + computed breaks), as a ref the
  // derive reads. Mirrored every render AND set imperatively at each pagination pass (below), so a
  // derive fired synchronously right after a render already sees the fresh context.
  const breakContextRef = useRef(breakContext);
  breakContextRef.current = breakContext;
  const onDerivedSizeRef = useRef(onDerivedSize);
  onDerivedSizeRef.current = onDerivedSize;
  /**
   * RAW page capacity, measured from the FIRST (pre-break) render and remembered with the units it
   * was measured at. This is the anchor the derive scales by units² — deliberately NOT the live
   * `frozen.measuresOnFirstPage`, which once the user's breaks are injected reports how many
   * measures THEIR first page holds (a fixed count OSMD is forced to), never how many WOULD fit.
   * Capturing capacity while page 0 still paginates by OSMD's own rule is the only honest read of
   * it, and it is a property of the score at the preset units, so it survives every re-derive.
   */
  const rawCapRef = useRef<{ units: number; capacity: number } | null>(null);
  /**
   * OSMD's natural page turns at this size — captured ONCE from the un-injected first render (the
   * immersive reader's default layout and the stable base the user's own edits resolve against).
   * A ref, not derived per pass: re-reading it from a later, already-injected render would fold the
   * user's own breaks into the "base" and make the same overrides resolve differently each edit.
   */
  const naturalBreaksRef = useRef<number[]>([]);
  /** Re-renders charged to the current break edit (see `MAX_DERIVE_ITERS`); reset when they change. */
  const deriveIterRef = useRef(0);
  /** Last size reported to `onDerivedSize`, so a settled derive fires it once, not per render. */
  const lastDerivedRef = useRef<string | null>(null);
  /** The XML this render came from, so re-paginating never re-fetches. */
  const xmlRef = useRef<string | null>(null);
  /** Which override set the current pagination reflects — see the repaginate effect. */
  const appliedBreaksRef = useRef<string | null>(null);
  /** The document OSMD is actually holding, which is not the pristine XML once we inject. */
  const loadedXmlRef = useRef<string | null>(null);
  // In-flight progressive (chunked) render of the initial load, so an unmount can supersede
  // it instead of racing it.
  const progressiveRef = useRef<ProgressiveRender | null>(null);
  const autoFitRef = useRef(autoFit);
  const prevAutoFitRef = useRef(autoFit);

  // Self-healing render retry — see RENDER_MAX_RETRIES.
  const renderRetryRef = useRef<{ raf: number; tries: number } | null>(null);
  const relayoutRef = useRef<() => void>(() => {});
  // Scroll position to apply after the scaled layer has been re-sized by React (see the
  // layout effect below). Set by the pinch handler, which changes the scale and the scroll
  // offset together and must not have the browser clamp the offset against a stale size.
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null);
  const pinchActiveRef = useRef(false);
  /**
   * Until when (`performance.now()` ms) playback's cursor-follow must NOT scroll. The
   * reading-fit turn gesture owns the viewport from touch-down through its settle animation,
   * and the per-beat `scrollIntoView` would otherwise yank the sheet out from under the finger
   * mid-flick — two animators tugging at one scroller, the exact fight `PdfReader` documents.
   * Infinity while the finger is down; release + `TURN_SETTLE_MS` while a settle animates; 0
   * whenever nothing user-driven is in flight. A ref because the touch handlers that write it
   * are registered once and the cursor effect must read it without depending on it.
   */
  const followHoldUntilRef = useRef(0);

  /** Has OSMD actually drawn notation into the host — a sized SVG — as opposed to a
   * cleared/degenerate render that shows as a blank sheet? */
  const hasRenderedContent = useCallback((): boolean => {
    const host = hostRef.current;
    if (!host) return false;
    // offsetHeight, not getBoundingClientRect: the host sits inside a CSS-scaled layer, so a
    // client rect would report the ZOOMED size and a heavily zoomed-out but perfectly good
    // render could measure under a pixel and be mistaken for a blank sheet. Layout metrics
    // ignore transforms, which is exactly the question being asked here.
    return host.querySelector("svg") !== null && host.offsetHeight > 1;
  }, []);

  const clearRetry = useCallback(() => {
    if (renderRetryRef.current) cancelAnimationFrame(renderRetryRef.current.raf);
    renderRetryRef.current = null;
  }, []);

  /**
   * Why the last `osmd.render()` threw, if it did.
   *
   * Kept rather than reported, because one throw is not a failure — the retry below exists
   * because a render into a container that is momentarily zero-sized (the live stage taking
   * over) heals on the next frame. It becomes the message only once the budget is spent, which
   * is also the only moment at which the cause is worth showing.
   */
  const renderErrorRef = useRef<string | null>(null);

  const scheduleRetry = useCallback(() => {
    const prev = renderRetryRef.current;
    const tries = (prev?.tries ?? 0) + 1;
    if (prev) cancelAnimationFrame(prev.raf);
    if (tries > RENDER_MAX_RETRIES) {
      renderRetryRef.current = null; // gave it enough frames
      // "Keep the last good paint" is only true when there IS one — on a re-render of a score
      // already on screen. On a first load that never drew, saying nothing leaves a blank white
      // sheet with no spinner, no message and nothing to distinguish it from a score still
      // loading: rotating the device re-runs the same failure and the only way out is to close
      // the reader. Say it instead, and say the cause where OSMD gave one.
      if (!hasRenderedContent()) {
        setError(renderErrorRef.current ?? "nothing was drawn after several attempts");
      }
      return;
    }
    const raf = requestAnimationFrame(() => relayoutRef.current());
    renderRetryRef.current = { raf, tries };
  }, [hasRenderedContent]);

  /** Commit a transform scale, clamped to the factor range around the page-fit scale. */
  const applyView = useCallback((scale: number) => {
    const v = clampView(scale, fitRef.current);
    viewRef.current = v;
    setView(v);
  }, []);

  /** `syncTouchAction`, published out of the gesture effect so the imperative fit path (and every
   *  render) can re-ask it — see its own comment for why the answer has to be standing before a
   *  touch arrives rather than written once one has. */
  const syncTouchActionRef = useRef<(() => void) | null>(null);

  // TEMP DEBUG — remove after device verification of the flick gate + filmstrip jump.
  // Writes the live gesture-gate inputs where the shell's overlay (FullscreenScore) can
  // show them on the glass; the two failures reproduce only on hardware.
  const dbg = (patch: Record<string, unknown>): void => {
    const w = window as unknown as { __readerDbg?: Record<string, unknown> };
    w.__readerDbg = { ...(w.__readerDbg ?? {}), ...patch, t: Date.now() };
  };

  // ---- two-page spread (immersive landscape only — see `spreadInLandscape`) ------------
  /**
   * Which way this reader TURNS — the player's Settings choice, which the PDF reader has always
   * honoured and scores did not. The accessors below carry it: the scroll offset along the axis,
   * and a touch's travel along it. `pageSnap`'s physics stays axis-free — it is a list of stops
   * and a position either way.
   */
  const turnAxis = useSheetPrefs((st) => st.direction);
  // Immersive-gated: the INLINE surfaces (detail-page preview, live stage) have no page turns to
  // orient — laying THEIR pages in a sideways row would break the preview's first-line clip and
  // the live stage's vertical auto-scroll. Only the fullscreen reader follows the setting.
  const horizontal = immersive && turnAxis === "horizontal";
  /** For the once-registered touch listeners, which must read the latest value without re-subscribing. */
  const horizontalRef = useRef(horizontal);
  horizontalRef.current = horizontal;
  const readScroll = useCallback(
    (w: HTMLElement): number => (horizontalRef.current ? w.scrollLeft : w.scrollTop),
    [],
  );
  const writeScroll = useCallback((w: HTMLElement, v: number): void => {
    if (horizontalRef.current) w.scrollLeft = v;
    else w.scrollTop = v;
  }, []);
  const fingerPos = useCallback(
    (t: Touch): number => (horizontalRef.current ? t.clientX : t.clientY),
    [],
  );

  /** How many pages the last render produced. State, not a ref: sideways the HOST's width depends
   *  on it, and a ref cannot re-render the layout that depends on it. */
  const [pageCount, setPageCount] = useState(1);
  /**
   * One SCROLLPORT along the turn axis, in canonical px — the SLOT each turn unit (a page, or a
   * spread's open book) must occupy so the next unit can never peek into this one's screen. The
   * first attempt measured it against the padding-subtracted fit box, which in the common portrait
   * fit collapses to the page itself and the next page's clef stays visible in the padding zone —
   * the port is the honest measure. Computed in `refit` (where the fit is known); `slotTick`
   * re-runs the measure pass when it moves. A ref + tick rather than plain state because the
   * gesture listeners and `applySpreadStyles` read it outside render.
   */
  const slotAlongRef = useRef(0);
  const [slotTick, setSlotTick] = useState(0);
  /** The minimum visible seam between two turn units, canonical px — the floor under the slot.
   *  BETWEEN turn units only: the two leaves INSIDE one open book touch (see `spreadWidePx`). */
  const PAGE_SEAM_PX = 16;
  /**
   * The scroller's LEADING padding along the turn axis, canonical px — what `slotLeadIn` gives back.
   * Sideways it is 0 (the wrap zeroes its own left/right padding); up-down it is `.score-wrap`'s
   * 12px. Measured in `refit`, never assumed, so no constant has to track the stylesheet.
   */
  const slotPadRef = useRef(0);
  /**
   * How far into its slot a turn unit is shifted so it sits CENTERED — the PDF reader's
   * presentation — instead of flush against the slot's leading edge. Half the slot's leftover,
   * floored, less the padding the content already starts inside of.
   * ONE function feeds the margins (`applySpreadStyles`), the flick grid (`turnStops` subtracts it
   * back out — a stop is a SLOT start, so landing on one shows the unit centered) and every jump
   * (`scrollToPage`, the rotation restore), so the three can never disagree about where a slot is.
   *
   * BOTH AXES. Up-down used to return 0 and leave the page hanging from the top of its slot with the
   * whole leftover below it, so flipping the turn mode visibly jumped the sheet up and down; the two
   * arrangements have to place a page identically, because the flip is a display change and nothing
   * about the music moved. The padding term is why up-down is corrected rather than zeroed like
   * sideways: zeroing would grow `availH` and change the FIT, so the modes would disagree about how
   * big a page is — trading one jump for another.
   */
  const slotLeadIn = useCallback((): number => {
    const slot = slotAlongRef.current;
    if (!(slot > 0)) return 0;
    const pageW = frozenPageWidthPx(effectiveUnitsRef.current);
    // A spread's opening is two leaves WIDE but still one page TALL — only sideways does the unit grow.
    const unit = horizontalRef.current
      ? spreadRef.current
        ? spreadWidePx(pageW)
        : pageW
      : pageW * FROZEN_PAGE_ASPECT;
    const seam = Math.max(PAGE_SEAM_PX, Math.round(slot - unit));
    return Math.max(0, Math.floor(seam / 2) - slotPadRef.current);
  }, []);
  /**
   * The measured page positions along one axis, in the layout's own (unscaled) px.
   *
   * Every "which page is the reader on" and "where does that page start" goes through these
   * rather than through a page-height stride: the immersive arrangement gives each page a SLOT
   * one scrollport long, so its pitch is page plus seam and a uniform stride drifts a seam
   * further short with every page. See `pageAlign`'s measured pair.
   */
  const originsAlong = useCallback(
    (horiz: boolean): number[] =>
      (frozenRef.current?.pageOrigins ?? []).map((o) => (horiz ? o.x : o.y)),
    [],
  );
  const [spreadActive, setSpreadActive] = useState(false);
  const spreadRef = useRef(false);
  const spreadPrefRef = useRef(spreadInLandscape);
  /** Side-by-side (or back to a stack) — CSS on OSMD's page wrappers, nothing re-renders. */
  const applySpreadStyles = useCallback((on: boolean) => {
    const host = hostRef.current;
    if (!host) return;
    // The inline surfaces keep the legacy arrangement exactly — a plain stack, a spread-only row,
    // no seams: their fit/scroll models (first-line clip, live-stage auto-fit) were built on it.
    if (!immersive) {
      host.style.whiteSpace = "";
      const wrapsLegacy = host.querySelectorAll<HTMLElement>('[id^="osmdCanvasPage"]');
      wrapsLegacy.forEach((w) => {
        if (on) {
          w.style.display = "inline-block";
          w.style.verticalAlign = "top";
          w.style.width = `${frozenPageWidthPx(effectiveUnits)}px`;
        } else {
          w.style.display = "";
          w.style.verticalAlign = "";
          w.style.width = "";
        }
        w.style.whiteSpace = "";
        w.style.marginBottom = "";
        w.style.marginRight = "";
        w.style.marginLeft = "";
      });
      return;
    }
    const horiz = horizontalRef.current;
    const pageW = frozenPageWidthPx(effectiveUnits);
    const pageH = pageW * FROZEN_PAGE_ASPECT;
    const slot = slotAlongRef.current;
    // The space AFTER each turn unit that makes its slot one whole scrollport — so the next unit
    // can never peek into this one's screen. Floored at a visible seam: a page taller than the
    // port (the landscape width-fill) still reads as separate sheets.
    const seamAfterPage = Math.max(PAGE_SEAM_PX, Math.round(slot - (horiz ? pageW : pageH)));
    const seamAfterSpread = Math.max(PAGE_SEAM_PX, Math.round(slot - spreadWidePx(pageW)));
    host.style.whiteSpace = horiz ? "nowrap" : "";
    const wraps = host.querySelectorAll<HTMLElement>('[id^="osmdCanvasPage"]');
    wraps.forEach((w, i) => {
      // Inline-block for EVERY arrangement, the vertical stack included (the host is one page wide,
      // so each page wraps to its own line): inline-block margins never collapse, which is what
      // keeps the seams inside `host.offsetHeight` — the `natural` size the sizer, the scaled layer
      // and the marks overlay are all cut from. A collapsed last seam would leave the final stop
      // past `maxScroll` and the last page resting short.
      w.style.display = "inline-block";
      w.style.verticalAlign = "top";
      w.style.width = `${pageW}px`;
      w.style.whiteSpace = horiz ? "normal" : "";
      if (horiz) {
        // Sideways: the slot's leftover is SPLIT around each unit so it sits centered (the lead-in
        // before it, the rest after). In a spread the unit is the open BOOK: the lead precedes the
        // LEFT leaf, the two leaves TOUCH (no gutter — the stacked arrangement has never had one,
        // and one opening should read the same either way), and the remainder follows the RIGHT
        // leaf.
        const lead = slotLeadIn();
        if (on) {
          w.style.marginLeft = i % 2 === 0 ? `${lead}px` : "0px";
          w.style.marginRight = i % 2 === 0 ? "0px" : `${Math.max(0, seamAfterSpread - lead)}px`;
        } else {
          w.style.marginLeft = `${lead}px`;
          w.style.marginRight = `${Math.max(0, seamAfterPage - lead)}px`;
        }
        w.style.marginTop = "";
        w.style.marginBottom = "";
      } else {
        // Stacked (or 2-up rows): the SAME split, turned through 90° — the lead above each page, the
        // rest below, so a page sits centered in its slot exactly as it does sideways and flipping
        // the turn mode moves nothing. Both leaves of a row carry both margins, so the row pitch is
        // still one slot; leaves sit side by side bound by the host's two-page width.
        const lead = slotLeadIn();
        w.style.marginTop = `${lead}px`;
        w.style.marginBottom = `${Math.max(0, seamAfterPage - lead)}px`;
        w.style.marginRight = "";
        w.style.marginLeft = "";
      }
    });
  }, [effectiveUnits, immersive]);

  /**
   * The measured PAGE-TOP snap stops at view scale `v` — one per TURN UNIT (a page, or a whole
   * opening in a spread), in the scroll container's own offsets.
   *
   * Lives out here rather than inside the gesture effect because two things now need the same
   * answer: the settle physics, and the `book` turn (a slot's resting offset is exactly a stop).
   * One definition means the leaf can never land somewhere the settle would not have gone.
   */
  const turnStopsAt = useCallback((v: number): number[] => {
    const all = frozenRef.current?.pageOrigins ?? [];
    const horiz = horizontalRef.current;
    const lead = slotLeadIn(); // the centering shift — a stop is the SLOT start, not the page
    // A turn moves past a whole OPENING. Vertically the spread's two leaves share a `y`, so
    // `snapStops`' epsilon dedupe collapses them for us; laid out across the screen they have
    // different `x` and nothing merges — which would make one flick turn half a book. Keep only
    // the leaf that STARTS each opening, exactly as `pageTurnStops` does for the per-page reader.
    const starts = horiz && spreadRef.current ? all.filter((_, i) => i % PAGES_PER_ROW === 0) : all;
    return snapStops(
      starts.map((o) => Math.max(0, (horiz ? o.x : o.y) - lead)),
      v,
    );
  }, [slotLeadIn]);

  /**
   * HOW a turn animates — the device-local setting the scan reader has always honoured, and the
   * per-page reader since the engraved pages learned to flip. This reader is the third and last
   * surface on it, so the choice finally means the same thing whatever a player opened: a scan, a
   * PDF, or an engraving.
   *
   * Read through a ref by the once-registered touch listeners, like every other live setting here.
   */
  const pageAnim = useReaderPrefs((st) => st.pageAnim);
  const pageAnimRef = useRef(pageAnim);
  pageAnimRef.current = pageAnim;
  /** The stage a `book` turn is played on — see `reader/pageFlip.ts`. */
  const flipLayerRef = useRef<HTMLDivElement>(null);
  const turnRef = useRef<PageTurn | null>(null);
  if (!turnRef.current) {
    // A SLOT here is a turn stop: one page in the single file, a whole opening in a spread. The
    // page elements are OSMD's own wrappers, read out of the DOM rather than tracked — the turn
    // only needs them for the instant it clones them, and OSMD owns them between renders.
    turnRef.current = createPageTurn(() => {
      const layer = flipLayerRef.current;
      const wrap = wrapRef.current;
      const host = hostRef.current;
      if (!layer || !wrap || !host) return null;
      const stops = turnStopsAt(viewRef.current);
      if (!stops.length) return null;
      const cards = [...host.querySelectorAll<HTMLElement>('[id^="osmdCanvasPage"]')];
      const spread = spreadRef.current;
      return {
        layer,
        host: wrap,
        axisHorizontal: horizontalRef.current,
        // An open book even on a row holding one page — a lone final leaf is a missing page, not a
        // different layout. See `spineOfSlot`.
        twoUp: spread,
        // Clamped, so a turn asked for past either cover measures a zero-length arc and never
        // arms — the covers are dead ends rather than a special case.
        offsetOf: (slot) => stops[Math.min(Math.max(slot, 0), stops.length - 1)] ?? 0,
        pagesIn: (slot) => {
          if (slot < 0 || slot >= stops.length) return null;
          const inSlot = spread
            ? [cards[slot * PAGES_PER_ROW], cards[slot * PAGES_PER_ROW + 1]]
            : [cards[slot]];
          const got = inSlot.filter(Boolean);
          return got.length ? got : null;
        },
        decoratePage: (copy, original) =>
          decoratePageWithMarks(copy, cards.indexOf(original), frozenRef.current?.pageOrigins ?? [], scaledLayerRef.current),
      };
    });
  }
  const flip = turnRef.current;
  /** Which turn stop a scroll offset belongs to — the stops are not evenly spaced (a lone final
   *  page makes a shorter last opening), so this is a nearest-stop search, not a division. */
  const slotOfScroll = useCallback(
    (offset: number): number => nearestStop(turnStopsAt(viewRef.current), offset),
    [turnStopsAt],
  );

  /**
   * Recompute the page-fit scale for the current container, and re-derive the view from it.
   *
   * This is what a resize now costs: two `clientWidth` reads and a division. The old code ran
   * a full OSMD re-layout here (via `useOsmdResize`) because the layout depended on the
   * container width; it no longer does.
   */
  const refit = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const cs = window.getComputedStyle(wrap);
    const padLeft = parseFloat(cs.paddingLeft) || 0;
    const padTop = parseFloat(cs.paddingTop) || 0;
    const availW = wrap.clientWidth - padLeft - (parseFloat(cs.paddingRight) || 0);
    const availH = wrap.clientHeight - padTop - (parseFloat(cs.paddingBottom) || 0);
    const pageFit = fitPageScale(availW, effectiveUnits);
    if (pageFit == null) return;
    if (autoFitRef.current) {
      // The live stage still fits to width and lets a long score scroll under the cursor —
      // its floor is the width fit, unchanged.
      fitRef.current = pageFit;
      setFit(pageFit);
      const content = fitContentScale(availW, availH, frozenRef.current?.firstPageContent ?? null);
      // Only ever ENLARGES — see `liveStageScale`. A long score stays at reading size and
      // scrolls under the cursor rather than being shrunk to fit the stage.
      applyView(liveStageScale(pageFit, content));
      return;
    }
    // A PREVIEW fits the WIDTH and is clipped to its first line (see `firstSystemBand`). The
    // reading fit below would contain a whole A4 page in an inline box a third of a screen
    // tall — the entire first page at a size nobody can read, which is not a preview of the
    // music but a thumbnail of the paper. The fit is LOCKED: no zoom bar, no pinch (both are
    // gated off previewOnly), and no remembered factor — the clipped window is sized for
    // exactly one line at width fit, so any other scale shows a cropped fragment.
    if (previewOnly) {
      fitRef.current = pageFit;
      setFit(pageFit);
      userFactorRef.current = 1;
      applyView(pageFit);
      return;
    }
    // The spread decision lives here because this is where the viewport is measured. Flipping
    // it re-arranges the page WRAPPERS (CSS only — the engraving never re-renders); the layout
    // effect below applies the new arrangement, re-measures, and calls back — so hand over.
    const wantSpread =
      immersive &&
      spreadPrefRef.current &&
      availW > availH &&
      (frozenRef.current?.pageOrigins.length ?? 0) > 1;
    if (wantSpread !== spreadRef.current) {
      setSpreadActive(wantSpread);
      return;
    }
    // The reading fit — one rule, stated and tested in `readingFitScale`: the immersive reader
    // contains a whole page (or a spread, or fills the width sideways-turning); every INLINE
    // surface fits the WIDTH, because an inline box's height is the sheet's own output and
    // measuring it feeds the fit its own result (see that function — it is what crashed Scales).
    //
    // The half-page fit is VERTICAL-ONLY. It deliberately makes the page taller than the glass and
    // relies on a one-finger drag scrolling freely DOWN it (`turnHalfPageActive`), with only a
    // flick turning. Turning sideways, the turn gate measures the viewport across, where the stop
    // pitch is one page width — so the whole-page regime always wins, every one-finger drag is
    // claimed as a turn, and the bottom of a too-tall page can never be reached. Sideways therefore
    // fits the WHOLE page: one screen, one page, nothing stranded below the fold.
    const readFit =
      readingFitScale(
        { immersive, spread: wantSpread, horizontal },
        availW,
        availH,
        effectiveUnits,
      ) ?? pageFit;
    fitRef.current = readFit;
    setFit(readFit);
    // What the CROSS axis has to give — the sizer's top margin centers the sheet in it when the
    // turn axis is sideways (see `availCrossRef`); the inline axis is `margin: 0 auto`'s job.
    availCrossRef.current = horizontalRef.current ? availH : availW;
    // The slot: one scrollport along the turn axis at this fit — see `slotAlongRef`. Guarded so a
    // sub-pixel drift cannot ping-pong with the re-measure it triggers.
    const port = horizontalRef.current ? wrap.clientWidth : wrap.clientHeight;
    const slot = readFit > 0 ? Math.round(port / readFit) : 0;
    // The leading padding the centering lead gives back (see `slotPadRef`), in the same canonical px
    // the slot is in. Set BEFORE the tick below, so the re-measure it triggers reads the pair.
    const pad = readFit > 0 ? Math.round((horizontalRef.current ? padLeft : padTop) / readFit) : 0;
    const padMoved = pad !== slotPadRef.current;
    slotPadRef.current = pad;
    if (Math.abs(slot - slotAlongRef.current) > 0.5 || padMoved) {
      slotAlongRef.current = slot;
      setSlotTick((t) => t + 1);
    }
    applyView(readFit * userFactorRef.current);
    // The fit moved, so the turn gate may have — and a fit that lands on the same view number
    // renders nothing to re-ask it (see `syncTouchAction`).
    syncTouchActionRef.current?.();
  }, [applyView, immersive, previewOnly, effectiveUnits, horizontal]);

  // ---- page info for a wrapping shell (counter + filmstrip) -------------------
  const onPageInfoRef = useRef(onPageInfo);
  onPageInfoRef.current = onPageInfo;
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;
  const lastPageInfoRef = useRef<{ count: number; current: number; spread: boolean } | null>(null);
  /**
   * The turn axis the pages are currently ARRANGED along, and the page to put back once they have
   * been re-arranged along a new one — see the flip effect. The latch is deliberately scoped to
   * one flip (dropped on the next frame) so a later re-measure for some unrelated reason — a new
   * score, a re-slice — can never drag the reader to a page it left behind.
   */
  const axisAppliedRef = useRef(horizontal);
  const axisKeepPageRef = useRef<number | null>(null);
  const axisKeepRafRef = useRef(0);
  /**
   * LATCH THE PAGE IN RENDER, not in the flip effect — because by the time that effect runs, the
   * page it wants to keep has already been overwritten with 0.
   *
   * `refit` closes over `horizontal`, so flipping the axis gives it a new identity, and that makes
   * the SPREAD effect (which lists it as a dependency) re-run in the same commit — before the axis
   * effect, because it is declared first. Its `reportPageInfo()` measures the reader against an
   * arrangement that has just been re-laid along the other axis, where the offset it reads is the
   * 0 that axis has sat at all along. That report writes `lastPageInfoRef`, so the axis effect then
   * latched page 0 and dutifully parked the reader on the first page — the exact teleport the latch
   * exists to prevent. Measured: on page 3 of 5, `latch=0` and `parked -> 0`, both flips.
   *
   * Render runs before every layout effect of its commit, so the value read here is the last report
   * from the arrangement being LEFT, which is the one worth keeping. Idempotent (the guard clears
   * itself), so React's double-invoked render in StrictMode cannot double-latch.
   */
  if (axisAppliedRef.current !== horizontal) {
    axisAppliedRef.current = horizontal;
    axisKeepPageRef.current = lastPageInfoRef.current?.current ?? null;
  }
  /** Report {count, current, spread} when any changes. Cheap enough to be the scroll handler. */
  const reportPageInfo = useCallback(() => {
    const cb = onPageInfoRef.current;
    const wrap = wrapRef.current;
    const origins = frozenRef.current?.pageOrigins ?? [];
    const count = origins.length;
    if (!cb || !wrap || count === 0) return;
    const scale = viewRef.current;
    if (!(scale > 0)) return;
    // Nearest measured page top — works for the stack AND the spread (where a row's two
    // pages share a top, and the strict `<` keeps the LEFT one as "current").
    let current = 0;
    let best = Infinity;
    for (let i = 0; i < count; i++) {
      const o = origins[i];
      if (!o) continue;
      const d = Math.abs(
        Math.max(0, (horizontalRef.current ? o.x : o.y) - slotLeadIn()) * scale - readScroll(wrap),
      );
      if (d < best - 1e-6) {
        best = d;
        current = i;
      }
    }
    // The arrangement rides along so the shell can reconstruct the facing leaf — see `onPageInfo`.
    // It is part of the dedup key too: a rotation can flip the spread while the reader stays on the
    // same page, and a report suppressed there would strand the strip's highlight in the previous
    // orientation's shape.
    const spread = spreadRef.current;
    const last = lastPageInfoRef.current;
    if (last && last.count === count && last.current === current && last.spread === spread) return;
    lastPageInfoRef.current = { count, current, spread };
    cb({ count, current, spread });
  }, []);

  /**
   * Park the reader on `index` along the CURRENT axis, instantly and without animation.
   *
   * The exact inverse of `reportPageInfo`'s nearest-origin search — same origins, same lead-in,
   * same scale — so a park is a fixed point of the report: land on a page's stop and the very
   * next report names that page again. That is what lets a restore be re-applied across several
   * passes of the same flip without the target drifting.
   */
  const parkOnPage = useCallback(
    (index: number) => {
      const wrap = wrapRef.current;
      const origins = frozenRef.current?.pageOrigins ?? [];
      if (!wrap || origins.length === 0) return;
      // A spread parks on the OPENING, not the leaf — see `turnStopPage`.
      const stop = turnStopPage(Math.round(index), spreadRef.current);
      const o = origins[Math.max(0, Math.min(origins.length - 1, stop))];
      if (!o) return; // a page that never measured: staying put beats an invented offset
      const to = Math.max(0, (horizontalRef.current ? o.x : o.y) - slotLeadIn()) * viewRef.current;
      if (horizontalRef.current) wrap.scrollLeft = to;
      else wrap.scrollTop = to;
    },
    [slotLeadIn],
  );

  /** The shell's imperative surface — see `ScoreViewHandle`. */
  useImperativeHandle(
    ref,
    () => ({
      scrollToPage(index: number, instant = false) {
        const wrap = wrapRef.current;
        const origins = frozenRef.current?.pageOrigins;
        if (!wrap || !origins || origins.length === 0) return;
        // A spread jumps to the OPENING that holds the page, not the leaf: the filmstrip and the
        // bookmarks ask for right leaves too, and a right leaf is not a stop — see `turnStopPage`.
        const i = Math.max(
          0,
          Math.min(origins.length - 1, turnStopPage(Math.round(index), spreadRef.current)),
        );
        // The real measured page top (origins carry inter-page gaps), scaled by the transform —
        // the uniform-height estimate is only the fallback for a page that never measured.
        const o = origins[i];
        const horiz = horizontalRef.current;
        // The measured page origin along the TURN AXIS, scaled by the transform. The uniform-size
        // estimate remains the fallback for a page that never measured (vertical only — sideways
        // has no equivalent guess, and a missing origin there simply stays put).
        const ph = pageSizePxRef.current.height * viewRef.current;
        const to = o
          ? Math.max(0, (horiz ? o.x : o.y) - slotLeadIn()) * viewRef.current
          : !horiz && ph > 0
            ? pageTopFor(i, ph, origins.length)
            : readScroll(wrap);
        dbg({ jump: { i, top: Math.round(to), n: origins.length, st: Math.round(readScroll(wrap)) } });
        const behavior: ScrollBehavior = instant ? "auto" : "smooth";
        wrap.scrollTo(horiz ? { left: to, behavior } : { top: to, behavior });
      },
      openPageTurns() {
        setShowBreaks(true);
      },
      toggleZoomAt(clientX: number, clientY: number) {
        // Double-tap zoom, the PDF reader's habit: zoomed out → 2× about the tapped point
        // (the passage under the finger stays put — scrollForZoom); zoomed in → back to fit.
        const wrap = wrapRef.current;
        const fit = fitRef.current;
        if (!wrap || !(fit > 0)) return;
        const r = wrap.getBoundingClientRect();
        const focal = { x: clientX - r.left, y: clientY - r.top };
        const zoomedIn = viewRef.current > fit * 1.1;
        const target = zoomedIn ? fit : clampView(fit * 2, fit);
        pendingScrollRef.current = scrollForZoom(
          { left: wrap.scrollLeft, top: wrap.scrollTop },
          focal,
          viewRef.current,
          target,
        );
        userFactorRef.current = target / fit;
        applyView(target);
      },
      getMigrationContext() {
        const built = frozenRef.current;
        if (!built) return null;
        return {
          snapshot: built.snapshot,
          // The same triple the `geometry` memo assembles for the overlay, but from the refs:
          // this handle's deps are [applyView], so closing over the memo would hand a shell
          // the FIRST layout's geometry forever.
          geometry: {
            staffSpacePx: built.snapshot.staffSpacePx,
            pageOrigins: built.pageOrigins,
            pageSizePx: pageSizePxRef.current,
          },
        };
      },
      clearBreakOverrides() {
        // Only the reader-managed store (a library piece) is ours to clear — a caller driving the
        // `breakOverrides` prop owns its own set, and a generated scale has none.
        if (!breakScoreId || isEmptyOverrides(overridesRef.current)) return;
        // Persist then set: the repaginate effect reflows to the preset's own turns, and the
        // derive that follows snaps the note size back off "auto" onto the preset (last action wins).
        saveOverrides(breakScoreId, EMPTY_OVERRIDES);
        setStoredOverrides(EMPTY_OVERRIDES);
      },
    }),
    [applyView, breakScoreId],
  );

  /**
   * Report the current note-size state to the shell (for the "Fit"/preset button) and the debug
   * overlay — deduped, so a settled derive fires the callback once, not once per render.
   */
  const reportDerived = useCallback((info: DerivedSizeInfo) => {
    dbg({ fit: { eu: Math.round(info.units), M: info.densest, C: Math.round(info.capacity), auto: info.auto } });
    const key = `${info.auto}|${Math.round(info.units)}|${info.densest}`;
    if (lastDerivedRef.current === key) return;
    lastDerivedRef.current = key;
    onDerivedSizeRef.current?.(info);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dbg + all refs are stable
  }, []);

  /**
   * Pick ONE note size that makes the user's FULLEST hand-edited page fill a screen page — the
   * whole feature. Runs after every settled render (from `afterRender`) and whenever the overrides
   * change; a plain no-op when there are none, so a piece with no custom turns renders at its preset
   * exactly as before.
   *
   * WHY A "MEASURE → ADJUST → RE-RENDER" LOOP AND NOT A CLOSED FORM. Size is set by re-rendering at
   * new units, so this is shaped as one derive per render rather than solved once — but it settles in
   * a SINGLE re-render. Raw capacity is modeled as `C = C0·(units/u0)²` from the pre-break anchor
   * (`rawCapRef`), and `unitsToFit`'s sqrt makes that a fixed point: fit the fullest page M once and
   * the re-measured capacity IS M, so the next pass finds M in the fill band and stops. The iteration
   * cap and the epsilon guard (`MAX_DERIVE_ITERS`, `DERIVE_EPSILON`) are only for model error and for
   * the legibility clamp — a page too dense to fit even at MAX units settles AT the clamp, where the
   * epsilon guard sees no further change and stops, rather than re-deriving forever.
   *
   * WHY NOT `frozen.measuresOnFirstPage` AS THE CAPACITY. Once the user's breaks are injected, page 0
   * holds exactly THEIR first page — a fixed count OSMD is forced to, not how many WOULD fit — so it
   * cannot answer "is this page full?". The modeled raw capacity can, and (being deterministic in the
   * overrides + anchor) it also reproduces the very same size on reopen, so page-anchored ink drawn on
   * a derived layout lands back exactly where it was drawn.
   */
  const deriveUnits = useCallback(() => {
    const prop = propUnitsRef.current;
    const ov = overridesRef.current;
    // No custom turns → the preset owns the size, precisely as before this feature existed. Snap the
    // size back if an earlier edit had derived one away from the preset, and tell the shell its size
    // button is a plain preset cycle again.
    if (isEmptyOverrides(ov)) {
      reportDerived({ auto: false, units: prop, densest: 0, capacity: 0 });
      if (Math.abs(effectiveUnitsRef.current - prop) > DERIVE_EPSILON) {
        deriveIterRef.current = 0;
        effectiveUnitsRef.current = prop;
        setEffectiveUnits(prop);
      }
      return;
    }
    const ctx = breakContextRef.current;
    const anchor = rawCapRef.current;
    if (!ctx || !anchor || !(anchor.units > 0) || !(anchor.capacity > 0)) return;
    // The FINAL resolved breaks — publisher/heuristic base with the user's edits on top, exactly
    // what the renderer paginates to — so the fullest page is the real one, not the raw overrides.
    const breaks = resolveBreaks({
      publisher: [...ctx.publisher],
      heuristic: [...ctx.computed],
      overrides: ov,
      firstMeasure: ctx.first,
    });
    const densest = densestPageMeasures(breaks, ctx.first, ctx.last);
    if (!(densest > 0)) return;
    const units = effectiveUnitsRef.current;
    // Modeled RAW capacity at the current size — see the note above for why this is NOT read off the
    // live snapshot.
    const capacity = anchor.capacity * (units / anchor.units) ** 2;
    reportDerived({ auto: true, units, densest, capacity });
    // Full enough (not half-blank) and not overflowing → the size already fits; leave it.
    if (densest <= capacity && densest >= capacity * FILL_BAND_LOW) return;
    if (deriveIterRef.current >= MAX_DERIVE_ITERS) return;
    const target = unitsToFit(units, capacity, densest);
    if (Math.abs(target - units) <= DERIVE_EPSILON) return; // sub-unit / pinned-at-clamp: not worth a render
    deriveIterRef.current += 1;
    effectiveUnitsRef.current = target;
    setEffectiveUnits(target);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reportDerived stable; everything else is a ref
  }, [reportDerived]);

  /**
   * Everything that depends on the engraved geometry, run once after each real render:
   * measure the pages out of the DOM, rebuild the snapshot, re-fit, and replace the cursor.
   *
   * Page origins come from the DOM rather than from OSMD because OSMD's own page coordinates
   * restart at each page's origin (the wrong-page bug `osmdGeom` documents) and it is the
   * browser that decides where the per-page SVG elements actually sit. `offsetLeft`/`offsetTop`
   * are layout values and are NOT affected by the enclosing CSS transform, which is exactly
   * what we want: the frozen rendering's own coordinates.
   */
  /**
   * Measure the pages out of the DOM and rebuild the snapshot — split out of `afterRender`
   * because a SPREAD flip re-arranges the pages without any render, and everything anchored
   * to the engraving must follow the measured origins either way.
   */
  const measurePages = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host) return;
    // Any turn in the air is of pages that no longer exist, at a size that no longer applies —
    // PdfReader's rule at the same point in its rebuild. This runs on a render, a spread flip and
    // an axis flip, never mid-gesture.
    flip.clear();
    // A fresh render rebuilds OSMD's page divs unstyled, so the arrangement is re-asserted
    // before every measure — idempotent and cheap.
    applySpreadStyles(spreadRef.current);
    const svgs = Array.from(host.querySelectorAll("svg")) as unknown as HTMLElement[];
    // RECTS, NOT offsetTop — the WKWebView trap `readerGeometry.ts` documents: OSMD's page
    // wrappers are positioned elements on device, so each svg's offsetParent is its OWN
    // wrapper and offsetTop reports ~0 for EVERY page. All origins collapsing to zero is
    // exactly "the flick never engages, the filmstrip jumps to the top, the counter sticks
    // at page 1". Client rects measure where the pages truly sit; the deltas come back in
    // screen px (the layer is CSS-scaled), so divide by the view scale into frozen px.
    const hostRect = host.getBoundingClientRect();
    const scale = viewRef.current > 0 ? viewRef.current : 1;
    const pageOrigins = svgs.map((el) => {
      const r = el.getBoundingClientRect();
      return { x: (r.left - hostRect.left) / scale, y: (r.top - hostRect.top) / scale };
    });
    /**
     * ONE PAGE's box — what every `pixel` (page-frame) anchor is a fraction of, so it is measured
     * off the first page's own RECT, exactly like the origins above. The height rule and the
     * `offsetHeight` trap it replaces are stated in `pageHeightFromRect`; the short version is
     * that this must be the height of A PAGE and never of the arrangement holding them.
     */
    const pageWidthPx = frozenPageWidthPx(effectiveUnits);
    const pageBox = {
      width: pageWidthPx,
      height: pageHeightFromRect(
        svgs[0]?.getBoundingClientRect(),
        scale,
        pageWidthPx * FROZEN_PAGE_ASPECT,
      ),
    };
    const built = buildSnapshot({
      graphic:
        (osmd as unknown as { GraphicSheet?: unknown; graphic?: unknown }).GraphicSheet ??
        (osmd as unknown as { graphic?: unknown }).graphic,
      pxPerUnit: frozenStaffSpacePx(),
      pageOrigins,
      pageSizePx: pageBox,
      // The written beat on every note — what the playback follow reads to know which PAGE is
      // sounding (`cursorPaging`). The line itself is OSMD's own and needs none of this; the page
      // it lives on is not something OSMD will answer, and asking the DOM for it per beat means a
      // forced layout ~30×/s against the very scroll animation the turn is trying to run.
      captureBeats: true,
    });
    frozenRef.current = built;
    setFrozen(built);
    setPageSizePx(pageBox);
    // Mirror the refs the page-info report reads — the setState above lands later.
    pageSizePxRef.current = pageBox;
    // The host's own measured box, not one page's: a spread is two pages wide.
    setPageCount(Math.max(1, frozenRef.current?.pageOrigins.length ?? 1));
    // Sideways, the row OVERFLOWS the host (its width is the engraving input and must stay one
    // page — see the host's style), so the box under-reports the span. The measured origins are
    // the truth: the footprint runs to the last page's slot, and that is what the sizer scrolls,
    // the scaled layer covers and the marks overlay spans.
    if (horizontalRef.current && pageOrigins.length > 0) {
      const lastX = Math.max(...pageOrigins.map((o) => o.x));
      const slot = slotAlongRef.current;
      setNatural({
        width: lastX + Math.max(slot, pageBox.width + PAGE_SEAM_PX),
        height: host.offsetHeight,
      });
    } else {
      setNatural({ width: host.offsetWidth, height: host.offsetHeight });
    }
  }, [applySpreadStyles, effectiveUnits, flip]);

  const afterRender = useCallback(() => {
    const osmd = osmdRef.current;
    if (!osmd || !hostRef.current) return;
    measurePages();
    refit();
    reportPageInfo();
    onRenderedRef.current?.();
    if (cursorBeatRef.current != null) placeCursorAtBeat(osmd, cursorBeatRef.current, false);
    // Fit the note size to the user's page turns (no-op without custom ones). Last, so it reads the
    // capacity this render just measured; a size change it makes re-renders through the effect below.
    deriveUnits();
  }, [measurePages, refit, reportPageInfo, deriveUnits]);

  /**
   * Apply a spread flip. A LAYOUT effect, after React commits the host's new width — two
   * inline-block pages can only sit side by side once their container is two pages wide —
   * and before paint, so the user never sees the intermediate arrangement.
   */
  useLayoutEffect(() => {
    spreadRef.current = spreadActive;
    if (!loadedRef.current) return;
    measurePages();
    refit();
    reportPageInfo();
  }, [spreadActive, measurePages, refit, reportPageInfo]);

  /**
   * Apply a TURN-AXIS flip — the same shape as the spread flip above, and for the same reason: the
   * arrangement changes the host's shape, so the pages must be re-measured and the fit re-derived
   * before paint. Flipping the setting while the reader is open is a rearrangement, not a reload.
   */
  useLayoutEffect(() => {
    if (!loadedRef.current) return;
    /**
     * KEEP THE READER'S PAGE ACROSS THE FLIP.
     *
     * The two arrangements scroll on DIFFERENT axes, so no offset carries over: turning sideways
     * leaves `scrollLeft` at the 0 it has sat at all along while the vertical offset is clamped
     * away with the overflow it belonged to. The reader was therefore thrown to the front of the
     * score for changing a display setting — the same teleport a rotation used to cause, and the
     * fix is the same one: the PAGE INDEX is the single quantity both arrangements agree on, so
     * latch it and put the reader back on it once the new arrangement is measured.
     *
     * The latch is taken during RENDER (see `axisKeepPageRef`), not here. By the time this effect
     * runs, the page it wants is already gone.
     */
    measurePages();
    refit();
    // Re-applied on EVERY pass this flip triggers, not only the first: the sideways host widens on
    // the next commit and `refit` publishes a new slot, and each of those re-runs this effect with
    // MOVED origins — parking against the pass before would strand the reader between pages. Safe
    // to repeat because the park is a fixed point of the report (see `parkOnPage`), and bounded
    // because the latch is dropped on the next frame, by which time every such pass has run.
    if (axisKeepPageRef.current != null) {
      parkOnPage(axisKeepPageRef.current);
      cancelAnimationFrame(axisKeepRafRef.current);
      axisKeepRafRef.current = requestAnimationFrame(() => {
        axisKeepPageRef.current = null;
      });
    }
    reportPageInfo();
    // `pageCount` is a dep because the host's sideways width is derived from it: the first measure
    // reports it, the wider host lands on the next commit, and this measures THAT.
    // `slotTick` re-runs this when `refit` publishes a new slot, so the seams are re-applied and
    // re-measured for it; the publish is change-guarded, so the pair cannot loop.
  }, [horizontal, pageCount, slotTick, measurePages, refit, reportPageInfo, parkOnPage]);

  // Never let the axis latch's release outlive the reader.
  useEffect(() => () => cancelAnimationFrame(axisKeepRafRef.current), []);

  // The shell's toggle: adopt the preference and re-evaluate (in portrait nothing changes).
  useEffect(() => {
    spreadPrefRef.current = spreadInLandscape;
    refit();
  }, [spreadInLandscape, refit]);

  /**
   * The single OSMD render path. Renders ONCE at the canonical scale into the fixed-width
   * host — no zoom argument, because zoom is no longer a layout input.
   */
  const renderFrozen = useCallback(() => {
    const osmd = osmdRef.current;
    const host = hostRef.current;
    if (!osmd || !host || !loadedRef.current) return;
    progressiveRef.current?.cancel();
    progressiveRef.current = null;
    let ok = false;
    try {
      osmd.zoom = CANONICAL_SCALE;
      osmd.render();
      ok = true;
    } catch (err) {
      // A render during teardown is harmless; fall through to the blank-guard. The reason is
      // kept so that a score which never draws at all can say WHY rather than sit blank.
      renderErrorRef.current = err instanceof Error ? err.message : String(err);
    }
    if (!ok || !hasRenderedContent()) {
      scheduleRetry();
      return;
    }
    clearRetry();
    // It drew: whatever the earlier attempts complained about no longer applies, and the
    // resize self-heal is entitled to a clean slate on the next one.
    renderErrorRef.current = null;
    setError(null);
    afterRender();
  }, [afterRender, hasRenderedContent, scheduleRetry, clearRetry]);

  relayoutRef.current = renderFrozen;

  // Re-render the frozen engraving when the DERIVED size changes (a custom-page-turn fit — see
  // `deriveUnits`). A LAYOUT effect: React has already committed the host's new width by the time it
  // runs, so `osmd.render()` reads the new page width and re-paginates at it. The loaded (breaks-
  // injected) document is unchanged, so the user's page turns hold — only the note size, and how
  // systems fill each page, changes. `afterRender` inside re-measures and calls `deriveUnits` again,
  // which finds the fitted size in the fill band and stops. A PRESET change instead remounts the
  // reader (the shell keys on size), so this never fires for that path — only for an in-mount derive.
  const prevEffUnitsRef = useRef(effectiveUnits);
  useLayoutEffect(() => {
    if (prevEffUnitsRef.current === effectiveUnits) return;
    prevEffUnitsRef.current = effectiveUnits;
    if (!loadedRef.current || loading) return; // never mid-load; the load path renders its own
    renderFrozen();
  }, [effectiveUnits, loading, renderFrozen]);

  // Land a real fit scale BEFORE the first paint. Without this the layer sits at scale 1 for
  // a frame, which on a phone means a 2000px-wide page briefly overflowing a 390px container —
  // and it would defeat the instant-reopen snapshot entirely, since that paints immediately.
  useLayoutEffect(() => {
    refit();
    // Mount only: every later change comes through the observer below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Re-fit on a settled container size change (rotation, split-screen, the live-stage
  // takeover). No OSMD work at all — the engraving is frozen; only the transform changes.
  //
  // WITH ONE EXCEPTION, which is the blank-sheet self-heal. `scheduleRetry` gives up for good
  // after RENDER_MAX_RETRIES frames (~166ms), and if the container was still zero-sized for all
  // of them — a cold, throttled iPad entering the 220ms live-stage animation — nothing else
  // ever calls `renderFrozen` again for the life of the mount, leaving a permanently blank
  // sheet with the cursor sliding over it and no way back but navigating away. The old
  // `useOsmdResize` re-ran a real layout on every settled resize and healed this for free; a
  // pure transform cannot. So a size change that finds NO drawn content re-renders, which also
  // resets the retry budget. A settled resize is a rare event and this costs one DOM query on it.
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    let settle = 0;
    // `settled` = this pass runs after the rotation churn has stopped, so the metrics are the new
    // orientation's and it is safe to snap the scroll to a page boundary. The immediate rAF pass
    // is NOT settled: it exists only to keep the fit responsive during the spin, off stale metrics.
    const doFit = (settled: boolean) => {
      if (loadedRef.current && !hasRenderedContent()) {
        clearRetry(); // fresh budget: the container has changed since the last attempt
        relayoutRef.current();
        return;
      }
      refit();
      // Re-place the cursor after the orientation settles. In theory the cursor is a child of
      // the transformed layer and should ride the new scale for free — but OSMD fixes the
      // element's geometry at placement and does not re-derive it when the container changes,
      // so on a real iPad it drifts off its note after a rotate and stays drifted (rotating
      // back only re-fits again). One update() per settled resize is cheap and pins it back.
      const osmd = osmdRef.current;
      if (osmd && cursorBeatRef.current != null) placeCursorAtBeat(osmd, cursorBeatRef.current, false);
      if (!settled) return;
      // A correct fit SCALE still leaves the scroll where the OLD orientation had it, which after a
      // rotate is an arbitrary fraction of the NEW page height — so the viewport straddles a seam
      // and shows the bottom of one page and the top of the next (the "two pages" complaint). Snap
      // to the nearest page top, but only in the reading view (the live stage scrolls under the
      // cursor; a preview does not scroll) and only once settled, so the snap uses the real size.
      //
      // …and only if the wrap's box actually changed. The visualViewport backup trigger fires for
      // the software keyboard too, whose rise leaves this box alone — snapping then scrolled the
      // sheet to a page top under the player's finger as they started a text note (wrapBox.ts).
      const box = { width: wrap.clientWidth, height: wrap.clientHeight };
      const rotated = wrapBoxMoved(fittedBoxRef.current, box);
      fittedBoxRef.current = box;
      if (rotated && !autoFitRef.current && !previewOnly) setAlignTick((t) => t + 1);
      // Nothing will consume the latch on the live stage, in a preview (neither snaps) or after a
      // resize that was not one, so drop it rather than let a stale index from this burst be
      // applied by some later rotation.
      else preRotatePageRef.current = null;
    };
    // Fit on the next frame for responsiveness, AND again once rotations have stopped. iOS reports
    // the settled viewport size LATE after an orientation change, so the immediate measurement
    // during a fast rotate can be the PREVIOUS orientation's — exactly the "portrait shows two
    // pages / landscape cuts the bottom" the fit gets wrong. The trailing timer re-measures after
    // the churn ends (each trigger resets it), so the final state is always fitted — and snapped —
    // to the real dimensions no matter how hard the device is spun.
    const schedule = () => {
      // LATCH THE PAGE FIRST — before any code path re-fits. `doFit` changes the transform scale,
      // and WebKit has no scroll anchoring: `scrollTop` carries over from the old orientation as a
      // raw pixel value (clamped to the new max, nothing more). So the moment the scale changes,
      // offset and page height belong to different orientations and dividing them lands the reader
      // a page or three away — portrait p8 arriving on landscape p10 was the reported "teleport".
      // The index is the one quantity that means the same thing in both orientations, so it is
      // taken here, while `scrollTop` and `viewRef` still agree, and consumed by the snap below.
      //
      // Latched ONCE per burst (`== null`): a rotation fires this repeatedly, and the immediate
      // rAF pass has already re-fitted by the second call — re-latching would capture exactly the
      // corrupt reading this exists to avoid.
      if (preRotatePageRef.current == null) {
        // Latch along the TURN AXIS, off the MEASURED origins on both. Sideways the pages sit in
        // one row, so `scrollTop` is ~0 and a vertical formula would latch page 0 every time.
        // Stacked, the uniform page-height stride is equally wrong: the immersive arrangement
        // gives every page a slot one scrollport long, so its real pitch is page + seam and the
        // stride drifts short by a seam per page down the score.
        const horiz = horizontalRef.current;
        preRotatePageRef.current = measuredIndexAt(
          originsAlong(horiz),
          horiz ? wrap.scrollLeft : wrap.scrollTop,
          viewRef.current,
        );
      }
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      raf = requestAnimationFrame(() => doFit(false));
      settle = window.setTimeout(() => doFit(true), ROTATE_SETTLE_MS);
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(wrap);
    // BACKUP TRIGGERS. A ResizeObserver on the wrap can miss a rotation or fire with stale metrics
    // on iOS WKWebView (the wrap's box updates a beat after the viewport turns). `orientationchange`
    // and `visualViewport`'s own `resize` are the more reliable "the device actually rotated"
    // signals — visualViewport in particular reflects the settled viewport when clientHeight has
    // not caught up — so they drive the same debounced fit as a safety net. The fit itself still
    // MEASURES THE WRAP (the real scroll container, not the whole viewport); these only decide WHEN.
    const vv = window.visualViewport;
    window.addEventListener("orientationchange", schedule);
    vv?.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      preRotatePageRef.current = null; // a burst that never settled must not leak into the next
      ro.disconnect();
      window.removeEventListener("orientationchange", schedule);
      vv?.removeEventListener("resize", schedule);
    };
  }, [refit, hasRenderedContent, clearRetry, previewOnly, originsAlong]);

  // Snap the scroll to the nearest page top after a settled re-fit (see the resize effect's
  // `setAlignTick`). A layout effect so it runs AFTER React has resized the scaled layer to the
  // new fit but BEFORE the browser paints — measuring the scroll against the stale size would land
  // the reader a page off. Batched into the same commit as the re-fit's setView, so `viewRef`
  // already holds the new scale here.
  useLayoutEffect(() => {
    if (alignTick === 0) return; // never on mount — only after a real rotation/resize settles
    const wrap = wrapRef.current;
    if (!wrap) return;
    const horiz = horizontalRef.current;
    const origins = originsAlong(horiz);
    // The index came from BEFORE the re-fit (see `schedule`); the origins are the new
    // orientation's, re-measured with `viewRef` already holding the committed scale. Consuming
    // the latch is what arms the next burst. The fallback re-derives from the current offset —
    // correct only when no rescale preceded this tick, which is exactly the case where the latch
    // is missing. Both axes go through the measured origins: a page's true top carries the
    // arrangement's seams (and, sideways, a spread's gutter), which no uniform stride can. Stay
    // put if the page never measured, which beats jumping to an invented offset.
    const idx =
      preRotatePageRef.current ??
      measuredIndexAt(origins, horiz ? wrap.scrollLeft : wrap.scrollTop, viewRef.current);
    preRotatePageRef.current = null;
    // The latched page was a stop in the orientation it was latched in; in the new one the spread
    // may be on, and then only an opening's left leaf is — see `turnStopPage`.
    const to = measuredTopFor(
      origins,
      turnStopPage(idx, spreadRef.current),
      viewRef.current,
      slotLeadIn(),
    );
    if (to === null) return;
    if (horiz) wrap.scrollLeft = to;
    else wrap.scrollTop = to;
  }, [alignTick, originsAlong, slotLeadIn]);

  // Drop any pending render retry on unmount so it never fires against a torn-down host.
  useEffect(() => clearRetry, [clearRetry]);

  // Enter/leave the live stage. Entering remembers the manual zoom factor and fits the drawn
  // content to the section; leaving restores the factor. Both are pure transform changes now,
  // so this no longer renders anything.
  useEffect(() => {
    const wasFit = prevAutoFitRef.current;
    prevAutoFitRef.current = autoFit;
    autoFitRef.current = autoFit;
    if (!loadedRef.current || loading) return;
    if (autoFit && !wasFit) preFitFactorRef.current = userFactorRef.current;
    if (!autoFit && wasFit) {
      userFactorRef.current = preFitFactorRef.current ?? 1;
      preFitFactorRef.current = null;
    }
    refit();
  }, [autoFit, loading, refit]);

  // Apply a pinch's scroll compensation only AFTER React has re-sized the scaled layer —
  // setting it earlier would have the browser clamp it against the previous content size.
  useLayoutEffect(() => {
    const wrap = wrapRef.current;
    const pending = pendingScrollRef.current;
    if (!wrap || !pending) return;
    pendingScrollRef.current = null;
    wrap.scrollLeft = pending.left;
    wrap.scrollTop = pending.top;
  }, [view]);

  // ---- playback cursor line + tap/drag-to-seek -------------------------------
  const seekDragRef = useRef<{ pointerId: number; beat: number | null } | null>(null);
  const suppressClickRef = useRef(false);
  /** The page the playback follow last TURNED to — see the page-turn effect below. */
  const followPageRef = useRef<number | null>(null);
  /**
   * Does playback follow by TURNING PAGES (rather than by nudging the line into view)?
   *
   * Exactly where a page is a thing you can turn to: the immersive readers, at the reading fit.
   * The inline surfaces (detail preview, live stage `autoFit`, the practice sheets) show one
   * continuous strip and scroll it freely — the complement of `zoomedPanActive`, and stated once so
   * the placement effect and the turn effect can never disagree about which of them is following.
   */
  const pageTurnFollow = useCallback(
    (): boolean =>
      immersive &&
      !autoFitRef.current &&
      viewRef.current <= fitRef.current * (1 + AT_FIT_TOLERANCE),
    [immersive],
  );

  // Place/hide the line whenever the beat changes, or a new layout replaces the geometry it
  // is positioned against. NOT on zoom — the cursor lives inside the transformed layer and
  // rides it for free, which is the whole benefit of freezing.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!osmd || !loadedRef.current || loading) return;
    if (cursorBeat == null) {
      hideCursor(osmd);
      // Nothing is sounding, so the next beat that arrives starts a fresh follow — pressing play
      // turns to the page the music begins on even if the reader was left somewhere else.
      followPageRef.current = null;
      return;
    }
    // WHERE A PAGE IS THE SCREEN, OSMD's own `scrollIntoView` follow is switched OFF and the
    // page-turn effect below does the following instead. `block: "nearest"` scrolls by the MINIMUM
    // that reveals the line, so crossing onto a new page never turned it — it crept the next page's
    // first system up to the bottom edge, then nudged again for the second system, and again: a page
    // turn stuttering into place a system at a time instead of one clean turn.
    //
    // Everywhere else — a continuous inline sheet, or a page zoomed bigger than the port, where
    // there is no page to turn TO — the per-entry nudge is still the only thing that keeps the line
    // in sight, and it is kept exactly as it was. The two regimes are complementary, so they can
    // never pull at the same scroller.
    //
    // Either way, follow only while the user is not driving the scroll: a follow landing mid-turn
    // (or mid-settle) would fight the gesture. The hold is written by the wrap's turn handlers; the
    // first beat after it expires resumes the follow.
    const free = performance.now() >= followHoldUntilRef.current && seekDragRef.current == null;
    placeCursorAtBeat(osmd, cursorBeat, free && !pageTurnFollow());
  }, [cursorBeat, frozen, loading, pageTurnFollow]);

  /**
   * The page-turn boundaries of the current layout — the first written beat on each page. Rebuilt
   * only when the engraving is (a re-render, a resize, a break edit), never per beat.
   */
  const pageStarts = useMemo(
    () => (frozen ? pageStartBeats(frozen.snapshot.notes, frozen.snapshot.measures) : []),
    [frozen],
  );
  /** The page sounding right now — see `cursorPaging.pageAtBeat` for why it is resolved at-or-BEFORE
   *  the beat, exactly as the line itself is placed. A number, so the effect below only re-runs when
   *  the music has actually changed page. */
  const cursorPage = useMemo(
    () => (cursorBeat == null ? null : pageAtBeat(pageStarts, cursorBeat)),
    [cursorBeat, pageStarts],
  );

  /**
   * TURN THE PAGE with the music. One smooth scroll to the new page's own slot — the same target
   * `scrollToPage` jumps to and a finger flick settles on — fired once per page, keyed on the page
   * index rather than the beat, so the reader turns cleanly instead of being nudged every entry.
   *
   * Only at the reading fit, where one page (or open-book row) IS the screen and "turn" means
   * something; zoomed in the sheet free-scrolls and the effect above keeps the line visible instead.
   * Never over a hand: a live turn gesture, a seek drag or a pen stroke each own the viewport, and
   * `followPageRef` is committed ONLY when a scroll actually follows, so a page first reached while
   * one of them was in flight is still turned to on the next beat.
   *
   * ONLY THE MUSIC TURNS THE PAGE. The line stays put as a place-marker when playback stops (the
   * shell keeps the last beat deliberately), so a REPAGINATION under a parked cursor — a rotation, a
   * size preset, a page-turn edit — can move that beat onto a different page index without anything
   * having been played. Turning then would fling a reader who is quietly rotating their iPad to
   * wherever they last pressed stop, and fight the rotation's own page-restore for the scroller.
   * A moved beat is the only thing that counts as the music having crossed a page.
   */
  const lastFollowBeatRef = useRef<number | null>(null);
  useEffect(() => {
    const beat = cursorBeat ?? null;
    const beatMoved = beat !== lastFollowBeatRef.current;
    lastFollowBeatRef.current = beat;
    if (!beatMoved) return;
    if (cursorPage == null || cursorPage === followPageRef.current || loading) return;
    const wrap = wrapRef.current;
    const origins = frozenRef.current?.pageOrigins;
    if (!wrap || !origins || origins.length === 0) return;
    if (!pageTurnFollow()) return;
    if (performance.now() < followHoldUntilRef.current) return;
    if (seekDragRef.current != null) return;
    if (penStrokeLive || fingerWrites) return;
    const horiz = horizontalRef.current;
    // A spread turns by the OPEN BOOK, not by the leaf: laid out across the screen the right leaf
    // has an `x` of its own, and scrolling to it would park the book half off the screen. Stacked,
    // the two leaves share a `y` and the correction is a no-op — but it is applied on both axes so
    // the follow can never disagree with the flick's stop list, which is built from row starts too.
    const stop = turnStopPage(cursorPage, spreadRef.current);
    const o = origins[Math.max(0, Math.min(origins.length - 1, stop))];
    if (!o) return;
    followPageRef.current = cursorPage; // commit only now that a real turn follows
    const to = Math.max(0, (horiz ? o.x : o.y) - slotLeadIn()) * viewRef.current;
    wrap.scrollTo(horiz ? { left: to, behavior: "smooth" } : { top: to, behavior: "smooth" });
  }, [cursorBeat, cursorPage, loading, penStrokeLive, fingerWrites, slotLeadIn, pageTurnFollow]);

  const geometry: RenderGeometry | null = useMemo(() => {
    if (!frozen) return null;
    return {
      staffSpacePx: frozen.snapshot.staffSpacePx,
      pageOrigins: frozen.pageOrigins,
      pageSizePx,
    };
  }, [frozen, pageSizePx]);

  /**
   * The beat under a screen point.
   *
   * Two corrections the old single-page, un-transformed viewer did not need. The layer is
   * CSS-scaled, so client offsets must be divided by the view scale to get the frozen
   * rendering's pixels; and now that the score genuinely paginates, the point has to be made
   * PAGE-LOCAL and the page index passed through — `osmdGeom.beatAtPoint` restricts its search
   * to that page precisely because every page's coordinates restart at its own origin, and
   * without it a tap on page 3 matches page 1's note at the same spot.
   */
  const beatAt = useCallback(
    (clientX: number, clientY: number): number | null => {
      const osmd = osmdRef.current;
      const host = hostRef.current;
      const g = geometry;
      if (!osmd || !host || !g) return null;
      const scale = viewRef.current;
      if (!(scale > 0)) return null;
      const r = host.getBoundingClientRect();
      const hostX = (clientX - r.left) / scale;
      const hostY = (clientY - r.top) / scale;
      // Both axes: in a two-page spread the left and right page share a y-band, and a y-only
      // test always resolved to the RIGHT page — seeking the wrong bar for every tap on the
      // left one. A point in NO page's box is a point in the seam between them (every
      // arrangement puts real space there), and it used to fall back to page 0: a cursor drag
      // that strayed off the bottom of page 6 seeked to a bar on page 1 and, on release,
      // restarted playback from the top of the piece. There is no beat there to find.
      const page = pageAtPoint({ x: hostX, y: hostY }, g);
      if (page === null) return null;
      const origin = g.pageOrigins[page] ?? { x: 0, y: 0 };
      // Feed de-scaled, page-local coordinates back through the same host rect the helper
      // measures against, so its `(client - rect.left) / unit` arrives at page-local units.
      return beatAtPoint(osmd, host, r.left + hostX - origin.x, r.top + hostY - origin.y, page);
    },
    [geometry],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    // Discharge a stale post-drag click suppression. `handlePointerUp` latches it expecting a
    // trailing click to consume it — but iOS synthesizes NO click after a touch that actually
    // dragged, so after every real line-drag the latch survives and would eat the NEXT tap
    // (the seek here; the chrome toggle in the fullscreen shell). A genuine drag-drop click is
    // always dispatched before the next pointerdown, so clearing here never un-swallows one.
    suppressClickRef.current = false;
    // The Pencil reaches THIS handler (not the marks overlay) while the reader is in read mode:
    // the overlay takes no events when the tool is `select`, so the sheet itself is where the
    // first pen contact lands. Latch it here too, so the bar drops its ✋ and the ✐ toggle
    // appears. It arms NOTHING — in read mode this tap is the shell's chrome toggle, exactly as
    // a finger's is (see `notePenSeen`). A CONTACT also hands the writing to the pen, so it runs on
    // every one, not only the first: a user who re-arms the finger mid-session must have the next
    // pen contact take it back off (see `notePenWriting`).
    if (annotation && isPenPointer(e.pointerType)) notePenWriting();
    // A finger, once the Pencil is in use, is a navigator (it bubbles up here from the overlay's
    // "pan" route) — the wrap's touch listeners pan/pinch it, so it must not also start a
    // cursor-seek drag. Read mode leaves `navByFingerRef` false, so tap/drag-to-seek is untouched.
    if (e.pointerType === "touch" && navByFingerRef.current) return;
    if (!onSeekBeat || loading || pinchActiveRef.current) return;
    // Only a grab ON (near) the cursor line starts a drag — anywhere else must
    // keep scrolling the sheet. Taps elsewhere seek via the click handler.
    const el: HTMLElement | undefined = (osmdRef.current as any)?.cursor?.cursorElement;
    if (!el || el.style.display === "none") return;
    const r = el.getBoundingClientRect();
    if (
      e.clientX < r.left - 22 || e.clientX > r.right + 22 ||
      e.clientY < r.top - 10 || e.clientY > r.bottom + 10
    ) {
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    seekDragRef.current = { pointerId: e.pointerId, beat: null };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    // A hovering Pencil fires pen moves with no drag in progress — latch it so the ✋ drops as the
    // pen approaches, not only on contact. (Cheap: the store no-ops once set.)
    if (annotation && !penSeen && isPenPointer(e.pointerType)) notePenSeen();
    const drag = seekDragRef.current;
    const osmd = osmdRef.current;
    if (!drag || e.pointerId !== drag.pointerId || !osmd) return;
    const beat = beatAt(e.clientX, e.clientY);
    if (beat != null) {
      drag.beat = beat;
      placeCursorAtBeat(osmd, beat, false); // live line preview while dragging
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    const drag = seekDragRef.current;
    if (!drag || e.pointerId !== drag.pointerId) return;
    seekDragRef.current = null;
    suppressClickRef.current = true; // the up also fires a click — swallow it
    if (drag.beat != null) onSeekBeat?.(drag.beat);
  };

  const handleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!onSeekBeat || loading || !loadedRef.current || pinchActiveRef.current) return;
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      // The click that follows dropping the dragged line is not a tap — and must not reach a
      // shell whose taps toggle its chrome (see `seekOnTap`).
      e.stopPropagation();
      return;
    }
    if (!seekOnTap) return; // the tap belongs to the shell; the line drag above still seeks
    const beat = beatAt(e.clientX, e.clientY);
    if (beat != null) onSeekBeat(beat);
  };

  /** Step the zoom by a ratio. No render — this is a transform. */
  const stepZoom = useCallback(
    (ratio: number) => {
      const next = Math.min(
        MAX_VIEW_FACTOR,
        Math.max(MIN_VIEW_FACTOR, userFactorRef.current * ratio),
      );
      userFactorRef.current = next;
      applyView(fitRef.current * next);
    },
    [applyView],
  );

  const resetZoom = useCallback(() => {
    userFactorRef.current = 1;
    applyView(fitRef.current);
  }, [applyView]);

  /**
   * Two-finger pinch — now CONTINUOUS and free.
   *
   * The old implementation could only preview the gesture with a temporary CSS scale and then
   * commit ONE re-render at the end, because a live re-layout per frame was unusable; it also
   * had to clamp to the same narrow preset range the buttons used. With the layout frozen the
   * scale IS the rendering, so the sheet tracks the fingers exactly and the range is whatever
   * `clampView` allows. Touch events rather than Pointer events for the same reason as before:
   * iOS WKWebView hands us both fingers in `e.touches`, and a NON-PASSIVE `touchmove` that
   * calls `preventDefault` is the reliable way to stop the page panning under the pinch.
   */
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    // A preview is a locked window: it neither pans, pinches, nor turns, so none of these
    // gestures may attach — the one-line fit is the whole surface.
    if (previewOnly) return;
    let startDist = 0;
    let startView = 1;
    // The pinch tracks its MIDPOINT, not a frozen focal: zooming happens about wherever the
    // fingers currently are, and their travel pans the sheet — the two-finger drag every PDF
    // viewer has. The old fixed-at-start focal is why the zoom "would not go where I wanted".
    let pinchRect = { left: 0, top: 0 };
    let prevMid = { x: 0, y: 0 };
    let latestMid = { x: 0, y: 0 };
    // One-finger pan state (only live while `navByFingerRef` is true — a Pencil is in use, so the
    // finger navigates the sheet the browser can no longer scroll for us).
    let panning = false;
    let panStart = { x: 0, y: 0, left: 0, top: 0 };
    /** The turn unit the current pan/pinch began on — see `clampToUnit`. */
    let gestureUnit = 0;
    // One-finger PAGE-TURN state — immersive reading fit only (see `pageSnap.turnSnapActive`).
    // The swipe is driven BY HAND even where native scroll is alive: a native flick carries its
    // own momentum past the settle target and the two animations fight (the reason PdfReader
    // hand-drives its overlay turns), and the snap children here sit inside a transformed layer
    // where native scroll-snap cannot be trusted anyway (see `pageSnap.ts`). On release the
    // page settles by the same flick-or-distance physics the PDF reader uses.
    let turning = false;
    let turnStart = { y: 0, top: 0, moved: false };
    let turnSamples: {
      prev: { pos: number; t: number } | null;
      last: { pos: number; t: number } | null;
    } = { prev: null, last: null };
    // Where the last release's smooth settle is heading while it still animates, so a second
    // flick can finish it INSTANTLY before measuring — consecutive flicks then compose into
    // consecutive turns instead of re-targeting the page being left (mid-animation the scroll
    // offset is a fraction of a page, which rounds back to the start page — the old fullscreen
    // reader's proven fix). Expired after TURN_SETTLE_MS: a record that outlives its animation
    // outlives its layout (a filmstrip jump, a rotation both move the page afterwards), and
    // applying it then would fling the sheet to an offset that no longer names a page.
    let settleTarget: number | null = null;
    let settleClear = 0;
    /** The measured PAGE-TOP snap stops at the CURRENT view scale — one per page (row) —
     *  recomputed per gesture, so a rotation or pagination reflow mid-session can never leave
     *  the turn on stale offsets. Both turn regimes settle over these same stops; only the
     *  settle rule differs (whole-page snap vs half-page free-scroll-with-flick). The grid itself
     *  is `turnStopsAt` (hoisted, because the `book` turn addresses the same slots). */
    const turnStops = (): number[] => turnStopsAt(viewRef.current);
    /**
     * Where a `book`/`instant` drag WOULD have taken the scroller.
     *
     * Those two turns must not move the sheet under the finger — `book` moves the leaf instead and
     * `instant` shows no peek at all — so the container stays put and the swipe is judged against
     * this notional offset. `slide` never reads it: it drags the scroller itself, and its release
     * measures the real thing.
     */
    let turnVirtual = 0;
    /**
     * Clamp a ZOOMED scroll position to the turn unit it is on — `pdfZoom.clampTranslation`'s
     * analog for this reader. In the PDF reader a zoomed pan can never leave the current page
     * (the transform is clamped to keep the page covering the viewport); here the whole score
     * is one scroller, so a zoomed free scroll happily ran into the next page. The unit's slot
     * along the turn axis is `[stop_k, stop_{k+1})`; the pan may roam it but never reveal the
     * next unit. The last unit runs to the content's end. Below two stops there is nothing to
     * protect and the content edges clamp naturally.
     */
    const clampToUnit = (
      pos: number,
      v: number,
      viewportPx: number,
      maxScroll: number,
      /** The unit LATCHED at gesture start — never re-derived from `pos`. Deriving it from the
       *  raw candidate made the clamp discontinuous at a stop: the frame `pos` dipped 1px below
       *  the unit's start it reselected the previous unit, whose range ends a full viewport
       *  back, and the sheet teleported. A gesture stays on the unit it began on — exactly
       *  `pdfZoom.clampTranslation`, which cannot change page at all. */
      unit: number,
    ): number => {
      const stops = turnStopsAt(v);
      if (stops.length < 2) return Math.min(Math.max(pos, 0), Math.max(0, maxScroll));
      const k = Math.min(Math.max(unit, 0), stops.length - 1);
      const lo = stops[k];
      const hi = Math.max(lo, (k + 1 < stops.length ? stops[k + 1] : maxScroll + viewportPx) - viewportPx);
      return Math.min(Math.max(pos, lo), hi);
    };
    /** Which unit the viewport is on RIGHT NOW — read from the real scroll position (always
     *  inside its unit) at gesture start, with a 1px epsilon for fractional stops. */
    const unitIndexAt = (pos: number, v: number): number => {
      const stops = turnStopsAt(v);
      let k = 0;
      for (let i = 0; i < stops.length; i++) {
        if (stops[i] <= pos + 1) k = i;
        else break;
      }
      return k;
    };
    /** Is the ZOOMED-pan regime in force — past the fit floor's tolerance, in the immersive
     *  reader (the inline sheets and the live stage keep their native free scroll)? */
    const zoomedPanActive = (v: number): boolean =>
      immersive && !autoFitRef.current && v > fitRef.current * (1 + AT_FIT_TOLERANCE);
    /**
     * Does the HAND own a one-finger touch here, whatever it turns out to be — a turn, a zoomed
     * pan, a pen-mode navigation swipe? The same three claims `onTouchStart` makes, asked of the
     * reader's state instead of a touch, so the answer is known BEFORE a finger lands.
     */
    const handOwnsFinger = (): boolean => {
      if (navByFingerRef.current) return true;
      if (zoomedPanActive(viewRef.current)) return true;
      if (!immersive || autoFitRef.current) return false; // the inline sheets and the live stage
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
     * touch — and only genuinely un-claimed states (pinched out below the fit, the inline surfaces,
     * the live stage, no measured grid yet) hand the scroll back. Written as `""` rather than
     * `"auto"` so `.score-wrap.marking` still applies when a writer is armed.
     */
    const syncTouchAction = (): void => {
      wrap.style.touchAction = handOwnsFinger() ? "none" : "";
    };
    syncTouchActionRef.current = syncTouchAction;
    syncTouchAction();
    /** Which turn regime this drag is in — set at touchstart, read at release. False = whole-page
     *  snap (`settleSnapScroll`); true = half-page free-scroll, flick-to-next-page. */
    let turnHalf = false;
    // Coalesce touchmoves to one setView per animation frame: a ProMotion iPad fires touchmove
    // faster than it paints, so applying the scale on every event queues redundant React renders
    // (and MarkOverlay with them) that the compositor collapses into a single frame anyway. We
    // remember the latest finger distance and commit it once per frame instead. preventDefault
    // still has to run synchronously in the handler — deferring it would let the page pan.
    let raf = 0;
    let latestDist = 0;
    /**
     * The touches that are actual FINGERS, dropping the Apple Pencil — but ONLY while a tool is
     * armed, when the pen is a writer whose lone touch must not read as a pan (nor pen+finger as
     * a pinch). In READ MODE the Pencil is just a hand holding a pointer and navigates exactly
     * like a finger — PdfReader's rule — which is what routes a read-mode pen swipe through the
     * same claimed (and, zoomed, unit-clamped) gestures instead of leaving it to the native
     * scroll, where it free-scrolled straight across page boundaries.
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
    const dist = (a: Touch, b: Touch) => Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);

    /**
     * One pinch frame, all IMPERATIVE — no setState. Rendering React on every pinch frame
     * re-placed every mark and page box at the display rate, which is the lag and the "shaking"
     * Ken reported; the engraving itself never changes during a zoom, so nothing needs React.
     * The transform, the sizer footprint and the focal scroll compensation are written directly
     * (sizer BEFORE scroll, so the browser does not clamp against the old content size), scale
     * happens about the fingers' CURRENT midpoint, and the midpoint's travel pans the sheet.
     * `onTouchEnd` commits the final scale with ONE setView, which reconciles marks, cursor and
     * chrome against the settled zoom.
     */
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
      // Pressed against the fit floor (the wish went below it) the scale is dead, so the pinch
      // is a pure two-finger PAN — and in the whole-page snap regime that pan dragged the sheet
      // across the row until the release settle hauled it back ("zooming out slides the page
      // left, release re-aligns"). Suppress the midpoint-travel pan there so the page holds its
      // slot. The half-page regime keeps it (scrolling a taller-than-screen page at fit is that
      // regime's whole point), and so does any zoomed-in view. Gated `immersive && !autoFit`
      // exactly like the turn claim and the pinch-exit settle: `turnSnapActive` is pure geometry
      // and also HOLDS on the inline sheets and the live stage, where pages are not
      // snap-managed, no settle follows the release, and the floored pan is a legitimate scrub.
      let dx = latestMid.x - prevMid.x;
      let dy = latestMid.y - prevMid.y;
      if (wish < target && immersive && !autoFitRef.current) {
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
      // Zoomed past fit the pinch, too, may never carry the sheet onto the next unit —
      // `pdfZoom.clampTranslation` runs on every PDF gesture step for the same reason. Analytic
      // max-scroll: the sizer is resized THIS frame, so the DOM's scrollWidth still holds the
      // old footprint.
      if (zoomedPanActive(target)) {
        const n = naturalRef.current;
        if (horizontalRef.current) {
          left = clampToUnit(
            left,
            target,
            wrap.clientWidth,
            Math.max(0, n.width * target - wrap.clientWidth),
            gestureUnit,
          );
        } else {
          top = clampToUnit(
            top,
            target,
            wrap.clientHeight,
            Math.max(0, n.height * target - wrap.clientHeight),
            gestureUnit,
          );
        }
      }
      prevMid = latestMid;
      viewRef.current = target;
      const sizer = sizerRef.current;
      const layer = scaledLayerRef.current;
      const n = naturalRef.current;
      if (sizer && layer) {
        sizer.style.width = `${n.width * target}px`;
        sizer.style.height = `${n.height * target}px`;
        layer.style.transform = `scale(${target})`;
      }
      wrap.scrollLeft = left;
      wrap.scrollTop = top;
    };

    const onTouchStart = (e: TouchEvent) => {
      // A stroke is under the PEN: do not let a concurrent finger/palm start a pan or pinch, which
      // would scroll the sheet and cancel the Pencil mid-line. The pen draws on the overlay above
      // (a stylus touch, filtered out of `fingers()` anyway); this guards the human hand resting
      // on the glass. Cleared the instant the stroke ends (see `penStrokeActiveRef`).
      //
      // A FINGER-drawn stroke deliberately leaves this false, so the two-finger branch below is
      // reachable while "Draw with finger" is on — that is how zoom works there. The one-finger
      // branches stay shut regardless: both require `!toolArmedRef.current`, which is exactly
      // "the finger is not the writer".
      if (penStrokeActiveRef.current) return;
      const f = fingers(e.touches);
      if (f.length === 2) {
        const d = dist(f[0], f[1]);
        if (d <= 0) return;
        panning = false; // a second finger promotes a pan into a pinch
        turning = false; // …and a turn drag too — a pinch must never end in a page settle
        followHoldUntilRef.current = 0; // the promoted turn's cursor hold must not outlive it
        flip.cancel(); // and the leaf comes back down — a pinch turns no page
        startDist = d;
        startView = viewRef.current;
        latestDist = d;
        gestureUnit = unitIndexAt(readScroll(wrap), viewRef.current);
        pinchActiveRef.current = true;
        seekDragRef.current = null;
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
      // SELF-HEAL for a dropped pinch end (this device drops ups/ends; the turn and stroke code
      // both carry the same recovery). A one-finger touch arriving with the pinch flag still up
      // means the pinch's touchend never came: commit the scale the imperative frames left in the
      // DOM so `view` state, refs and styles agree again, then let this touch be whatever it is.
      if (pinchActiveRef.current) {
        pinchActiveRef.current = false;
        setView(viewRef.current);
      }
      const gateArgs = {
        view: viewRef.current,
        fit: fitRef.current,
        stops: turnStops(),
        // The viewport ALONG the turn axis — how far one turn must carry the sheet.
        viewportPx: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
      };
      const paged = turnSnapActive(gateArgs);
      const half = turnHalfPageActive(gateArgs);
      // TEMP DEBUG — every one-finger touchstart records what the turn gate saw.
      if (immersive) {
        const s = gateArgs.stops;
        dbg({
          gate: {
            u: effectiveUnitsRef.current, // active engraving size, in page-width units (derived or preset)
            v: +viewRef.current.toFixed(4),
            f: +fitRef.current.toFixed(4),
            n: s.length,
            pitch: s.length > 1 ? Math.round(s[1] - s[0]) : -1,
            vh: horizontalRef.current ? wrap.clientWidth : wrap.clientHeight,
            auto: autoFitRef.current,
            seek: !!seekDragRef.current,
            paged,
            half,
          },
        });
      }
      // The reading-fit PAGE TURN (immersive only). Checked BEFORE the pen-mode pan so the two
      // navigation styles agree with PdfReader's split: at fit a finger TURNS pages — whether
      // or not a Pencil owns drawing — and only zoomed in does it pan. `seekDragRef` is set by
      // the pointerdown that precedes this touchstart (the ordering the pinch branch's
      // `seekDragRef.current = null` already relies on), so a grab of the playback line stands
      // this gesture down before it starts. The live stage (`autoFit`) scrolls under the
      // cursor and must never settle. Either regime (whole-page snap OR half-page free-scroll)
      // owns the touch; `turnHalf` records which so the release settles the right way.
      if (
        immersive &&
        !autoFitRef.current &&
        !seekDragRef.current &&
        !toolArmedRef.current &&
        (paged || half)
      ) {
        turnHalf = half;
        // Finish an in-flight settle INSTANTLY before measuring, so this swipe starts from a
        // real page boundary and consecutive flicks compose — see `settleTarget`.
        if (settleTarget != null) {
          writeScroll(wrap, settleTarget);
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
        // Playback's cursor-follow scrolls per beat; while the finger owns the sheet it must
        // not — held until the release (and its settle) has finished. See the cursor effect.
        followHoldUntilRef.current = Infinity;
        wrap.style.touchAction = "none";
        return;
      }
      // One finger, and the Pencil has taken over drawing: pan the sheet by hand, since its
      // native scroll is now off (the overlay above is touch-action:none). ALSO claimed — pen or
      // no pen — while the immersive reader is ZOOMED past fit: PdfReader parity, where a zoomed
      // pan is hand-driven and clamped so it can never run into the next page (its transform
      // never leaves the current page). In every other state (read mode at fit, the inline
      // surfaces, the live stage) we leave the touch alone — native scroll and finger drawing
      // behave exactly as they did before.
      if (
        navByFingerRef.current ||
        (!seekDragRef.current && !toolArmedRef.current && zoomedPanActive(viewRef.current))
      ) {
        panning = true;
        // The heal above has already committed and cleared a stale pinch; this is belt-and-braces
        // for the same invariant — never leave the flag down without the state committed.
        if (pinchActiveRef.current) {
          pinchActiveRef.current = false;
          setView(viewRef.current);
        }
        seekDragRef.current = null;
        gestureUnit = unitIndexAt(readScroll(wrap), viewRef.current);
        panStart = { x: f[0].clientX, y: f[0].clientY, left: wrap.scrollLeft, top: wrap.scrollTop };
        wrap.style.touchAction = "none";
      }
    };

    const onTouchMove = (e: TouchEvent) => {
      // While a tool is armed the Apple Pencil NEVER drives a native scroll or page turn — it is
      // writing (PdfReader's host-level guard, ported verbatim). The marks overlay's
      // `touch-action: none` covers a pen that lands ON it, but one landing on the bare wrap —
      // the grey letterbox beside a centered page, the seam between pages — begins its touch
      // sequence with nothing to stop the native pan: the sheet "free scrolls" under the pen,
      // and a native claim on the touch answers a fast re-contact with the `pointercancel` that
      // kills the young stroke. Only the native gesture is cancelled — the pointer stream still
      // flows, so drawing is unaffected. Read mode is deliberately left alone: with nothing to
      // write, a Pencil swipe turns the page like a finger.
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
        // Stand down mid-drag for the two owners that outrank a turn: a stroke that started
        // under the pen (the resting palm reached here first — settling on its lift would slide
        // the sheet out from under the line), and a grab of the playback line (belt for the
        // touchstart ordering check — the pointer path owns that gesture).
        if (penStrokeActiveRef.current || seekDragRef.current) {
          turning = false;
          syncTouchAction();
          followHoldUntilRef.current = 0;
          flip.cancel(); // whatever was in the air belongs to a gesture that is no longer a turn
          return;
        }
        if (f.length !== 1) return; // a finger was added/removed — start/end handles the change
        // preventDefault from the FIRST move: this is what keeps the browser's own scroll (and
        // the momentum it would carry past the settle target) out of the gesture entirely.
        e.preventDefault();
        const dy = fingerPos(f[0]) - turnStart.y; // travel ALONG the turn axis
        if (Math.abs(dy) > TURN_TAP_SLOP_PX) turnStart.moved = true;
        const next = turnStart.top - dy;
        // WHERE THE DRAG GOES depends on what a turn is supposed to look like — the per-page
        // reader's rule, now this one's too. `slide` drags the sheet itself. `instant` must not
        // move it a pixel: a peek that springs back is exactly the animation that setting switches
        // off. `book` moves the LEAF and leaves the sheet underneath alone until the turn commits.
        // Half-page turns keep the old behaviour whatever the setting says: half a page is not a
        // leaf, and there is nothing there to flip.
        const anim = pageAnimRef.current;
        const noPeek = anim !== "slide" && !turnHalf;
        if (noPeek) {
          turnVirtual = next;
          if (anim === "book") flip.drag(slotOfScroll(turnStart.top), turnStart.top, next);
        } else {
          writeScroll(wrap, next);
        }
        // Keep the last two samples so the release can tell a flick from a slow drag — sampled
        // from the WANTED offset, not read back from the scroller (a layout read per move).
        turnSamples.prev = turnSamples.last;
        turnSamples.last = { pos: next, t: performance.now() };
        return;
      }
      if (panning) {
        if (f.length !== 1) return; // a finger was added/removed — start/end handles the change
        e.preventDefault();
        let left = panStart.left - (f[0].clientX - panStart.x);
        let top = panStart.top - (f[0].clientY - panStart.y);
        // Zoomed in the immersive reader, the pan stays on its page — PdfReader parity (see
        // `clampToUnit`). The cross axis needs nothing: its content IS one page wide/tall, so
        // the browser's own scroll clamp is already the page edge.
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
        if (f.length >= 1) return; // a stylus lifted mid-turn — the finger still owns the drag
        turning = false;
        syncTouchAction();
        const samples = turnSamples;
        turnSamples = { prev: null, last: null };
        // A TAP (never moved past slop) is the shell's chrome toggle — the click that follows
        // must arrive with the sheet exactly where it was, so no settle. A pen stroke or a line
        // grab that took over mid-drag gets the same stand-down as the move handler.
        const cancelled = e.type === "touchcancel";
        if ((!turnStart.moved && !cancelled) || penStrokeActiveRef.current || seekDragRef.current) {
          followHoldUntilRef.current = 0;
          // A wobble big enough to arm a turn but small enough to still be a tap: put the leaf
          // back down rather than leaving it standing at a few degrees.
          flip.cancel();
          return;
        }
        // A CANCEL (the system took the touch — a notification, Control Centre) still settles,
        // but by DISTANCE only: unlike PdfReader there is no native snap underneath to put a
        // half-turned page right, so resting mid-seam would strand the reader between pages —
        // while honouring a velocity the user never released would turn a page they didn't ask for.
        const velocity =
          !cancelled && sampleIsFresh(samples.last, performance.now())
            ? releaseVelocity(samples.prev, samples.last)
            : 0;
        // Half-page: a flick turns a whole page, a drag rests freely inside the tall page.
        // Whole-page: always snaps to a page (flick one on, or nearest for a slow scrub).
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
          // How far the sheet can travel ALONG the axis — what the settle clamps to.
          maxScroll: horiz
            ? wrap.scrollWidth - wrap.clientWidth
            : wrap.scrollHeight - wrap.clientHeight,
        });
        // A LEAF IS ALREADY IN THE AIR: the release only decides whether it lands over or falls
        // back, and committing is honest only if the settle agrees with the leaf that is actually
        // turning. The turn jumps the scroll itself, so nothing is scheduled here.
        if (flip.live()) {
          settleTarget = null;
          followHoldUntilRef.current = performance.now() + BOOK_HOLD_MS;
          flip.release(slotOfScroll(target), target);
          return;
        }
        if (target === readScroll(wrap)) {
          // Already resting on the target (a spring-back that never left): nothing animates, so
          // release the cursor-follow hold now rather than after a phantom settle window.
          settleTarget = null;
          followHoldUntilRef.current = 0;
          return;
        }
        // `book` with no leaf yet — a flick fast enough that no touchmove ever armed one. Build
        // the turn now and play it out; a page turn should look the same however briskly it is
        // asked for.
        if (anim === "book" && !turnHalf) {
          settleTarget = null;
          followHoldUntilRef.current = performance.now() + BOOK_HOLD_MS;
          if (flip.jump(slotOfScroll(readScroll(wrap)), slotOfScroll(target), target)) return;
        }
        settleTarget = target;
        window.clearTimeout(settleClear);
        settleClear = window.setTimeout(() => {
          settleTarget = null;
        }, TURN_SETTLE_MS);
        followHoldUntilRef.current = performance.now() + TURN_SETTLE_MS;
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
        // A finger lifted but two remain — the PAIR may have changed (three fingers down, an
        // original one leaves). Re-base the gesture on the survivors: without this the next move's
        // midpoint jumps by the inter-finger distance and the pan term throws the sheet several
        // hundred px in one frame.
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
      // Remember the gesture as a page-fit multiple, so a later rotation preserves it.
      if (fitRef.current > 0) userFactorRef.current = viewRef.current / fitRef.current;
      // Commit the settled scale — the ONE render the whole gesture pays for. The imperative
      // frames already put the sizer/layer/scroll exactly here, so this only reconciles React
      // (marks, cursor, chrome) with no visible jump; `pendingScrollRef` stays null, so the
      // [view] effect leaves the scroll where the fingers put it.
      setView(viewRef.current);
      // With the zoom floor at the fit, a pinch-OUT at fit is a pure midpoint pan — a state the
      // old floor made unreachable (sub-fit disengaged the snap regime, so free rest was
      // legitimate). Released in the whole-page snap regime it could now rest mid-seam, half on
      // one page and half on the next. Settle to the nearest stop, distance-only (velocity 0),
      // exactly as the touchcancel path does and for the same written reason. Never in the
      // half-page regime (free rest inside a tall page is by design) nor zoomed past tolerance
      // (free pan is legitimate there).
      if (immersive && !autoFitRef.current) {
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
            followHoldUntilRef.current = performance.now() + TURN_SETTLE_MS;
            wrap.scrollTo(
              horizontalRef.current
                ? { left: target, behavior: "smooth" }
                : { top: target, behavior: "smooth" },
            );
          }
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
      followHoldUntilRef.current = 0; // a torn-down gesture must not keep muting cursor-follow
      syncTouchActionRef.current = null;
      wrap.style.touchAction = "";
    };
    // `immersive` is the one prop the turn gesture READS; the active size feeds only the debug
    // readout and is read from `effectiveUnitsRef` so a derive never has to re-register these
    // listeners. `immersive` is constant for any real mount, so this deps list never churns.
    // (`previewOnly` likewise — it only gates the whole effect off for the locked preview.)
  }, [immersive, previewOnly]);

  // Re-ask who owns the finger after every render — the fit, the zoom, the page grid and the
  // pen/finger split all change here, and `touch-action` has to be right BEFORE the next touch
  // rather than fixed up inside it (see `syncTouchAction`). Cheap: a few numbers and the stop
  // list, and this reader renders on gesture ends, not on gesture frames.
  useEffect(() => {
    syncTouchActionRef.current?.();
  });

  useEffect(() => {
    let cancelled = false;
    const host = hostRef.current;
    if (!host) return;

    setLoading(true);
    setError(null);
    setFrozen(null);
    frozenRef.current = null;
    loadedRef.current = false;
    // A fresh engraving: drop the derived-size state so the new score starts from its preset and
    // re-measures its own raw capacity. Belt for the unsupported in-place prop change (the shell
    // remounts on a preset change), where a size derived for the OLD engraving must not carry over.
    rawCapRef.current = null;
    deriveIterRef.current = 0;
    lastDerivedRef.current = null;
    setEffectiveUnits(engravingUnits);
    effectiveUnitsRef.current = engravingUnits;

    // Instant reopen: if we've rendered this exact score before, paint the cached SVG
    // now (a non-interactive overlay) so there's no blank redraw wait. OSMD still loads
    // below to restore interactivity, then we drop the snapshot.
    // Keyed by URL AND size: each engraving size is a different layout, and repainting the
    // old size's snapshot after a size change would flash wrong-size notation (with every
    // anchored mark measured against it) until the real render lands.
    const snapKey = musicXmlUrl ? `${musicXmlUrl}#u${engravingUnits}` : null;
    if (snapKey && snapshotRef.current) {
      const snap = renderCache.get(snapKey);
      snapshotRef.current.innerHTML = snap?.html ?? "";
      if (snap) {
        setNatural({ width: snap.width, height: snap.height });
        setLoading(false); // the user already sees the sheet — skip the spinner
      }
    }

    let osmd = osmdRef.current;
    if (!osmd) {
      osmd = new OpenSheetMusicDisplay(host, {
        // autoResize off: the layout is frozen, so a container resize changes only the
        // viewport transform — there is nothing for OSMD to re-do.
        autoResize: false,
        backend: "svg",
        drawingParameters: "compact",
        drawTitle: false,
        // The play line + the light-blue wash over the bar it is in — one shared definition,
        // because `applyCursorStyle` has to re-assert it after every setOptions anyway.
        cursorsOptions: CURSOR_OPTIONS,
      });
      // Every render this instance ever does engraves ONE page wide, whatever the arrangement
      // (a two-page spread) has made the host — see `pinEngravingWidth` for the overflow that
      // fixes. Installed once, with the instance, so no render path can miss it.
      pinEngravingWidth(osmd, host, () => frozenPageWidthPx(effectiveUnitsRef.current));
    }
    osmdRef.current = osmd;

    (async () => {
      try {
        // Raw MusicXML (a generated scale) renders directly; otherwise fetch the URL.
        const xml = musicXml ?? (musicXmlUrl ? await loadMusicXml(musicXmlUrl) : "");
        if (!xml) throw new Error("no MusicXML source provided");
        if (cancelled) return;
        xmlRef.current = xml;
        loadedXmlRef.current = xml;

        prepareFrozen(osmd);
        if (immersive) {
          // Let the cover + bar PAINT before the synchronous parse seizes the thread —
          // without this yield the bar starts life already frozen.
          setProgress({ value: 0, next: PARSE_SHARE, etaMs: estimateParseMs(xml) });
          await nextFrame();
          if (cancelled) return;
        }
        const parseT0 = performance.now();
        try {
          await osmd.load(xml);
        } catch (err) {
          // OSMD refused it: whatever sits under this URL is not a score it can read. Drop
          // both cache tiers so the next open re-fetches instead of failing from disk forever.
          if (!musicXml && musicXmlUrl) evictMusicXml(musicXmlUrl);
          throw err;
        }
        recordParseMs(xml, performance.now() - parseT0); // calibrate the next score's estimate
        if (cancelled) return;
        loadedRef.current = true;
        osmd.zoom = CANONICAL_SCALE;
        if (immersive) setProgress({ value: PARSE_SHARE });

        // Content first: draw enough to fill the viewport, drop the spinner and let the user
        // read/scroll, then finish the rest of the score in the background.
        const prog = renderProgressively(osmd, {
          viewportEl: wrapRef.current,
          // Measured under the host, not the wrap: the instant-reopen snapshot above
          // is a sibling of the host holding the previous visit's full page set, and a
          // fill pass that counted it would stop at its first window.
          hostEl: host,
          previewOnly,
          // The layout drives the rest of the bar, above the parse's slice. Harmless after
          // the cover lifts — the state just stops being rendered.
          onProgress: immersive
            ? (p) =>
                setProgress({
                  value: PARSE_SHARE + p.value * (1 - PARSE_SHARE),
                  next: p.next == null ? undefined : PARSE_SHARE + p.next * (1 - PARSE_SHARE),
                  etaMs: p.etaMs,
                })
            : undefined,
        });
        progressiveRef.current = prog;
        await prog.done;
        if (cancelled) return;
        setLoading(false);
        // The blank-sheet guard, at the one place a render can still fail: the live-stage
        // takeover can hand OSMD a zero-sized container mid-transition, and `render()` clears
        // the SVG before it draws, so a failed pass leaves a blank sheet that nothing
        // redraws — only the cursor keeps moving over it. Re-run the layout on a later frame.
        if (!hasRenderedContent()) scheduleRetry();
        else {
          clearRetry();
          afterRender();
        }
        // Live render is up — drop the instant snapshot so taps reach the real sheet.
        if (snapshotRef.current) snapshotRef.current.innerHTML = "";
        // Preview stops here — it never renders the whole score, so there's nothing to
        // finish, its clipped SVG must not poison the full-render cache, and choosing page
        // breaks for a layout the user will never page through is wasted work.
        if (previewOnly) return;

        // Finish the whole score and settle the page breaks — in ONE whole-score layout, not
        // two. The old order rendered the whole score (the progressive "background finish"),
        // THEN chose page breaks, THEN — on any score that reflows, which is essentially every
        // multi-page score, since the turn heuristic almost always disagrees with OSMD's raw
        // capacity breaks — RE-rendered the whole score. Two O(score) frames back to back was a
        // large slice of the "loading is slow" wait on sonata/etude-length pieces.
        //
        // Deciding the breaks needs only page-1 capacity and the parsed sheet, both already in
        // hand: `applyPageBreaks` reads `frozen.measuresOnFirstPage` and `osmd.Sheet`, never the
        // finished render. So when page 1 is already fully laid out we skip the throwaway
        // background render, choose breaks, and pay for exactly one final whole-score render.
        //
        // "Page 1 fully laid out" is provable, not assumed: OSMD closes page 0 before it places
        // anything on page 1, so a second page origin means page-0 capacity is final. On the
        // reading fit the phase-1 fill draws ~2.5 page-heights, so this holds on the first try
        // for any real multi-page score; the fallback below covers the rare case (a very short
        // viewport, or a single-page score) where it does not, keeping the original order there.
        const early = frozenRef.current;
        // Capture RAW page capacity before any break injection can pin page 0 — the anchor the
        // size derive scales by units² (see `rawCapRef`), measured at the current (preset) units.
        // A helper so the fast path (page 0 already final) and the fallback (page 0 measured after
        // the background finish) capture the same honest number at the same moment: pre-injection.
        const captureRawCapacity = (snap: FrozenSnapshot | null): void => {
          if (snap && snap.measuresOnFirstPage > 0) {
            rawCapRef.current = { units: effectiveUnitsRef.current, capacity: snap.measuresOnFirstPage };
          }
        };
        let pagination: PaginationResult;
        if (!immersive && (early?.pageOrigins.length ?? 0) >= 2) {
          // Fast path (NON-immersive only): stop the background finish BEFORE it renders (cancel()
          // also restores draw-everything, so the one render below is not clipped to the phase-1
          // window), then paginate and render once. The immersive reader takes the fallback so its
          // whole-score NATURAL pagination completes and can be read back (`naturalBreaksRef`) —
          // there is no throwaway render to skip there, since the default never re-paginates.
          prog.cancel();
          progressiveRef.current = null;
          captureRawCapacity(early); // page 0 is final (a second origin proves it)
          pagination = await applyPageBreaks(osmd, xml, early, overridesRef.current, xml, immersive, naturalBreaksRef.current);
          if (cancelled) return;
          appliedBreaksRef.current = breakKeyOf(overridesRef.current);
          breakContextRef.current = pagination.context; // freshest context for the derive below
          setBreakContext(pagination.context);
          setBreakLockedReason(pagination.lockedReason ?? null);
          if (pagination.loaded !== null) loadedXmlRef.current = pagination.loaded;
          osmd.zoom = CANONICAL_SCALE;
          osmd.render(); // the single whole-score render (reflowed or not)
          if (!hasRenderedContent()) scheduleRetry();
          else afterRender();
        } else {
          // Fallback: the whole score may still be growing (or fits one page), so finish it in
          // the background as before, then re-render only if the chosen breaks differ.
          await prog.complete; // background finish — everything below the fold lays out
          if (cancelled) return;
          progressiveRef.current = null;
          if (!hasRenderedContent()) scheduleRetry();
          else afterRender();
          // Now page 0's capacity is final (the whole score is laid out) and still un-injected —
          // capture it before applyPageBreaks pins page 0 with the user's own breaks.
          captureRawCapacity(frozenRef.current);
          // Read OSMD's OWN page turns off this natural, un-injected render — the immersive default
          // and the stable base for the user's edits. Captured here, before any inject.
          naturalBreaksRef.current = naturalPageBreaks(frozenRef.current?.snapshot.measures ?? []);
          pagination = await applyPageBreaks(osmd, xml, frozenRef.current, overridesRef.current, xml, immersive, naturalBreaksRef.current);
          if (cancelled) return;
          appliedBreaksRef.current = breakKeyOf(overridesRef.current);
          breakContextRef.current = pagination.context; // freshest context for the derive below
          setBreakContext(pagination.context);
          setBreakLockedReason(pagination.lockedReason ?? null);
          if (pagination.loaded !== null) loadedXmlRef.current = pagination.loaded;
          if (pagination.reflowed) {
            osmd.zoom = CANONICAL_SCALE;
            osmd.render();
            afterRender();
          } else {
            // No reflow means no afterRender above, so the derive would never run for a score
            // whose file already breaks where we want (a trusted publisher edition) yet still has
            // custom overrides — run it explicitly against the freshly measured layout.
            deriveUnits();
          }
        }

        if (snapKey && hostRef.current) {
          cacheRender(snapKey, {
            html: hostRef.current.innerHTML,
            width: frozenPageWidthPx(engravingUnits),
            height: hostRef.current.offsetHeight,
          });
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      progressiveRef.current?.cancel();
      progressiveRef.current = null;
    };
    // view/zoom intentionally excluded — zoom is a transform and never reloads.
    // flaggedKey (content) instead of the array identity avoids reload-per-frame.
    // engravingUnits included as a safety: the supported path is a REMOUNT (the shell keys on
    // size), but if a caller ever flips the prop in place, rerunning the whole load is the
    // only correct response — every downstream layout fact belongs to one engraving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [musicXmlUrl, musicXml, flaggedKey, engravingUnits]);

  /**
   * Re-paginate when the user edits the page turns.
   *
   * Gated on `appliedBreaksRef` having a value — that is set by the initial pagination pass —
   * so this can never race the load, and it compares KEYS rather than object identity because
   * the overrides arrive as a fresh object on every edit. A pass that finds nothing to change
   * still updates the key, so a no-op edit (adding a break the layout already had) does not
   * leave the effect re-firing forever.
   */
  const breakKey = breakKeyOf(effectiveOverrides);
  useEffect(() => {
    const osmd = osmdRef.current;
    const xml = xmlRef.current;
    if (!osmd || !xml || !loadedRef.current || loading || previewOnly) return;
    if (appliedBreaksRef.current === null || appliedBreaksRef.current === breakKey) return;
    // A new break edit gets a fresh re-render budget for the size derive (see `MAX_DERIVE_ITERS`).
    deriveIterRef.current = 0;
    let cancelled = false;
    void (async () => {
      const pagination = await applyPageBreaks(
        osmd,
        xml,
        frozenRef.current,
        overridesRef.current,
        loadedXmlRef.current ?? xml,
        immersive,
        naturalBreaksRef.current, // the natural base captured on the first render, stable per size
      );
      if (cancelled) return;
      appliedBreaksRef.current = breakKey;
      if (pagination.context) {
        breakContextRef.current = pagination.context; // freshest context for the derive
        setBreakContext(pagination.context);
          setBreakLockedReason(pagination.lockedReason ?? null);
      }
      if (pagination.loaded !== null) loadedXmlRef.current = pagination.loaded;
      if (pagination.reflowed) {
        osmd.zoom = CANONICAL_SCALE;
        osmd.render();
        afterRender(); // re-measures capacity, then derives the fitted size
      } else {
        // Nothing to re-render (the file already breaks where we want), but the overrides changed:
        // re-fit the size against the layout in hand — this is also the path that snaps back off
        // "auto" when the user's edit was a CLEAR that happens to match the preset's own turns.
        deriveUnits();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [breakKey, loading, previewOnly, afterRender, deriveUnits]);

  /**
   * Flagged-measure highlights, read straight off the snapshot.
   *
   * They used to be computed by a second walk of OSMD's `MeasureList` that re-derived the
   * unit-to-pixel scale itself. The snapshot already holds every measure box in exactly those
   * pixels, so the duplicate walk is gone — and because these now live INSIDE the transformed
   * layer they ride the zoom instead of having to be hidden mid-pinch.
   */
  const overlays: Overlay[] = useMemo(() => {
    const flags = flaggedKey ? flaggedKey.split(",").map(Number) : [];
    if (flags.length === 0 || !frozen || !geometry) return [];
    const wanted = new Set(flags);
    const seen = new Set<number>();
    const out: Overlay[] = [];
    for (const m of frozen.snapshot.measures) {
      if (!wanted.has(m.measure) || seen.has(m.measure)) continue;
      seen.add(m.measure);
      const o = geometry.pageOrigins[m.page] ?? { x: 0, y: 0 };
      out.push({
        measure: m.measure,
        left: m.x + o.x,
        top: m.y + o.y,
        width: m.width,
        height: m.height,
      });
    }
    return out;
  }, [flaggedKey, frozen, geometry]);

  /**
   * The section bracket's boxes. Read off the same snapshot as everything else, so they ride the
   * zoom with the engraving; recomputed only when the window or the layout changes, never per frame.
   */
  const sectionRects = useMemo(() => {
    if (!sectionBeats || !frozen) return NO_SECTION;
    return sectionRectsForBeats(
      frozen.snapshot.notes,
      frozen.snapshot.measures,
      sectionBeats.from,
      sectionBeats.to,
    );
  }, [sectionBeats?.from, sectionBeats?.to, frozen]);

  const percent = viewPercent(view, fit);

  /**
   * The preview's one-line window onto the sheet, in SCREEN pixels at the current view scale.
   *
   * `top` is scrolled off by a negative margin on the sizer rather than by `scrollTop`: the
   * container is `overflow: hidden` (a preview does not scroll) and a programmatic scroll on a
   * hidden container is not something to rely on in WKWebView. Null until the first render has
   * been measured — the box falls back to its old height cap for that one frame.
   */
  const previewWindow = useMemo(() => {
    const band = previewOnly ? frozen?.firstSystemBand : null;
    if (!band || !(view > 0)) return null;
    const height = (band.bottom - band.top) * view;
    if (!(height > 0)) return null;
    return { top: band.top * view, height };
  }, [previewOnly, frozen, view]);

  const paletteControls =
    annotation?.onToolChange && annotation.onStampChange && annotation.onInkColorChange
      ? {
          onToolChange: annotation.onToolChange,
          onStampChange: annotation.onStampChange,
          onInkColorChange: annotation.onInkColorChange,
        }
      : null;

  /**
   * What the sizer/layer PAINT. During a pinch the DOM is authoritative (the gesture writes it
   * imperatively every frame) and `view` state is deliberately stale — so an UNRELATED re-render
   * mid-pinch (a playback beat tick, a chrome flip) must paint the live ref value, or it would
   * snap the zoom back to the pre-pinch scale until the next gesture frame: the exact shaking the
   * imperative path exists to kill, reintroduced at beat rate. Outside a pinch the two agree.
   */
  const paintView = pinchActiveRef.current ? viewRef.current : view;

  /**
   * Half the CROSS-axis leftover, so a sideways-turning reader sits its page in the middle of the
   * glass instead of hanging it from the top. Zero when the axis is up-down (the cross axis is then
   * the inline one, already centered by `auto`) and zero once the sheet is TALLER than the port — a
   * zoomed-in page must pan from its own top edge, not from a margin. `availCrossRef` is written by
   * `refit`, which also publishes the fit that re-renders this.
   */
  const crossLead = horizontal
    ? Math.max(0, Math.round((availCrossRef.current - natural.height * paintView) / 2))
    : 0;

  return (
    // `position: relative` so the tool bar and the page-turn panel anchor to the VIEWER rather
    // than to the scroll container — a child of `.score-wrap` would scroll away with the sheet.
    // Immersive fills its parent (the fullscreen shell) as a flex column, so the sheet takes the
    // height the shell gives it rather than the inline `max-height: 60vh`.
    <div
      // `score-immersive` scopes the PDF-style page card (hairline + drop shadow) to the fullscreen
      // readers: the inline surfaces (preview, live stage) sit on their own plate and must not gain
      // page edges. See `styles.css`.
      className={immersive ? "score-viewer score-immersive" : "score-viewer"}
      style={{
        position: "relative",
        ...(immersive
          ? { margin: 0, flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column" }
          : {}),
      }}
    >
      {/* The preview has no toolbar: its one-line window is locked at width fit, so zoom
          controls would only break the clip (see the `previewOnly` branch of `refit`). */}
      {!immersive && !previewOnly && (
      <div className="score-toolbar">
        <button
          className="zoom-btn"
          onClick={() => stepZoom(1 / ZOOM_STEP_RATIO)}
          disabled={loading || userFactorRef.current <= MIN_VIEW_FACTOR + 1e-6}
          aria-label="Zoom out"
        >
          <MinusIcon size={18} />
        </button>
        <span className="zoom-level mono">{percent}%</span>
        <button
          className="zoom-btn"
          onClick={() => stepZoom(ZOOM_STEP_RATIO)}
          disabled={loading || userFactorRef.current >= MAX_VIEW_FACTOR - 1e-6}
          aria-label="Zoom in"
        >
          <PlusIcon size={18} />
        </button>
        <button className="text-btn" onClick={resetZoom} disabled={loading || percent === 100}>
          Fit page
        </button>
        {/* Page turns are only editable once a pagination pass has told us what the layout
            actually is — before that there is nothing honest to show. */}
        {breakScoreId && breakContext && (
          <button
            className="text-btn"
            aria-expanded={showBreaks}
            onClick={() => setShowBreaks((v) => !v)}
          >
            Page turns
          </button>
        )}
      </div>
      )}

      <div
        // Frozen while the FINGER is the writer, and also while ANY stroke is live: the overlay's
        // own touch-action covers only the scaled layer, so a palm resting in the wrap's gutters
        // mid-stroke would otherwise native-scroll the sheet out from under the pen — the exact
        // interruption class the stroke freeze exists to remove. Between strokes, with the Pencil
        // writing and the finger navigating, the wrap stays live so finger flicks work.
        className={fingerWrites || penStrokeLive ? "score-wrap marking" : "score-wrap"}
        ref={wrapRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={() => (seekDragRef.current = null)}
        onClick={handleClick}
        onScroll={reportPageInfo}
        style={{
          ...(onSeekBeat ? { cursor: "pointer" } : {}),
          // Preview: clip to the FIRST LINE and don't scroll — a taste of the piece at reading
          // size. Reading the rest happens in full screen, which won't freeze browsing. The
          // hint band overlays the bottom of the box, so the line gets its own room above it.
          ...(previewOnly
            ? previewWindow
              ? {
                  overflow: "hidden",
                  height: previewWindow.height + PREVIEW_CHROME_PX,
                  maxHeight: "42vh",
                }
              : // Pre-measure (and if the walk found no system at all): the old screenful cap.
                { overflow: "hidden", maxHeight: "42vh" }
            : {}),
          // Immersive: fill the shell (drop the inline 60vh cap) and go edge-to-edge.
          ...(immersive
            ? { flex: "1 1 auto", minHeight: 0, maxHeight: "none", marginTop: 0, borderRadius: 0 }
            : {}),
          // NO padding along the TURN AXIS. `.score-wrap`'s 12px inset the scrolled content from the
          // port's leading edge while the slot is measured from the PORT itself — so sideways every
          // page sat exactly one padding to the RIGHT of centre (and, at the end of the scroll, the
          // same distance left of it: along the axis the padding is pure scrollable slop). Stacked,
          // that inset is symmetric about the whole column and never showed. Zeroing it here rather
          // than correcting `slotLeadIn` keeps ONE honest measure — the fit box and the slot become
          // the same box — instead of two that have to agree.
          ...(horizontal ? { paddingLeft: 0, paddingRight: 0 } : null),
        }}
        title={
          onSeekBeat && seekOnTap
            ? "Tap a note to listen from there; drag the line to seek"
            : undefined
        }
      >
        {loading && <NotationSkeleton />}
        {error && <p className="status-bad mono">Could not render score: {error}</p>}

        {/* The SIZER carries the scaled layout's footprint, so the scroll container scrolls
            the right distance — a CSS transform does not change layout size, so without this
            a zoomed-in page would simply overflow with nothing to scroll to. Centered when
            narrower than the container (`auto` margins collapse to 0 once it's wider): a
            contained portrait page on a landscape screen otherwise pins to the LEFT and the
            right half of the reader sits blank. */}
        <div
          ref={sizerRef}
          style={{
            position: "relative",
            width: natural.width * paintView,
            height: natural.height * paintView,
            // Pull the page's top margin (and, on a preview that drew more than one line,
            // everything below the first) out of the clipped box. Otherwise: centered on the inline
            // axis by `auto`, and — turning sideways, where the cross axis is the block one and
            // `auto` does nothing — by `crossLead` on the block axis too.
            margin: previewWindow ? `${-previewWindow.top}px auto 0` : `${crossLead}px auto 0`,
          }}
        >
          {/* The frozen surface. Everything anchored to the engraving is a child of this
              element, so it all rides one transform and nothing has to be recomputed on
              zoom — the entire point of the freeze. */}
          <div
            ref={scaledLayerRef}
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              width: natural.width,
              height: natural.height,
              transform: `scale(${paintView})`,
              transformOrigin: "0 0",
            }}
          >
            <div
              className="score-host"
              ref={hostRef}
              // The explicit width is what freezes the engraving: OSMD reads the container's
              // width and divides by zoom to get its page width in units, so pinning it here
              // pins the layout. Never make this a percentage. Two pages wide in a spread —
              // the pages themselves are engraved identically; only their arrangement moves.
              style={{
                // As wide as the arrangement actually is. Sideways the pages run in ONE nowrap row,
                // so the host must span them all: `measurePages` reports `offsetWidth` as `natural`,
                // which is the sizer's footprint, the scaled layer's box AND the marks layer's
                // `hostSize` — leave it one page wide and every mark past page 1 is clipped out of
                // the overlay's SVG and a Pencil there falls through to the turn gesture.
                // NEVER fold the sideways arrangement into this width. This is the width OSMD
                // ENGRAVES AGAINST (see the comment above) — widening it to span the row made the
                // next re-render engrave ONE page as wide as all of them: a single enormous page,
                // music overflowing the page card onto the backdrop, ONE snap stop (n:1 in the
                // gate readout) so every flick fell back to free scroll, and every mark beyond
                // page 1 unplaceable. The sideways row OVERFLOWS this box instead (nowrap
                // inline-blocks), and `measurePages` reports the row's real span as `natural`.
                width: spreadActive
                  ? frozenPageWidthPx(effectiveUnits) * 2
                  : frozenPageWidthPx(effectiveUnits),
              }}
            />
            {/* Instant-reopen snapshot of the last render. pointer-events none so taps pass
                through to the real sheet; the live render replaces it as soon as it lands. */}
            <div
              ref={snapshotRef}
              aria-hidden
              style={{ position: "absolute", inset: 0, pointerEvents: "none", overflow: "hidden" }}
            />
            {overlays.map((o) => (
              <div
                key={o.measure}
                className="score-flag"
                title={tf("Measure {n} — flagged for review", { n: o.measure })}
                style={{ left: o.left, top: o.top, width: o.width, height: o.height }}
              />
            ))}
            {/* The picked section, bracketed on the music itself. Inside the transformed layer so
                it zooms and turns with the page; never takes a pointer (see SectionBracket). */}
            {geometry && (
              <SectionBracket
                rects={sectionRects}
                pageOrigins={geometry.pageOrigins}
                openOnly={Boolean(sectionBeats?.pending)}
              />
            )}
            {annotation && frozen && geometry && (
              <MarkOverlay
                marks={annotation.marks}
                snapshot={frozen.snapshot}
                geometry={geometry}
                hostSize={natural}
                viewScale={view}
                // This surface is the frozen engraving — page-frame freehand ink so a stroke over
                // several systems is never clipped to one measure's page (see MarkOverlay).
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
                  // The palm guard is for a PEN stroke only. A second touch beside a drawing FINGER
                  // is the user pinching to zoom — the overlay has already thrown that stroke away
                  // (see `secondFingerNavigates`), and these listeners must be free to run the
                  // pinch rather than stand down for a stroke that no longer exists.
                  penStrokeActiveRef.current = a && byPen;
                  setPenStrokeLive(a); // the wrap's `marking` class freezes native scroll for either
                }}
              />
            )}
          </div>
        </div>

        {previewOnly && !loading && !error && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRequestFullscreen?.();
            }}
            style={previewHintStyle}
          >
            <ExpandIcon size={16} style={{ verticalAlign: "-3px", marginRight: 6 }} />
            Preview — open full screen to read the whole piece
          </button>
        )}
      </div>

      {/* The `book` turn's stage: empty and display:none until a swipe builds a turn in it. Its
          ground is the reader's own, because while a turn is in the air it stands in for the
          whole reader (see `reader/pageFlip.ts`). Immersive only — the inline surfaces (preview,
          live stage) have no page turns to animate. */}
      {immersive && pageAnim === "book" && (
        <div ref={flipLayerRef} style={flipLayerStyle(SCORE_GROUND)} aria-hidden />
      )}

      {/* The immersive render cover: parse + first layout behind a real progress bar (the
          fullscreen wait on a big score), lifting the moment the first screen is readable —
          the progressive render's whole point. Inline surfaces keep the lightweight skeleton. */}
      {immersive && loading && !error && (
        <div style={renderCoverStyle}>
          <span className="spinner" />
          <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>Rendering…</div>
          <SmoothBar {...progress} />
        </div>
      )}

      {/* The shared violin tool bar. Text marks are not offered here: an engraved score has no
          stable pixel page to type onto, so `PdfReader` is the only surface that allows one. */}
      {annotation && paletteControls && !previewOnly && (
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

      {breakScoreId && breakContext && showBreaks && (
        <BreakEditor
          context={breakContext}
          overrides={effectiveOverrides}
          // Page-framed ink is pinned to fixed page fractions, so re-paginating would slide the
          // music out from under a drawn stroke. Lock the page turns once any such ink exists —
          // the honest counterpart to freezing the layout for annotation. (Note/region marks
          // follow their measure through a re-flow, so they do not lock anything.)
          // Two ways the turns can be read-only: ink pins the layout they were drawn on, or the
          // score is too long to re-paginate at all. Either way the list is still SHOWN — the user
          // gets to see where the pages break and why they cannot move them.
          locked={
            !!breakLockedReason ||
            (!!annotation && annotation.marks.some((m) => m.anchor.kind === "pixel"))
          }
          lockedReason={
            breakLockedReason ??
            "Page turns are locked because you’ve drawn on this score. Erase your drawings to change them."
          }
          onChange={(next) => {
            // Persist first, then re-render: the write is synchronous, so a piece re-opened
            // after a crash between the two still has the edit the user just saw applied.
            saveOverrides(breakScoreId, next);
            setStoredOverrides(next);
          }}
          onClose={() => setShowBreaks(false)}
        />
      )}
    </div>
  );
});

/** Opaque over the whole reader while the immersive first render lands — the bar IS the
 *  readout (a React-rendered % can't tick while the parse blocks the thread). */
const renderCoverStyle: CSSProperties = {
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

/**
 * Vertical room the preview box adds around its one line: the wrap's own top padding plus the
 * hint band that overlays the bottom edge. Only the band's TEXT needs clear room — its upper
 * half is a transparent gradient, which is allowed to fade over the last of the staff.
 */
const PREVIEW_CHROME_PX = 46;

const previewHintStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  width: "100%",
  border: "none",
  padding: "22px 12px 10px",
  background: "linear-gradient(to top, rgba(0,0,0,0.78), rgba(0,0,0,0))",
  color: "#fff",
  fontSize: "0.8rem",
  fontWeight: 600,
  textAlign: "center",
  cursor: "pointer",
};

/**
 * Put OSMD into frozen-page mode. Must run before `load`, because `pageFormat` and the
 * XML-break flags are consulted during layout.
 *
 * ON THE BREAK FLAGS: `newPageFromXML` / `newSystemFromXML` are off by default in OSMD, and
 * its own documentation says why — turning them on against a file whose layout was only
 * PARTIALLY exported produces "a system break after a single measure", because the handful of
 * surviving directives are honoured while the rest of the score is laid out by capacity. That
 * failure is precisely what `pageBreaks.analysePublisherLayout` judges: it measures whether the
 * breaks are REGULAR (the largest gap against the median) rather than merely present, and only
 * a file that passes gets its system breaks trusted. Page breaks are safer, because by the time
 * we enable them we have injected a COMPLETE set of our own choosing — so `newPageFromXML` is
 * turned on for any score we settled a break set for, and `newSystemFromXML` only for one whose
 * layout passed that judgement. Neither is on for the FIRST render: that render is what measures
 * page capacity for the heuristic, and honouring a stripped file's stray break there would
 * measure a one-measure page and poison the estimate. See `applyPageBreaks`.
 *
 * Exported so `PerPageScoreView` puts its capture-instance into the identical frozen-page mode
 * (same pinned unit, same A4 format, same margins) before it slice-renders — the two readers must
 * engrave a page the same way or a page's ink/anchors would not survive switching between them.
 */
export function prepareFrozen(osmd: OpenSheetMusicDisplay): void {
  try {
    const rules = (osmd as unknown as { EngravingRules?: Record<string, unknown> }).EngravingRules;
    // Everything in frozenLayout.ts is sized against OSMD's 10px unit; if a version ever
    // changed it, the page would silently be the wrong size rather than fail, so pin it.
    if (rules && typeof rules.UnitInPixels === "number") rules.UnitInPixels = OSMD_UNIT_PX;
    osmd.setPageFormat(FROZEN_PAGE_FORMAT);
    applyPageMargins(osmd);
    applyMeasureNumbering(osmd);
    applyCursorStyle(osmd);
  } catch {
    /* an older OSMD without one of these — the reader still works, just unpaginated */
  }
}

/**
 * One measure number per LINE, on that line's first bar — the numbering a player navigates by.
 *
 * WHY IT MATTERS HERE AND NOT IN A GENERIC VIEWER. Page turns in this app are named by measure
 * number: `BreakEditor` asks the user to type the bar to turn at, and `pageBreaks.injectBreaks`
 * writes that number into the MusicXML. So the sheet has to answer the question the editor asks.
 * OSMD's default answers a different one — it labels each system's first bar AND then every
 * `MeasureNumberLabelOffset` bars (default 2), so a four-bar line reads `4, 6` and the page is
 * peppered with numbers nobody types. Worse, the reader RE-PAGINATES after every edit (a break
 * added, a size preset, a rotation), so the lines those numbers sit on are not the lines they sat
 * on a moment ago; a dense sprinkle makes the bar you mean harder to find, not easier. Exactly
 * one number where each line begins is the engraver's own convention, and it is the only
 * labelling that stays useful across a reflow.
 *
 * WHAT OSMD WILL NOT DO, said out loud rather than worked around: it never labels bar 1 when bar
 * 1 begins a line (`calculateMeasureNumberPlacement` skips `MeasureNumber === 1` at the head of a
 * system, unless the file PRINTS some other number there). That is the printed convention too —
 * a first bar is implied — so the opening line reads unnumbered, and nothing short of reaching
 * into the calculator changes it.
 *
 * Set on EngravingRules rather than passed as the `drawMeasureNumbersOnlyAtSystemStart` construct
 * option, so both readers share one definition and the slice-renderer gets it too. Unlike the
 * page margins next door it does NOT need re-asserting after every `setOptions`: that call
 * re-runs the compact preset, which touches CompactMode, credits and hidden notes only (verified
 * against 1.9.9, whole and sliced renders alike).
 */
export function applyMeasureNumbering(osmd: OpenSheetMusicDisplay): void {
  try {
    const rules = (osmd as unknown as { EngravingRules?: Record<string, unknown> }).EngravingRules;
    if (!rules) return;
    rules.RenderMeasureNumbers = true;
    rules.RenderMeasureNumbersOnlyAtSystemStart = true;
  } catch {
    /* an older OSMD without the rule — numbers just stay at OSMD's own interval */
  }
}

/**
 * Make the width OSMD engraves against the ENGRAVING's page width — never whatever the current
 * ARRANGEMENT did to the host — on every render, ours and the progressive renderer's alike.
 *
 * WHAT GOES WRONG WITHOUT IT. OSMD takes its page width from the DOM at the top of every render:
 *
 *     sheet.pageWidth = container.offsetWidth / zoom / UnitInPixels        (1.9.9, verified)
 *
 * The host is normally exactly one page wide, so that IS the frozen page — the invariant the
 * host's own style comment states. But the two-page SPREAD widens the host to two pages (its
 * leaves are inline-blocks and can only sit side by side inside a two-page box), and the spread is
 * decided in `refit`, which runs from `afterRender` — that is, BETWEEN the progressive renderer's
 * viewport-fill pass and its whole-score finish. The finish then measured a doubled host and
 * engraved ONE page twice as wide, while `applySpreadStyles` kept the white page cards one page
 * wide. Measured on a 50-bar drill at 48 units (a generated scale engraves narrow, so even the
 * 8-bar fill window already spills onto page 2 and arms the spread): OSMD page width 96 units
 * instead of 48, and 862px of notation drawn past the right edge of the card, onto the reader
 * grey — systems breaking at twice the card width and the pages that should have caught the
 * overflow never created. A generated exercise hits it hardest, but nothing about it is specific
 * to one: any score whose fill pass lands on page 2 in landscape does the same.
 *
 * WHY WRAP THE METHOD rather than pin at our own call sites: the render that reads the poisoned
 * width is inside `renderProgressively`, and a future one could be somewhere else again. The
 * method is the one place every render passes through. The swap is synchronous around a
 * synchronous layout — nothing paints at the pinned width, and the arrangement is put straight
 * back, so the spread's own two-page box survives untouched.
 */
export function pinEngravingWidth(
  osmd: OpenSheetMusicDisplay,
  host: HTMLElement,
  widthPx: () => number,
): void {
  const draw = osmd.render.bind(osmd);
  osmd.render = () => {
    const want = widthPx();
    if (!(want > 0)) {
      draw();
      return;
    }
    const arrangement = host.style.width;
    host.style.width = `${want}px`;
    try {
      draw();
    } finally {
      host.style.width = arrangement;
    }
  };
}

/**
 * Decide the page breaks and, if they differ from what the file already says, reload with them
 * injected. Returns true when the caller must re-render.
 *
 * The order is `pageBreaks.resolveBreaks`'s, not ours: a trusted publisher layout wins
 * wholesale, otherwise our heuristic, and the user's overrides are applied on top of whichever
 * won. The two sources are never blended — see that module for why merging them is the one
 * option that is wrong regardless of which was right.
 *
 * `capacityMeasures` comes from the render we just did: the number of measures OSMD actually
 * fitted on page 1 of the frozen page is a direct, honest measurement of page capacity, which
 * is a far better input than any estimate from the font size.
 */
async function applyPageBreaks(
  osmd: OpenSheetMusicDisplay,
  xml: string,
  frozen: FrozenSnapshot | null,
  overrides: BreakOverrides,
  /**
   * What OSMD is holding right now — the pristine `xml` on the first pass, and the previously
   * injected document on later ones.
   *
   * Load-bearing for REMOVAL. `injectBreaks` only ever adds, so re-paginating always starts from
   * the pristine XML; comparing the new injection against THAT would report "nothing changed"
   * when the user deletes a break, and the stale document already in the renderer would keep
   * breaking there. Comparing against what is loaded asks the only question that matters: is
   * the renderer showing something other than what the user has now asked for?
   */
  currentXml: string,
  /**
   * Ignore the engraver's page layout entirely — the fullscreen reader's rule (Ken): SIZE first,
   * then pages fill at that size and the user tweaks from there. Publisher's printed breaks are
   * never a starting point here, and neither is the constant-measure-count heuristic (which
   * half-blanked the sparser pages); the default is OSMD's OWN pagination via `naturalBase`.
   * (The inline surfaces keep publisher provenance + the heuristic; only this reader opts out.)
   */
  ignorePublisher: boolean,
  /**
   * OSMD's natural page-turn measures at this size (`naturalPageBreaks` of the un-injected
   * render) — the immersive reader's default page layout, and the stable base the user's own
   * turn edits (`overrides`) are resolved against. Ignored unless `ignorePublisher`.
   */
  naturalBase: number[],
): Promise<PaginationResult> {
  try {
    if (!frozen || frozen.measuresOnFirstPage <= 0) return NO_PAGINATION;
    const facts = readSheetFacts((osmd as unknown as { Sheet?: unknown }).Sheet);
    if (facts.measures.length === 0) return NO_PAGINATION;
    const tooLongToReflow = facts.measures.length > BREAK_REFLOW_MAX_MEASURES;
    // The INLINE surfaces keep the old behaviour (no context, no editor): they never offered the
    // panel prominently, and building one there would cost the publisher scan the cap exists to
    // avoid. The immersive reader gets its turns read-only — see `lockedReason`.
    if (tooLongToReflow && !ignorePublisher) return NO_PAGINATION;

    // The inline reader's break pipeline (below) keeps OSMD's RUNNING numbers; the immersive reader
    // speaks the PRINTED numbers the player reads and the editor shows, so its range is the printed
    // first/last (identical for editions where the two numberings agree). `naturalBase` already
    // arrives printed (`naturalPageBreaks` reads `MeasureBox.printed`).
    const lastFact = facts.measures[facts.measures.length - 1];
    const printedFirst = facts.measures[0].printed ?? facts.measures[0].number;
    const printedLast = lastFact.printed ?? lastFact.number;

    // IMMERSIVE READER: OSMD's own pagination already fills every page at the chosen size, so the
    // natural page turns ARE the default — no publisher, no constant-count heuristic. With no user
    // edits, do NOT repaginate (the natural layout stands, and half-blank bottoms with it); with
    // edits, inject the user's turns over the natural base and reflow (the note size then fits
    // them, `deriveUnits`). This is the whole of pagination for this reader.
    if (ignorePublisher) {
      const context: BreakContext = {
        publisher: [],
        computed: naturalBase,
        first: printedFirst,
        last: printedLast,
      };
      if (isEmptyOverrides(overrides)) return { reflowed: false, context, loaded: null };
      // Past the cap the turns are SHOWN but not editable: applying an edit is the expensive part
      // (a second load + render of a very long score), not listing where the pages already break.
      // Read-only with the reason beats a button that silently does nothing.
      if (tooLongToReflow) {
        return {
          reflowed: false,
          context,
          loaded: null,
          lockedReason:
            "This score is too long to re-paginate, so its page turns follow the edition as engraved.",
        };
      }
      const breaks = resolveBreaks({
        publisher: [],
        heuristic: naturalBase,
        overrides,
        firstMeasure: printedFirst,
      });
      const injected = injectBreaks(xml, breaks);
      if (injected === currentXml && breaks.length === 0) return { reflowed: false, context, loaded: null };
      osmd.setOptions({ newPageFromXML: true, newSystemFromXML: false });
      applyPageMargins(osmd); // setOptions re-runs the compact preset, which zeroes these
      applyCursorStyle(osmd);
      if (injected === currentXml) return { reflowed: true, context, loaded: null };
      await osmd.load(injected);
      return { reflowed: true, context, loaded: injected };
    }

    // ONE scan of the (possibly multi-MB) XML, not two. `publisherBreaks(xml)` internally
    // re-runs `analysePublisherLayout(xml)`, so calling both walked the whole document twice
    // on every open — pure waste, since the trusted breaks are just this analysis's own
    // `pageBreaks`. Derive them here; `pageBreaks.test.ts` pins that this equals
    // `publisherBreaks` so the shortcut can't drift.
    // Below here is the NON-immersive path only (the immersive reader returned above): the inline
    // preview and live stage keep publisher provenance and the turn-quality heuristic.
    const analysis = analysePublisherLayout(xml);
    let publisher = analysis.sufficiency === "trusted" ? analysis.pageBreaks : [];
    // A publisher's page breaks are sized for PRINT density, and the frozen engraving is
    // deliberately ~1.4× print (see FROZEN_PAGE_WIDTH_UNITS) — so an edition's pages can
    // simply not FIT our A4. Honouring them anyway makes OSMD overflow each publisher page
    // onto a capacity-broken continuation: "page turn at m.22" then spans TWO real screens
    // and every turn lands mid-thought. So the publisher is trusted only when their widest
    // page fits the capacity this exact engraving measured (×1.25 slack — a slightly full
    // page compresses fine; a 2× page never does). Demoted, their SYSTEM breaks still
    // restrict the heuristic below, so we never split a line the engraver set.
    // SIZE FIRST, THEN FILL (Ken's rule). Capacity was just measured at the user's CHOSEN size,
    // so the engraver's page layout is only worth keeping when it still fills THAT page — no
    // blank bottoms, no overflow. Trust the publisher's breaks only when every page lands in a
    // sensible band of the measured capacity; the natural short LAST page is exempt (a piece just
    // ends). Otherwise drop them and recompute to fill.
    if (publisher.length > 0 && frozen.measuresOnFirstPage > 0) {
      const cap = frozen.measuresOnFirstPage;
      const firstNum = frozen.firstMeasureNumber ?? facts.measures[0].number;
      const lastNum = facts.measures[facts.measures.length - 1].number;
      const bounds = [firstNum, ...publisher, lastNum + 1];
      const spans: number[] = [];
      for (let i = 1; i < bounds.length; i++) spans.push(bounds[i] - bounds[i - 1]);
      const overflows = Math.max(...spans) > cap * 1.25; // a page too full → OSMD doubles it
      const underfills = spans.slice(0, -1).some((s) => s < cap * 0.7); // a non-final page half-empty
      if (overflows || underfills) publisher = [];
    }
    // Kept only when it fills at this size; otherwise every path recomputes below.
    const keepPublisher = publisher.length > 0;
    const heuristic = keepPublisher
      ? []
      : heuristicBreaks({
          measures: facts.measures,
          capacityMeasures: frozen.measuresOnFirstPage,
          tempoBpm: facts.tempoBpm,
          // No `restrictTo`. At the user's chosen size the engraver's system breaks rarely fall
          // where OUR page fills, so pinning our page breaks to them stranded the last legal
          // break well short of full — the half-blank bottoms. We let OSMD re-flow systems freely
          // (`newSystemFromXML` off below) and break wherever the page actually fills.
        });
    // The same three inputs the editor shows provenance from, reported whatever happens below:
    // a score that needs no reflow still has a layout the user is entitled to see and edit.
    const context: BreakContext = {
      publisher,
      computed: heuristic,
      first: frozen.firstMeasureNumber ?? facts.measures[0].number,
      last: facts.measures[facts.measures.length - 1].number,
    };
    const breaks = resolveBreaks({
      publisher,
      heuristic,
      overrides,
      firstMeasure: frozen.firstMeasureNumber ?? undefined,
    });
    const injected = injectBreaks(xml, breaks);
    // `injectBreaks` is idempotent by construction, so an unchanged string means the file
    // already breaks exactly where we would — the common case for a trusted publisher layout.
    // NOT a reason to return early, and that was a real bug: `newPageFromXML` is off by default
    // in OSMD and was only ever turned on BELOW this line, so the one case where the file
    // already carries every break we want — a publisher-engraved edition — was also the one
    // case where the flag was never set, and OSMD paginated by capacity while `BreakEditor`
    // told the user "Following the page turns printed in this edition" and refused to let them
    // remove breaks that were not in force. The flag is an EngravingRules value read at layout
    // time, not at parse time, so setting it and re-rendering is enough; only a changed
    // document needs the reload.
    //
    // With no breaks at all there is nothing to honour and the flag would only license stray
    // directives in a file we already judged untrustworthy, so that case really does stop here.
    if (injected === currentXml && breaks.length === 0) {
      return { reflowed: false, context, loaded: null };
    }

    osmd.setOptions({
      newPageFromXML: true,
      // Keep the engraver's system breaks ONLY when we are reproducing their (well-filling) page
      // layout. Any recomputed layout re-flows systems freely so it can fill the chosen size —
      // holding sparse engraver systems is exactly what forced the half-blank pages.
      newSystemFromXML: keepPublisher,
    });
    // setOptions re-runs the compact preset, which silently resets BOTH of these. Margins were
    // being missed: compact mode reads PageTopMarginNarrow and the preset zeroes it, so every
    // pagination reflow left the first staff flush against the page edge and shaved the tempo
    // text, measure numbers, ledger lines and slurs off the top of every page.
    applyPageMargins(osmd);
    applyCursorStyle(osmd);
    if (injected === currentXml) return { reflowed: true, context, loaded: null };
    await osmd.load(injected);
    return { reflowed: true, context, loaded: injected };
  } catch {
    // Pagination is an improvement, not a requirement: a score that renders with OSMD's own
    // capacity-based page breaks is entirely usable, so nothing here may take the reader down.
    return NO_PAGINATION;
  }
}
