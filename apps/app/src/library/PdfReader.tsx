import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { base64FromBytes, hashBytes, useImports } from "../state/useImports.ts";
import { loadPdf, type PdfDoc } from "./pdfjs.ts";
import { discardCanvas, discardCanvasesIn } from "./canvasMemory.ts";
import { askSheetName } from "./nameOnSave.ts";
import { PageOrganizer, type PageOp } from "./reader/PageOrganizer.tsx";
import { ExportSheet } from "./reader/ExportSheet.tsx";
import { marksForCopy, marksForExistingCopy } from "./reader/copyMarks.ts";
import {
  composePlans,
  cropFitScale,
  cropRenderBox,
  identityPlan,
  isIdentityPlan,
  keptSize,
  planFor,
  planSignature,
  remapBookmarks,
  savePlan,
  type PlanPage,
} from "./reader/pagePlan.ts";
import { pushMarks } from "../api/marks.ts";
import { accountScope } from "../state/accountScope.ts";
import { useLibraryFolders } from "../state/useLibraryFolders.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { useReaderPrefs, WARM_TINT, unwarmPicked } from "../state/useReaderPrefs.ts";
import {
  addMark,
  canRedo,
  canUndo,
  loadDoc,
  marksOnPage,
  removeMarks,
  saveDoc,
  serializeDoc,
  spliceMarks,
  storageFor,
  useAnnot,
  type MarkSplice,
} from "./annot/markDoc.ts";
import { notePending } from "./annot/markPending.ts";
import { simplify, sweepDiscs, toPath } from "./annot/inkGeom.ts";
import { PRECISE_ERASE_SCALE, isCuttable, precisionErase } from "./annot/erasePrecise.ts";
import {
  cropPx,
  drawMarksOnPage,
  ERASE_RADIUS_FRACTION,
  exportAnnotatedPdf,
  exportPageSize,
  EXPORT_JPEG_QUALITY,
  HIGHLIGHTER_ALPHA,
  isFullPage,
  HIGHLIGHTER_COLOR,
  HIGHLIGHTER_WIDTH_FRACTION,
  hitMarkPixel,
  inkPointsPx,
  inkWidthPx,
  MARK_FONT_FAMILY,
  MARK_INK_COLOR,
  markPointPx,
  pageAspect,
  PEN_COLOR,
  PEN_WIDTH_FRACTION,
  PIXEL_INK_SIMPLIFY_TOLERANCE,
  STAMP_ART,
  STAMP_STROKE_FRACTION,
  stampSizePx,
  TAPE_COLOR,
  TAPE_WIDTH_FRACTION,
  FOUNTAIN_WIDTH_FRACTION,
  TEXT_SIZE_FRACTION,
  textSizePx,
  type ExportCanvas,
  type ExportPageSource,
  type PageBox,
  type PageCrop,
} from "./annot/exportPdf.ts";
import { type InkMark, type Mark, type MarkPt, type StampSymbol, type TapeMark, type TextMark } from "./annot/types.ts";
import { FOUNTAIN_FALLBACK_PRESSURE, fountainOutline, simplifyStroke } from "./annot/fountain.ts";
import type { EraserMode, PenStyle } from "./annot/StampPalette.tsx";
import { onPencilDoubleTap } from "./pencil.ts";
import {
  doubleTapZoom,
  IDENTITY as ZOOM_IDENTITY,
  isZoomed,
  pinch as pinchZoom,
  type Size as ZoomSize,
  type Vec as ZoomVec,
  type ZoomState,
} from "./pdfZoom.ts";
import {
  axisRange,
  clampAxis,
} from "./zoomPaging.ts";
import { releaseVelocity, sampleIsFresh, settleTurnScroll } from "./fingerTurn.ts";
import { createPageTurn, flipLayerStyle, type PageTurn } from "./reader/pageFlip.ts";
import { KEYBOARD_DISMISS_MS, TEXT_PANEL_TOP_PX, textPanelTop } from "./keyboardInset.ts";
import {
  StampGlyph,
  StampPalette,
  TOUCH_TARGET_PX,
  stampVectorNodes,
  type PaletteTool,
} from "./annot/StampPalette.tsx";
import { hoverCursor } from "./annot/hoverCursor.ts";
import {
  MenuToggle,
  menuActionLabelStyle,
  menuActionRowStyle,
  menuBackRowStyle,
  menuChevronStyle,
  menuDividerStyle,
  menuHintStyle,
  menuLabelStyle,
  menuPanelStyle,
  menuRowStyle,
  segBtnStyle,
  segGroupStyle,
} from "./reader/readerMenu.tsx";
import { SheetToolButtons, SheetToolWindows, useSheetTools } from "./reader/sheetTools.tsx";
import { PedalSettingsPanel } from "./reader/PedalSetup.tsx";
import { accountHasScan, sendHoldHint, sendRowState, sendScanFromReader, wholeMb } from "./shelf/scanSync.ts";
import { useLibraryHold } from "./syncHold.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useConnectivity } from "../state/useConnectivity.ts";
import { PEDAL_CHAIN_MS, usePagePedal, usePedalPrefs } from "./reader/usePagePedal.ts";
import {
  fingerDrawLock,
  fingerGesture,
  isPenPointer,
  routePointer,
  secondFingerNavigates,
  WRITER_DEFAULT_TOOL,
  type AnnotTool,
} from "./layout/penRouting.ts";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import {
  getReaderEntry,
  putReaderDoc,
  releaseReaderDoc,
  type ReaderCacheEntry,
} from "../state/useReaderSession.ts";
import { useMarksFullscreenReader } from "../state/useFullscreenReader.ts";
import {
  usePenPresence,
  penModeNow,
  notePenContact,
  notePenPointer,
  syncPenModeForOpen,
} from "./layout/penPresence.ts";
import {
  budgetedPages,
  diskRestoreTargets,
  imgAttachTargets,
  isNear,
  KEEP_WINDOW,
  layoutSignature,
  LIVE_CANVAS_BUDGET_PX,
  PLACEHOLDER_BUDGET_PX,
  PLACEHOLDER_SCALE,
  PLACEHOLDER_WINDOW,
  placeholderPx,
  prerenderOrder,
  rasterCap,
  renderPlan,
  stalePages,
  sweepAction,
  touchRaster,
  type HostState,
} from "./layout/readerWindow.ts";
import { INK_SCREEN_MAX_BYTES, blobHasInk, canvasHasInk } from "./pageInk.ts";
import { dropPage, openLayout, readPage, writePage } from "./pageStore.ts";
import { RENDER_DEADLINE_MS, withDeadline } from "./renderDeadline.ts";
import {
  closeReaderSession,
  describeCrash,
  markReaderCrumb,
  markReaderVisibility,
  openReaderSession,
  type ReaderBreadcrumb,
  type ReaderCrash,
} from "./readerForensics.ts";
import {
  firstPageOfScreen,
  lastPageOfScreen,
  pageSide,
  screenOfPage,
  startsScreen,
} from "./layout/screenPairing.ts";
import { pageRangeLabel } from "./layout/pageRange.ts";
import { pageEdgeShadow, pageSlotHeight, pageSlotWidth } from "./layout/pageFrame.ts";
import { deadPointers, GESTURE_WATCHDOG_MS } from "./layout/gestureWatchdog.ts";
import { livePathD } from "./layout/livePath.ts";
import { nextBookmark, useBookmarks } from "./bookmarks.ts";
import {
  ArrowsHorizontalIcon,
  ArrowsVerticalIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  GearIcon,
  PencilIcon,
  RecorderIcon,
  ShareIcon,
  StarIcon,
} from "../ui/icons.tsx";
import { RecordingsPanel } from "./RecordingsPanel.tsx";
import { useRecordings } from "./recordings.ts";
import {
  THUMB_CACHE_CAP,
  THUMB_MAX_PX,
  ThumbCache,
  thumbsToRender,
  visibleThumbRange,
} from "./thumbs.ts";
import { useBackButton } from "../ui/hardwareBack.ts";
import { useTf } from "../i18n.ts";

/**
 * The shared policy speaks `AnnotTool`, which has no `text` member — text is a PDF-only tool.
 * It places on a single deliberate tap, exactly like a stamp, so it is ROUTED as one; only the
 * `tool === "text"` branch of the pointer handlers actually opens the text box. This keeps one
 * policy table in charge of who-draws without teaching it a tool the other surface can't have.
 *
 * At module scope because it closes over nothing — it is a pure rename, and keeping it out of the
 * component body means the pointer handlers all read the same function identity.
 */
const routeTool = (t: Tool): AnnotTool => (t === "text" ? "stamp" : t);

/**
 * Full-screen reader for an imported PDF scan (IMSLP or a picked file). Read-only —
 * a scan carries no note data, so there's no cursor, playback or grading here; it's
 * the picture-book cousin of FullscreenScore, sharing its shell (portal overlay,
 * scroll-snap pages, tap-to-toggle chrome, page counter, Escape + body-scroll-lock)
 * but rendering pdf.js canvases instead of notation.
 *
 * Pages near the one on screen are rendered by an idempotent reconcile pass (see
 * reconcile), and far-away canvases are released — a 40-page scan at 2× DPR would
 * otherwise pin hundreds of MB and crash the tab on a phone. A released page is NOT
 * reduced to a blur, though: its finished pixels live on as a persistent full-res `<img>`
 * over its cached JPEG (see attachRasterImg), so once a page has rendered it never goes
 * blank, never drops resolution, and never renders again — the low-res placeholder
 * machinery survives only as the encode-failure fallback. Wrappers are created up front
 * at each page's true aspect so the scrollbar length and page counter are correct before
 * any page has drawn.
 */
/**
 * Pages are laid out to READ, not to zoom: one page filling the screen upright, and a
 * two-page spread turned sideways — the way music actually sits on a stand. Each screen
 * is a scroll-snap target, so a swipe turns the page (or the spread) rather than
 * scrolling into an arbitrary position. That replaces the old A/AA/AAA size presets,
 * which only ever produced a page too big or too small for the screen you were on.
 */
const pagesPerScreen = (landscape: boolean): number => (landscape ? 2 : 1);

/**
 * Filmstrip geometry. The tile is sized from the PAGE's own aspect so a strip of orchestral
 * portrait pages reads as pages rather than as uniform grey chips — matching the reference the
 * user pointed at, where the thumbnails are recognisably the music.
 */
const THUMB_TILE_H = 92;
/** Gap between tiles, and the strip's own padding. Tight, so many pages are reachable at once. */
const THUMB_TILE_GAP = 4;
/**
 * How many thumbnails to start per pass.
 *
 * They share the reader's per-page render queue, so this is a fairness limit, not a throughput
 * one: the page being READ must not wait behind a scrub's worth of tiles.
 */
const THUMB_CONCURRENCY = 2;

/** How long the chrome stays up, with no activity, before it hides itself. */
const CHROME_AUTOHIDE_MS = 3000;

/** The full horizontal step of one tile, including its gap — the strip's scroll grid. */
const thumbTilePx = (box: PageBox | undefined): number => {
  const aspect = box && box.height > 0 ? box.width / box.height : 0.72;
  return Math.round(THUMB_TILE_H * aspect) + THUMB_TILE_GAP;
};
/** Cap the backing-store resolution: past 2× the extra pixels cost memory for no
 *  visible gain on a scan. */
const DPR_CAP = 2;
/**
 * Hard ceiling on a canvas's backing store, in pixels.
 *
 * iOS/WKWebView refuses to allocate a canvas past roughly 16.7M px — and it does so
 * SILENTLY: getContext() still hands back a context, drawing reports no error, and the
 * page comes out BLANK. Pages are fitted to the screen now so this is headroom rather
 * than a limit we expect to reach, but a very large page on a 3× screen could still
 * cross it — and a slightly soft page beats no page at all.
 */
const MAX_CANVAS_PX = 12_000_000;
/**
 * Does this canvas still hold real pixels?
 *
 * A canvas is "live" only if it is attached AND has a non-zero backing store. Both halves
 * matter: `discardCanvas` leaves zeroed canvases behind for a moment, and a page whose render
 * was cancelled has no canvas at all. This is the DOM-side half of the never-blank invariant
 * (`stalePages`) — the truth the `renderedRef` claim is checked against.
 */
const hostHasLiveCanvas = (host: HTMLDivElement | undefined | null): boolean => {
  const c = host?.querySelector("canvas");
  // A PLACEHOLDER does not count. This predicate is what `stalePages` tests the `renderedRef`
  // claim against, and the claim means "this page holds its FULL render". Counting the cheap
  // stand-in left behind by `shrinkToPlaceholder` as proof kept the claim alive across the
  // demotion, so `renderPage` refused the page for ever and it stayed low-resolution the next
  // time it scrolled back into view. Treating it as unrendered drops the claim, and the page is
  // re-rendered at full resolution the moment it re-enters the live window.
  if (c instanceof HTMLCanvasElement && c.dataset.ph === "1") return false;
  return !!c && c.width > 0 && c.height > 0;
};
/**
 * Does this host show the page's PERSISTENT full-resolution raster `<img>`?
 *
 * A deliberate SIBLING of `hostHasLiveCanvas`, never folded into it: claims (`renderedRef`)
 * mean "holds a live render CANVAS", and the never-blank self-heal (`stalePages`) is pinned to
 * that meaning. An img-backed page holds no canvas and no claim — it is done, permanently, and
 * both predicates saying "no" to each other is what keeps the two systems from fighting.
 */
const hostShowsRasterImg = (host: HTMLDivElement | undefined | null): boolean => {
  const img = host?.querySelector("img");
  if (!(img instanceof HTMLImageElement) || img.dataset.raster !== "1") return false;
  // An img whose load FINISHED with no pixels (a genuinely failed blob fetch/decode — e.g. its
  // URL was revoked in the narrow pending-eviction window) is NOT a display, and saying "shown"
  // here would enshrine a blank page for the session: the sweep would keep-img and renderPlan
  // would bump-lru for ever, with nothing left to heal it. Reporting it absent makes the next
  // reconcile re-attach from the live blob (minting a fresh URL) — the img analogue of the
  // width>0 check above. A load still in flight (`complete === false`) counts as shown; it
  // resolves either way by the next pass.
  return !(img.complete && img.naturalWidth === 0);
};
/** The one DOM fact the sweep and the render planner decide from — see `HostState`. */
const hostStateOf = (host: HTMLDivElement): HostState => {
  if (hostShowsRasterImg(host)) return "img";
  const c = host.querySelector("canvas");
  if (!(c instanceof HTMLCanvasElement)) return "empty";
  return c.dataset.ph === "1" ? "placeholder" : "full-canvas";
};
/**
 * Run work once the main thread is free, so it can never stall a swipe.
 * requestIdleCallback only reached Safari recently, hence the timeout fallback.
 */
/**
 * How many times a deferred raster encode will step aside for a gesture before giving up.
 * ~8 idle turns covers any realistic pinch; past that the cache entry is not worth the risk of
 * an encode landing on a gesture, and losing it only costs one re-decode next visit.
 */
const MAX_ENCODE_DEFERRALS = 8;
/**
 * How often the background prerender pass asks whether the reader has gone quiet.
 *
 * A quarter-second is short enough that a pass resumes within a page-turn of the reader
 * settling, and long enough that waiting through a minute of continuous reading costs a few
 * hundred no-op callbacks rather than a few thousand.
 */
const PRERENDER_POLL_MS = 250;
/**
 * How long the background walk waits for the layout to hold still before it starts banking
 * pages — see `startPrerender` for why banking under a layout that is about to change costs a
 * whole second copy of the document.
 *
 * A second and a bit: comfortably past the shell-driven resizes that land just after a reader
 * opens (a status bar hidden from an effect, a safe-area inset settling, a keyboard), and short
 * enough that a reader still on page 1 has the walk under way before they turn.
 */
const PRERENDER_START_DELAY_MS = 1200;
/**
 * How many times a page may finish a render having drawn nothing before the reader stops asking
 * for another pass on its behalf (see the outer `finally` in `renderPage`).
 *
 * Small on purpose: the honest reasons a job gives up — a rebuild, a gesture, a release — are
 * transient and clear within a pass or two, so a handful of retries covers every one of them.
 * What the bound exists for is the case nobody has thought of yet: without it, one page that can
 * never draw would ask for reconcile passes for the life of the session.
 */
const MAX_BLANK_RETRIES = 4;
/**
 * How many times a page that RENDERED WHITE is thrown away and rendered again.
 *
 * Different failure from `MAX_BLANK_RETRIES` above, which counts jobs that ended with no pixels
 * at all. This one counts jobs that finished, reported success, and drew nothing but the page
 * background — pdf.js's answer to an image it could not get ready (see `pageInk`). That is
 * usually a moment rather than a fact: the decoder was starved of memory, and a second attempt a
 * beat later draws the page in full. So the render is discarded and re-asked for.
 *
 * Deliberately small, because the case it CANNOT distinguish is a page that is genuinely blank —
 * a rest page, an empty verso — and those must not be re-rendered for ever. Two retries then the
 * white render is accepted and shown; it is never cached either way, so the next visit is a
 * fresh chance rather than an inherited failure.
 */
const MAX_BLANK_RENDER_RETRIES = 2;
/**
 * How many cached pages may be read back from disk at once (see `pumpDiskRestores`).
 *
 * Three: enough to keep the read-ahead ahead of a fast flick, few enough that opening a fully
 * cached score does not put a couple of dozen multi-megabyte decodes on the same frame.
 */
const MAX_DISK_READS_IN_FLIGHT = 3;
/**
 * How one page of the background walk ended.
 *
 * The distinction that matters is "failed" vs "not-now": a page that cannot be stored must
 * leave the walk or it is retried for ever, while a page whose render was merely cancelled by a
 * gesture must stay in it or a reader turning pages steadily would retire the document
 * page by page without noticing.
 */
type PrerenderResult = "stored" | "not-now" | "failed";
const idle = (fn: () => void): void => {
  const ric = (window as unknown as {
    requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
  }).requestIdleCallback;
  if (typeof ric === "function") ric(fn, { timeout: 2000 });
  else window.setTimeout(fn, 200);
};
/**
 * What a touch on the page does.
 *
 * `select` is the default and is not a no-op tool — it is the state in which the annotation
 * overlay takes NO pointer events at all, so swipes reach the scroll-snap container and
 * turn pages exactly as they did before annotation existed. Every other tool captures the
 * gesture. Reading is the overwhelmingly common activity on a stand, so it stays the mode
 * you fall back into rather than one you have to select.
 *
 * The names come from `StampPalette.PaletteTool` — the same vocabulary the notation reader
 * uses — so the two surfaces cannot drift into calling the eraser different things.
 */
type Tool = PaletteTool;

/**
 * The stamp offered when the palette has never been opened.
 *
 * A down-bow: the single most-placed mark on a violin part, and the one a student is most
 * often told to add during a lesson.
 */
const DEFAULT_STAMP: StampSymbol = "bowDown";

/** Marks are authored on the STUDENT layer. `types.ts` reserves a teacher layer for a
 *  later sync; nothing in this reader can produce one, so it is pinned rather than
 *  plumbed through as an option nobody can change. */
const AUTHOR_LAYER = "student" as const;

/** Ids only have to be unique within one document; `crypto.randomUUID` is available in
 *  every context this ships to (WKWebView is a secure context) with a time+random
 *  fallback so a mark can never fail to be created. */
const newId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export function PdfReader({
  importId,
  title,
  onClose,
}: {
  importId: string;
  title: string;
  onClose: () => void;
}) {
  const tf = useTf();
  // Tell the app shell it is covered, so the studio's practice clock can follow
  // you in here — the bars it normally speaks through are all underneath us.
  useMarksFullscreenReader();
  const hostRef = useRef<HTMLDivElement>(null);
  const docRef = useRef<PdfDoc | null>(null);
  const wrappersRef = useRef<HTMLDivElement[]>([]);
  /**
   * Each page wrapper holds TWO fixed children: the canvas host and the overlay host.
   *
   * This split is what keeps marks and pixels independent. The renderer swaps a page's
   * canvas constantly — full render, shrink to placeholder, restore from the raster cache —
   * and it does so with `replaceChildren`, which would destroy anything else living in the
   * wrapper. Portaling the SVG overlay into its own host means a re-raster cannot disturb
   * the marks, and, in the other direction, drawing a mark never touches the canvas host,
   * so annotating a page NEVER triggers a re-render of it.
   */
  const canvasHostsRef = useRef<HTMLDivElement[]>([]);
  const overlayHostsRef = useRef<HTMLDivElement[]>([]);
  /**
   * Pages CLAIMING a live canvas (1-based).
   *
   * Read the word "claiming" literally — this is an assertion, not a fact, and the blank-page
   * bug is what it looks like when the assertion is wrong. A page is added here at REQUEST time,
   * before its render has drawn anything, so between the request and the attach the claim is
   * unbacked; if the render is then cancelled (a pinch starts, the page is released) on a path
   * that fails to un-claim it, `renderPage` refuses to try again — for ever — and the page stays
   * white. `reconcile` therefore re-derives it from the DOM every pass (see `stalePages` +
   * `hostHasLiveCanvas`) rather than trusting it. Never treat membership here as proof of pixels.
   */
  const renderedRef = useRef<Set<number>>(new Set());
  /**
   * Pages whose render job is between "requested" and "settled".
   *
   * The missing distinction the self-heal needs: an empty canvas host means "blank, re-render
   * me" ONLY if no render is currently on its way to filling it. Without this, the self-heal
   * would un-claim every page mid-render and start a second concurrent one — and pdf.js answers
   * a double render by painting the page WHITE (see `tasksRef`), which is the bug, not the fix.
   * `tasksRef` cannot serve: it covers only the pdf.js rasterise, not the getPage /
   * createImageBitmap awaits either side of it.
   */
  const inFlightRef = useRef<Set<number>>(new Set());
  /**
   * Pages whose canvas host currently holds SOME pixels — a full canvas, the fallback
   * placeholder, or the persistent raster img, however they got there.
   *
   * `renderedRef` is a record of INTENT (who is allowed to be sharp); this is a record of FACT
   * (who is costing memory). They diverge, and the divergence is the leak the budget missed: a
   * render whose claim was dropped mid-flight, and every placeholder, hold real backing store
   * while appearing in no claim set. The reconcile sweep iterates THIS to decide each resident
   * page's fate (see `sweepAction`), so a canvas cannot become invisible to the budget merely
   * by losing its claim.
   *
   * Maintained at the three sites that attach a canvas (the raster fast path, the pdf.js render,
   * and `shrinkToPlaceholder`) and at the two that remove one. Over-counting is harmless — the
   * sweep verifies each entry against the DOM and prunes it — but under-counting leaks, which is
   * why it is written at attach time rather than derived.
   */
  const paintedRef = useRef<Set<number>>(new Set());
  /**
   * Backing-store pixels ONE fitted page canvas costs at the current layout, so the eviction
   * policy can be expressed as a memory budget rather than a page count (see
   * `LIVE_CANVAS_BUDGET_PX`). Computed by the build pass, which is the only place that knows the
   * fitted page size and the DPR. 0 until the layout has been measured — `budgetedPages` treats
   * that as "unknown" and falls back to the plain window.
   */
  const canvasPxRef = useRef(0);
  // In-flight pdf.js render tasks, by page. pdf.js hands out ONE PDFPageProxy per page,
  // and rendering it twice concurrently makes the second render lose its image objects:
  // it warns "Dependent image isn't ready yet" and paints the page background WHITE with
  // no scan on it — no exception, so it looks exactly like an empty sheet. Keeping the
  // task lets us refuse a second render and cancel one before dropping its canvas.
  const tasksRef = useRef<Map<number, { cancel: () => void }>>(new Map());
  // Per-page work queue. Cancelling a render and calling pdf.js's cleanup() are both
  // asynchronous, so flicking back and forth could land a cleanup INSIDE the next
  // render and wipe a page that had just drawn — leaving it white for good. Chaining
  // each page's work means the previous render fully unwinds before the next starts.
  const chainRef = useRef<Map<number, Promise<void>>>(new Map());
  /**
   * Raster cache: a page's finished pixels, as a compressed JPEG, keyed by page.
   *
   * A live canvas is ~20MB, so only a few can stay resident — but re-rendering from the
   * PDF costs a full JPEG2000 decode (pdf.js does it in WASM, and pg.cleanup() forces it
   * to start over), which is the ~second-long gap that showed as a blank or soft page.
   * A JPEG of the same pixels is ~300KB, so EVERY page a reader has opened can be kept
   * for the whole session and DISPLAYED, permanently, as a full-res `<img>` over its blob
   * (see attachRasterImg) — no restore step at all on a revisit, never touching the PDF
   * again. This is what a normal PDF viewer does: decode once, then page from cache.
   *
   * Invalidated whenever the layout changes, since the pixels are resolution-specific.
   *
   * This map is OWNED BY the session store (`useReaderSession`), not by this component: the
   * load effect points `rasterRef` at the open scan's `ReaderCacheEntry.rasters`, so the
   * finished pixels SURVIVE a tab-bounce remount and a returning reader restores them in a
   * frame instead of re-decoding the PDF. Bounded by an LRU cap (see `touchRaster`).
   */
  const rasterRef = useRef<Map<number, Blob>>(new Map());
  /**
   * Object URL per cached raster, so the page can be DISPLAYED as a persistent full-res
   * `<img>` (see `attachRasterImg`) instead of restored into a canvas on every revisit.
   *
   * COMPONENT-owned, deliberately — the blobs outlive this mount in the session store, but a
   * URL held after unmount would leak (nothing left to revoke it), so URLs are created lazily
   * per mount and revoked on unmount / import switch / layout change; a remount recreates them
   * from the surviving blobs for pennies. One rule keeps every path safe: NEVER revoke a URL
   * whose img is still attached — WebKit purges decoded img buffers under memory pressure and
   * re-decodes from the URL at the next paint, so revoking under a live img is a page that
   * goes blank at some arbitrary later moment. Teardown always detaches first (see the sweep).
   */
  const rasterUrlRef = useRef<Map<number, string>>(new Map());
  /** Pages whose raster img is between `decode()` and its attach — so two reconcile passes
   *  can't build the same img twice. Always cleared when the decode settles, either way. */
  const imgPendingRef = useRef<Set<number>>(new Set());
  /**
   * THE SAME PIXELS, ON DISK — what makes reopening the app instant instead of blank.
   *
   * `rasterRef` is a heap map, and the heap does not survive the app going away: swipe Tentacle
   * out of the app switcher, or let iOS discard the web content process under memory pressure,
   * and every page has to be decoded from the PDF again from page one. So each finished page's
   * JPEG is also written to the durable page store (`pageStore.ts`), and the next open reads it
   * straight back.
   *
   * Three refs, one idea:
   *  - `diskRef` — WHICH (document, layout) the cached page list below belongs to, or null when
   *    nothing is addressable yet. Both halves matter, and it is re-checked on every async
   *    completion. The layout half because a rotation mid-read means pixels read at the old
   *    size must not be attached at the new one. The DOCUMENT half because `PdfReader` is
   *    mounted without a React key (see `LibraryHome` / `LibraryDetail`), so `importId` can
   *    change with no unmount — and the build effect that refreshes this only re-runs when the
   *    page COUNT changes, so switching between two scans of equal length would otherwise leave
   *    one score's page list pointed at the other's pixels. Nulled by the load effect, which is
   *    the one effect keyed on `importId`, so the worst case is a cache miss, never wrong pages.
   *  - `diskPagesRef` — which pages the store holds for that pair. Read once on open (one
   *    directory listing), then maintained as pages are written.
   *  - `diskPendingRef` — pages between "read requested" and "blob in hand", so two reconcile
   *    passes can't issue the same read.
   */
  const diskRef = useRef<{ docId: string; key: string } | null>(null);
  const diskPagesRef = useRef<Set<number>>(new Set());
  const diskPendingRef = useRef<Set<number>>(new Set());
  /**
   * The background pass that renders the pages nobody has looked at yet, and the pages it gave
   * up on.
   *
   * WHY: the reader used to rasterise a page only when it came into the live window, so opening
   * a scan at page 1 left page 2 undrawn until you turned to it — every first turn cost a
   * multi-hundred-millisecond pdf.js decode. The pass walks the whole document in the
   * background (nearest page first, only while the reader is at rest) and writes each page to
   * the disk store, so after one quiet pass every page of the score is instant, in this session
   * and in every session after it.
   *
   * The token is how a rebuild/unmount stops a walk that may be sitting inside a render: the
   * loop re-checks `stop` after every await. `prerenderFailedRef` holds pages whose pixels
   * could not be stored (a full disk), so the loop moves on rather than retrying one page for
   * ever — `prerenderOrder` would otherwise hand back the same uncached page every time.
   */
  const prerenderRef = useRef<{ stop: boolean } | null>(null);
  /** The timer for a walk that has been asked for but is waiting for the layout to hold still —
   *  see `startPrerender`. Non-zero means "scheduled, not running". */
  const prerenderStartRef = useRef(0);
  const prerenderFailedRef = useRef<Set<number>>(new Set());
  /**
   * Pages the LIVE renderer threw on, so it stops asking for them.
   *
   * `reconcile` re-derives the whole live window on every scroll and every settle, so a page
   * that cannot be drawn was re-requested a few times a second for as long as it stayed on
   * screen — and every attempt allocated a full-page canvas (~20MB at phone DPR) and a fresh
   * pdf.js decode of the page image before it failed. That is the difference between a broken
   * page and a dead app: a reader left sitting on a scan whose pages all fail ran out of memory
   * within seconds. One attempt per page, then the reader waits to be asked again — a rebuild
   * (rotate, resize, reopen) or the Retry in the error line clears this.
   */
  const renderFailedRef = useRef<Set<number>>(new Set());
  /** How many times a page has finished a render job with nothing on screen — the bound on the
   *  retry nudge in `renderPage`'s outer finally. Cleared with the rest of the per-layout state. */
  const retryRef = useRef<Map<number, number>>(new Map());
  /** How many times a page has come back from a SUCCESSFUL render with nothing drawn on it —
   *  the bound on the re-render in `renderPage`. See `MAX_BLANK_RENDER_RETRIES`. */
  const blankRendersRef = useRef<Map<number, number>>(new Map());
  /**
   * Pages whose cached JPEG would not decode as an `<img>`, so the reader stops caching them.
   *
   * The sibling of `renderFailedRef`, and it exists for the same reason: to stop a recovery
   * being a loop. A raster that fails to decode is dropped so the page can be drawn from the
   * PDF again (see the img `error` handler) — but the fresh render encodes a JPEG and caches it
   * straight back, and if the encode is what is broken, the same blob fails again and the page
   * cycles render → cache → fail → render for the life of the session. One drop per page, and
   * from then on the page simply lives without a cached copy: it draws as a live canvas in the
   * window and falls back to the low-res placeholder outside it, which is exactly the behaviour
   * the reader had before the raster tier existed. Cleared by a rebuild, like its sibling.
   */
  const noRasterRef = useRef<Set<number>>(new Set());
  // The whole session-cache entry for the open scan (doc + rasters + LRU order + layout key),
  // so renderPage can bump the LRU and the build pass can decide whether the surviving rasters
  // are still valid for the current layout. Null until the load effect resolves.
  const entryRef = useRef<ReaderCacheEntry | null>(null);
  /**
   * How many pages the reader SHOWS. That is the arrangement's length when this scan has one
   * (see `plan`), not the file's page count — every page number in this component, in the
   * filmstrip, in the bookmarks and in the "3 / 12" counter is a DISPLAY page.
   */
  const [numPages, setNumPages] = useState(0);
  /**
   * How this scan is arranged — reordered, duplicated, trimmed — or null for "as scanned".
   *
   * The file on disk is never rewritten (see `reader/pagePlan.ts` for why: its id is the hash
   * of its own bytes, and seven stores hang off that id). Only the handful of places that ask
   * pdf.js for a page translate, through `srcOf`; marks stay keyed to the page of the FILE
   * they were drawn on, so no arrangement can move or destroy a marking.
   */
  const [plan, setPlan] = useState<PlanPage[] | null>(null);
  /** The live plan for the synchronous render/pointer paths, which cannot wait for a render. */
  const planRef = useRef<PlanPage[] | null>(null);
  planRef.current = plan;
  /** Pages the FILE has — the ceiling every plan is resolved against. */
  const sourcePagesRef = useRef(0);
  /**
   * WHICH SCAN the three values above actually describe.
   *
   * The reader can be handed a different `importId` without unmounting — a share-in arriving
   * while a scan is open switches it in place (see useSharedImport) — and until the new
   * document's page count lands, `numPages`, `plan` and `sourcePagesRef` still hold the
   * PREVIOUS one's. That is not merely a stale render: the ⚙ menu's "Organize pages…" is
   * enabled on `numPages`, and saving from the organizer writes `savePlan(importId, …)` — the
   * OLD document's arrangement filed under the NEW document's key, which the reader then
   * honours the next time it opens. The star writes bookmarks the same way. So the geometry is
   * dropped the moment the id it belongs to stops being the open one.
   */
  const adoptedForRef = useRef<string | null>(null);
  /** The file's page (1-based) and crop behind display page `n` (1-based). */
  const viewOf = (n: number): PlanPage => planRef.current?.[n - 1] ?? { src: n };
  /** The file's page behind display page `n` — what every `doc.getPage` call must ask for. */
  const srcOf = (n: number): number => viewOf(n).src;
  /** 0-based, for the mark document: `Anchor.page` is a page of the FILE. */
  const srcIndexOf = (displayIndex: number): number => srcOf(displayIndex + 1) - 1;
  /**
   * Take up this scan's stored arrangement, now that the file's page count is known.
   *
   * The ref is written BEFORE the state: the layout effect and the render jobs it starts read
   * `planRef` synchronously, and a build that ran against "no arrangement" would ask pdf.js
   * for the wrong pages and cache them under the arrangement's key.
   */
  const adoptPlan = (sourceCount: number): void => {
    sourcePagesRef.current = sourceCount;
    const arranged = planFor(importId, sourceCount);
    planRef.current = arranged;
    setPlan(arranged);
    setNumPages(arranged ? arranged.length : sourceCount);
    adoptedForRef.current = importId;
  };
  /**
   * Forget the open document's geometry — see `adoptedForRef`.
   *
   * `numPages === 0` is what the rest of the reader reads as "there is nothing open here": it
   * disables the organizer and the export, and it makes the layout effect bail, which runs the
   * previous build's cleanup and takes the old wrappers and canvases down with it. Emptying
   * `pageGeom` unmounts the overlay portals in the same commit rather than leaving React holding
   * containers that have left the document.
   */
  const forgetDocument = (): void => {
    sourcePagesRef.current = 0;
    planRef.current = null;
    adoptedForRef.current = null;
    setPlan(null);
    setNumPages(0);
    setPageGeom([]);
  };
  const [page, setPage] = useState(1);
  // Last known page. Only a fallback for before the layout has been measured —
  // everything that matters reads currentPage(), which is derived from live scroll.
  const pageRef = useRef(1);
  /**
   * True from the instant the layout rebuild empties the scroller until it has put the reader
   * back on its page — the window in which the live scroll offset is a LIE.
   *
   * `replaceChildren()` collapses the container, so the browser clamps the offset to 0 and
   * queues a scroll event; the scroll effect (which re-runs on the same axis/size change) also
   * calls `apply()` once on mount. Either would derive "page 1" from that empty scroller and
   * write it to `pageRef` — destroying the very value the rebuild reads back to restore the
   * reader's place, which is why flipping the page-turn axis on page 40 landed on page 1.
   * So while this is set, the page derivation is suspended: the rebuild owns the offset.
   */
  const rebuildingRef = useRef(false);
  // Geometry of the current layout, so the scroll handler can turn a scroll offset into
  // a page number without re-deriving the layout.
  const perScreenRef = useRef(1);
  // Does page 1 stand alone in the spread (see `coverAlone` in useReaderPrefs)? Held as a ref
  // beside `perScreenRef` because the page↔screen mapping is read from imperative scroll/gesture
  // paths, and it is only true once the layout that honours it has actually been built.
  const coverAloneRef = useRef(false);
  /**
   * The SAME two numbers, mirrored into state for the render pass: the top bar names the screen it
   * is on ("2–3 / 40" for an open book), and a ref cannot tell React the arrangement just flipped.
   * Written where the refs are, from the layout that was actually built — deriving it a second time
   * from the window's own orientation would be the drift `screenPairing` exists to prevent.
   */
  const [pairing, setPairing] = useState({ perScreen: 1, coverAlone: false });
  const screenSizeRef = useRef(1);
  const axisHorizontalRef = useRef(false);
  // True while a swipe is actually moving. Heavy work (a fresh pdf.js render, JPEG
  // encoding) is held back until it settles, so nothing can stall the gesture.
  const scrollingRef = useRef(false);
  /**
   * Render jobs that finished MID-TURN and are waiting for the scroller to rest before they swap
   * their canvas into the container (see the wait in `renderPage`). Each entry resumes one parked
   * job; `done()` flushes them at every rest, and the scroll effect's cleanup flushes them on a
   * layout rebuild so no job can hang its page's queue for ever (the woken job re-checks
   * `abandoned()` and discards against the superseded wrapper).
   */
  const settleWaitersRef = useRef<(() => void)[]>([]);
  /**
   * True for the whole life of a pinch/zoomed-pan gesture — set the instant it begins (two
   * pointers, or one while already zoomed) and cleared when it ends. While it is true, `reconcile`,
   * `renderPage` and the scroll handler's `apply` ALL early-return: a pdf.js rasterisation or a
   * `setPage` mid-pinch is a multi-millisecond main-thread block, and that block is what made the
   * zoom stutter and then STOP mid-gesture (the pinch's pointer stream stalls behind the render).
   * A pinch, unlike a swipe, sets no scroll offset, so `scrollingRef` never covers it — this does.
   * One reconcile runs when the gesture ends, to redraw what should be sharp at the settled zoom.
   */
  const gestureActiveRef = useRef(false);
  const dprRef = useRef(1);
  const slotWRef = useRef(0);
  const [renderError, setRenderError] = useState<string | null>(null);
  /**
   * Re-run the load + build effects from scratch (a re-decode and a fresh set of wrappers).
   * Bumped by the ImageBitmap fallback below and by the Retry in the error line — both mean
   * "everything you know about this document is suspect, start again".
   */
  const [decodeEpoch, setDecodeEpoch] = useState(0);
  /**
   * The same counter, readable from a render job that was queued generations ago.
   *
   * A re-decode does not reach BACK into the jobs already in flight over the old document:
   * they wake up, find a destroyed doc, and throw. Without a generation stamp those late
   * throws land as fresh failures — recorded against pages of the NEW decode (which then never
   * draws them) and reported as its error. So every job carries the epoch it was started
   * under, and a job whose epoch has moved on is simply over: it draws nothing, records
   * nothing, and says nothing.
   */
  const decodeEpochRef = useRef(0);
  /** Start a new decode generation: bump the ref FIRST so in-flight jobs see it immediately. */
  const bumpDecode = (): void => {
    decodeEpochRef.current += 1;
    setDecodeEpoch(decodeEpochRef.current);
  };
  /**
   * Retire every job in flight over the document being taken down, WITHOUT starting a new
   * decode: the ref moves, the state does not, so nothing re-runs — the load effect that
   * calls this is already on its way to the next document (or to unmount).
   *
   * The load cleanup is the one place a document leaves without an epoch bump. A share-in
   * while a scan is open switches `importId` in place (the reader is mounted without a key),
   * and `useReaderSession.openReader` destroys the previous document synchronously; the render
   * jobs still inside `doc.getPage` on it then reject with an ordinary error — "Transport
   * destroyed", a TypeError off a nulled handler, the 20 s render deadline — not the cancel
   * the task cancellation produces. Without this their epoch still matched, so the catch below
   * filed each one as a failure of the NEW scan's page, put "Couldn't draw a page" over it, and
   * `noteRenderFailure` bumped the epoch for real: a second full re-layout of a document that
   * had done nothing wrong. Moving the ref here makes them what the epoch comment promises —
   * simply over.
   */
  const retireRenderJobs = (): void => {
    decodeEpochRef.current += 1;
  };
  /**
   * The import we are decoding WITHOUT pdf.js's ImageBitmap path, or null.
   *
   * Holding the id rather than a boolean is what makes it self-clearing: opening a different
   * scan is automatically back to the fast path, with no reset to forget.
   */
  const safeDecodeForRef = useRef<string | null>(null);
  /**
   * A page threw. Try the whole document ONCE more without ImageBitmaps, then give up.
   *
   * A scan whose pages fail is not a cosmetic problem — it is five blank sheets and a line of
   * error text where the music should be. And there is one failure shape that a re-decode
   * genuinely fixes: pdf.js hands a decoded image over either as raw bytes or as an
   * `ImageBitmap` (with `data: null`), and if the bitmap does not survive the trip from the
   * worker the draw code reads `.length` off that null — the throw the reader was reporting as
   * `null is not an object (evaluating 'a.length')`, out of the 1-bit branch that every scanned
   * score's images go through. `bitmaps: false` removes that shape from the decode entirely
   * (see `loadPdf`), so the retry is not a hope: it is the same document decoded a way that
   * cannot fail like that. Once per document, and only ever downwards — if the fallback fails
   * too, the message stands and the pages stay as they are.
   */
  const noteRenderFailure = (why: string): void => {
    if (safeDecodeForRef.current === importId) return; // already the fallback — this is the end
    console.warn(`[PdfReader] re-decoding "${importId}" without ImageBitmaps after: ${why}`);
    safeDecodeForRef.current = importId;
    // The session store owns the decode; drop it (doc AND page snapshots — pixels drawn by a
    // decode we no longer trust) so the load effect below re-reads the bytes instead of
    // reusing what just failed.
    releaseReaderDoc(importId);
    bumpDecode();
  };
  const [chrome, setChrome] = useState(true);
  /**
   * Are the annotation tools out?
   *
   * The palette used to appear with the chrome, so every tap that summoned the page counter also
   * put a row of drawing tools on the music. Reading is the common case and writing is the
   * deliberate one, so the tools now wait behind their own button. Arming a Pencil opens them
   * automatically — picking up the Pencil IS the request.
   */
  const [toolsOpen, setToolsOpen] = useState(false);
  /** The settings popover in the top bar. A small MENU now, not a single row — see the
   *  menu block near the top bar. `settingsView` is which page of it is showing. */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [settingsView, setSettingsView] = useState<"main" | "display" | "pedal">("main");
  /** Only for the menu row's "on"/"off" hint — the listener reads the store itself. */
  const pedalOn = usePedalPrefs((s) => s.map.on);
  /** The floating tuner / metronome windows — see `reader/sheetTools.tsx`. Unlike the menus
   *  above, they are not a popover off the bar: they move, and they stay put over the page. */
  const sheetTools = useSheetTools();
  /**
   * Performance mode: while it is on, a tap on the sheet no longer toggles the chrome, so the
   * top bar and filmstrip stay OUT of the way for a performance/lesson. A single floating ✕
   * (top-right, always visible) is the only way back — see the exit button. Mirrored into a ref
   * so the synchronous pointer handlers, registered once for the mount, read the live value.
   */
  const [performanceMode, setPerformanceMode] = useState(false);
  const performanceModeRef = useRef(false);
  performanceModeRef.current = performanceMode;
  /**
   * The page organizer — reorder / duplicate / delete / crop, then export or save a copy — or
   * null while closed. It is the ONE surface for a scan's pages: crop lives inside it (on the
   * selection) and so does the flattened export. `export` opens it with its export sheet
   * already raised, which is what the ⚙ menu's "Export PDF…" and the dock's ↗ do — "send my
   * teacher the marked part" stays a couple of taps, with the pages the file will contain
   * visible behind the sheet. Everything it does is non-destructive: the open document is
   * never modified in place; every output is a NEW file.
   */
  const [organize, setOrganize] = useState(false);
  /**
   * "Export PDF…" — a bottom sheet over the reader (`ExportSheet`), not a screen. The file is
   * the sheet as arranged, so there is nothing to pick here; what goes into it is decided in
   * the organizer. Raised by the ⚙ row and by the annotation dock's ↗ alike.
   */
  const [exportSheet, setExportSheet] = useState(false);
  /**
   * The "book" page-turn stage: the layer of cloned pages, on top of the reader, in which a turn
   * actually happens. The turn itself is `reader/pageFlip.ts`'s — this reader only owns the node it
   * is drawn into, because a turn is transient chrome that must never re-render the reader.
   */
  const flipLayerRef = useRef<HTMLDivElement | null>(null);
  /**
   * Inline rename of the open scan, tapped from the top-bar title.
   *
   * `docName` is the title actually shown. It mirrors the `title` prop but is held in state so a
   * rename shows AT ONCE: the prop can't change under us — the reader is opened from a
   * `SavedImport` snapshot in `useReaderSession`, and the rename updates `useImports`, not that
   * snapshot — so the displayed name has to be ours to move. It re-seeds whenever the reader is
   * pointed at a different scan (a new `importId`/`title`), since the same mount is reused across
   * scans. `editingName` swaps the label for a text field; `nameDraft` is the in-progress text.
   */
  const [docName, setDocName] = useState(title);
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState(title);
  useEffect(() => {
    setDocName(title);
    setEditingName(false);
  }, [importId, title]);
  /** Enter rename mode from the current name, ready to type over it. */
  const beginRename = (): void => {
    setNameDraft(docName);
    setEditingName(true);
  };
  /**
   * Commit the typed name: trim, ignore an empty or unchanged value, then persist to
   * `useImports` (which re-titles the library tile too, since the grid reads that store) and
   * reflect it in the bar at once. A blank entry is dropped rather than saved, so a scan can
   * never end up nameless.
   */
  const commitRename = (): void => {
    const next = nameDraft.trim();
    setEditingName(false);
    if (!next || next === docName) return;
    setDocName(next);
    useImports.getState().rename(importId, next);
  };
  /**
   * Thumbnails for the page strip, as object URLs, capped and LRU-evicted (see `thumbs.ts`).
   * A ref, not state: it is written from async render jobs, and a Map in state would re-render
   * the whole reader on every tile that lands.
   */
  const thumbCacheRef = useRef<ThumbCache<string>>(
    new ThumbCache<string>(THUMB_CACHE_CAP, (url) => URL.revokeObjectURL(url)),
  );
  /** Pages whose thumbnail is being generated, so the driver does not ask twice. */
  const thumbPendingRef = useRef<Set<number>>(new Set());
  /** Bumped when a thumbnail lands, purely to re-render the strip. */
  const [thumbTick, setThumbTick] = useState(0);
  /** The strip's scroll container, and its scroll offset (a ref — reading it must not re-render). */
  const stripRef = useRef<HTMLDivElement | null>(null);
  const stripScrollRef = useRef(0);
  /** Bumped (rAF-coalesced) when the strip is scrolled, to re-run the thumbnail driver. */
  const [stripTick, setStripTick] = useState(0);
  const stripFrameRef = useRef(0);
  /**
   * Bumped by the scroll watchdog's `done()` — i.e. each time the READER's own scroller comes to
   * rest. It exists so work that must not run mid-turn (the thumbnail driver below) can decline a
   * pass while `scrollingRef` is up and still be guaranteed a re-run at rest: `page` flips at the
   * MIDDLE of a turn, so an effect keyed on `page` alone fires exactly once, at the worst moment,
   * and a declined pass would otherwise never come back.
   */
  const [settleTick, setSettleTick] = useState(0);

  // --- pinch-zoom state ---------------------------------------------------------
  /**
   * Zoom is a CSS transform over ONE screenful, not a re-raster (see pdfZoom.ts). The live
   * {scale,tx,ty} lives in a ref, not state, because a pinch updates it every pointermove and
   * pushing that through React would re-render the whole reader per frame; instead we write
   * the transform straight onto the screen element and only lift a single boolean into state.
   *
   * WHICH element: each `screen` (one page upright, or a two-page spread sideways) is the
   * transform target — scaling it scales its canvas AND the mark overlays portaled inside it
   * together, so marks stay glued to the page for free (they are normalised to the page box,
   * which the same transform scales; see pointOn). Only the screen on view is ever zoomed,
   * because scrolling is disabled the moment we leave fit, so paging can't move underneath it.
   */
  const zoomRef = useRef<ZoomState>({ ...ZOOM_IDENTITY });
  const screensRef = useRef<HTMLDivElement[]>([]);
  /**
   * The screen currently carrying a transform, or null at fit.
   *
   * The invariant above — "only the screen on view is ever zoomed" — holds for GESTURES, because
   * scrolling is locked off fit. It does not hold for a programmatic jump: the filmstrip, a
   * bookmark and a recording all scroll the host directly, which moves the reader out from under
   * a transformed screen and leaves it stranded at 2.5× where nothing can find it again. So the
   * transform's owner is remembered rather than re-derived from the scroll position, which by
   * then describes somewhere else entirely.
   */
  const zoomedScreenRef = useRef<HTMLDivElement | null>(null);
  /** Live pointers by id — a MAP, not an assumed pair, so a stray third finger can't corrupt
   *  the pinch (two of them drive it; the rest are simply tracked). */
  const pointersRef = useRef<Map<number, ZoomVec>>(new Map());
  /**
   * The element that CAPTURED each live pointer, so the watchdog can ask the DOM whether that
   * pointer is still down (see `deadPointers`). Only successfully captured pointers are recorded
   * — an id missing here is one we cannot judge, and the watchdog leaves it alone.
   */
  const captureElRef = useRef<Map<number, Element>>(new Map());
  /** The screen element a gesture is acting on, pinned at gesture start so a wobble in the
   *  derived page number mid-pinch can't retarget the transform to a neighbour. */
  const gestureScreenRef = useRef<HTMLDivElement | null>(null);
  /**
   * The gesture screen's UNTRANSFORMED layout origin (where its top-left sits, in client
   * coords, with no transform) and its untransformed size, both captured ONCE when the pinch/pan
   * begins. Every frame of the gesture reuses these instead of re-measuring, which is the whole
   * fix: `toFrame` used to call `getBoundingClientRect()` (a LAYOUT READ) four times per
   * pointermove, each landing right after the previous move wrote `style.transform` — a forced
   * synchronous reflow per event, and the jank. The screen neither moves in layout nor resizes
   * during a gesture (scrolling is locked, nothing reflows), so a fixed capture is exact and the
   * focal point still tracks the fingers — see `toGestureFrame`.
   */
  const gestureOriginRef = useRef<ZoomVec>({ x: 0, y: 0 });
  const gestureSizeRef = useRef<ZoomSize>({ w: 0, h: 0 });
  /**
   * Pointer positions as of the last APPLIED frame — the "prev" baseline each rAF measures its
   * delta from. Kept apart from `pointersRef` (the latest raw positions, updated on every move)
   * so that many pointermoves coalesce into a single transform write per animation frame.
   */
  const framePointersRef = useRef<Map<number, ZoomVec>>(new Map());
  /** Pending zoom animation frame, 0 when none: at most one transform write per frame. */
  const zoomFrameRef = useRef(0);
  const gestureMovedRef = useRef(false);
  const gestureMaxPointersRef = useRef(0);
  /**
   * The screen currently promoted to its own compositor layer AT REST (see the promotion effect).
   * Held so the promotion can move with the page — un-hint the one we leave, hint the one we land
   * on — and be cleared on unmount, without toggling it per gesture (which would tear the layer
   * down and rebuild it, the very stutter this fixes).
   */
  const promotedScreenRef = useRef<HTMLDivElement | null>(null);
  /** Last committed single tap, for double-tap detection (time + client point). */
  const lastTapRef = useRef<{ t: number; x: number; y: number } | null>(null);
  /** Pending single-finger-tap chrome toggle, held one double-tap window so a zoom can cancel it. */
  const tapChromeTimerRef = useRef(0);
  /** Set when a pan/pinch/double-tap consumed the gesture, so the trailing synthetic click
   *  doesn't also toggle the chrome. */
  // A pan/pinch/double-tap may be followed by a synthetic click we must swallow — but on iOS a
  // multi-touch gesture often emits NO trailing click, so a sticky boolean would stay armed and
  // eat the NEXT genuine tap (the chrome toggle silently doing nothing). A short expiry window
  // swallows the trailing click if it comes and self-clears if it does not.
  const suppressClickUntilRef = useRef(0);
  const CLICK_SUPPRESS_MS = 350;
  /**
   * True while a zoom gesture owns the surface OR we are parked above fit. It turns the
   * scroll-snap container OFF (a snapping, scrolling container fights a pan) via pagesStyle,
   * and is the only zoom fact React needs to re-render for.
   */
  const [scrollLocked, setScrollLocked] = useState(false);

  // --- annotation state ---------------------------------------------------------
  /**
   * CSS size of each page wrapper, in reading order — the coordinate box the overlay
   * draws in. Held in state (not a ref) because the overlays are React portals and must
   * re-render when a rotation changes the page size. It doubles as the signal that the
   * imperative wrapper build has finished, so an overlay can never mount into a host that
   * does not exist yet.
   */
  const [pageGeom, setPageGeom] = useState<PageBox[]>([]);
  // Always opens in READ mode. A Pencil having been seen before does NOT pre-arm a writer: a reader
  // that lets the pen draw the instant it is opened — with no annotation UI showing — is what the
  // user hit ("it writes even when the annotation tool isn't on"). Writing is gated on the tools
  // being explicitly opened (see `setTools`) — iPadOS's "tool picker not visible ⇒ Pencil only".
  const [tool, setTool] = useState<Tool>("select");
  // A Pencil is a DEVICE-global fact, not a per-document one (see penPresence.ts): opening a new
  // scan must not forget that a Pencil is in use. `penMode` — "is the FINGER demoted to navigation
  // right now (the Pencil writes)" — is what every ROUTING decision keys off; it is the INVERSE of
  // the "Draw with finger" toggle, re-read from the user's REMEMBERED preference when the tools
  // open (`syncPenModeForOpen`) and set by the user, never by a stray sighting, because no web API
  // reports a Pencil connecting or leaving. Synchronous handlers read `penModeNow()`.
  const penMode = usePenPresence((s) => s.penMode);
  const setPenMode = usePenPresence((s) => s.setPenMode);
  const [stampSymbol, setStampSymbol] = useState<StampSymbol>(DEFAULT_STAMP);
  /**
   * Ink settings, owned here because the MARK carries them: `color` and `width` are stored on
   * every `InkMark`, so a stroke keeps the colour it was drawn in even after the palette moves
   * on. The highlighter is exempt — see `StampPalette.INK_COLORS`.
   */
  const [inkColor, setInkColor] = useState<string>(PEN_COLOR);
  const [inkWidthScale, setInkWidthScale] = useState(1);
  /** The pen's nib (ball vs pressure-sensitive fountain), and the tape tool's options. */
  const [penStyle, setPenStyle] = useState<PenStyle>("ball");
  const [tapeColor, setTapeColor] = useState<string>(TAPE_COLOR);
  const [tapeStraight, setTapeStraight] = useState(false);
  /** What the eraser takes — a whole stroke, or only what it is dragged over. */
  const [eraserMode, setEraserMode] = useState<EraserMode>("stroke");
  /** The live erase drag: the previous sample (so the gap to the next is swept rather than
   *  skipped), the ids this drag minted (whose tombstones are worthless — see
   *  `MarkSplice.unshared`), and the token that folds the whole drag into one undo step. */
  const eraseFromRef = useRef<MarkPt | null>(null);
  const eraseBornRef = useRef<Set<string>>(new Set());
  const eraseGestureRef = useRef<string>("");
  /** What this drag has already made of each mark it cut, keyed by the ORIGINAL's id — the
   *  drag's own view of the document, ahead of the render-captured `markDoc`. */
  const eraseCutRef = useRef<Map<string, Mark[]>>(new Map());
  /**
   * What to restore when a double-tap-summoned eraser is lifted.
   *
   * A Pencil double-tap (native, see `pencil.ts`) flips to the eraser for one erase and springs
   * back to exactly the tool and open/closed state that was there before — the standard iPad
   * gesture. `null` when the eraser was chosen deliberately from the bar, so lifting it just stays.
   */
  const eraserReturnToRef = useRef<{ tool: Tool; toolsOpen: boolean } | null>(null);
  /** The Pencil-hover cursor element — a disc in the armed colour (a ring for the eraser) showing
   *  where the tip will land, positioned imperatively so a 120 Hz hover stream costs no
   *  re-renders. */
  const hoverCursorRef = useRef<HTMLDivElement | null>(null);
  /** The Pencil-hover cursor for a STAMP — the armed symbol itself, so hovering with `mp` armed
   *  says `mp`. Its own element because it carries artwork rather than a size and a colour. */
  const hoverGlyphRef = useRef<HTMLDivElement | null>(null);
  /** Where a text mark is being placed, while the user types it. */
  const [pendingText, setPendingText] = useState<{ page: number; x: number; y: number } | null>(null);
  const [textDraft, setTextDraft] = useState("");
  /**
   * How far down the reader the text panel sits, while a text mark is being typed.
   *
   * Its resting value is a CONSTANT (`TEXT_PANEL_TOP_PX`, under the top bar) — the panel is at the
   * far end of the screen from the keyboard, so the usual answer owes nothing to a measurement and
   * is already correct when the field mounts and autofocuses. See `keyboardInset.ts`: that is what
   * stops WebKit scrolling this fixed reader up to reveal the field. The state exists only for the
   * short-landscape case, where a keyboard tall enough to reach the top slot tucks it flush.
   *
   * Drives ONLY the panel's offset — deliberately not the page layout. Feeding it into `layoutTick`
   * would re-run the rebuild effect and re-rasterise every page the moment the keyboard animated
   * in, which is both a visible stall and pointless: the sheet itself does not move. (The host-box
   * watcher cannot fire for the keyboard either — the WebView's layout box is not resized for it.)
   */
  const [textTop, setTextTop] = useState(TEXT_PANEL_TOP_PX);
  /**
   * Deadline (a `performance.now()` stamp) until which the document scroll is pinned. `Infinity`
   * while the text field is up; a short grace period after it closes, to cover the keyboard's
   * dismiss animation. See the scroll-pin effect.
   */
  const pinUntilRef = useRef(0);
  /**
   * The document scroll offset to pin BACK to — captured when the reader opens, not 0.
   *
   * The screen underneath (the Library list) may legitimately be scrolled when the reader is
   * opened over it. Slamming the document to 0 to undo a keyboard shift would silently lose the
   * user's place in that list, which they would only discover on closing the reader.
   */
  const pinToRef = useRef(0);
  /**
   * The stroke under the finger right now, in a REF — never React state.
   *
   * It used to be state, which meant a `setLiveStroke` on every pointermove: 60-120 full re-renders
   * of the whole reader per second while drawing, and the frames dropped from them stalled the
   * Pencil's pointer stream until iOS fired `pointercancel` and the line broke mid-stroke. Now the
   * points accumulate here and the on-screen preview is updated by writing the `d` attribute of one
   * dedicated `<path>` directly (see `livePathsRef` / `paintLive`), with zero React work — so
   * nothing re-renders, the overlay is never remounted, and `setPointerCapture` on the pen is held
   * for the whole line. Still committed to the undo stack exactly once, on pointerup.
   */
  const liveStrokeRef = useRef<{
    pointerId: number;
    /** The page of the FILE the ink belongs to — what its anchor is written against. */
    page: number;
    /** The DISPLAY page it is being drawn on: which overlay owns the live `<path>`, and the
     *  identity a move must match. An arrangement can show one page of the file twice, and a
     *  stroke started on one of those copies must not be extended by a move over the other. */
    display: number;
    points: MarkPt[];
    /** Per-point pressure, aligned with `points` — populated for every stroke, used only when the
     *  captured tool is the fountain pen. */
    pressures: number[];
    /** The tool the stroke STARTED with, captured so a mid-stroke palette change can't reclassify
     *  what is already being drawn (ink vs tape vs fountain). */
    tool: Tool;
  } | null>(null);
  /**
   * The live-stroke `<path>` element for each page, registered by its `MarkOverlay` (every page
   * keeps one mounted — see the portal render). The pointer handlers look up the active page's
   * path and mutate its `d` imperatively.
   */
  const livePathsRef = useRef<Map<number, SVGPathElement>>(new Map());
  /**
   * Is an ink stroke live right now? DERIVED from the stroke itself, never a separate flag.
   *
   * This used to be its own boolean, and the two could desync — `onPageUp` has two legitimate
   * early returns (a nav pointer's up, and a stray second pointer's up while the pen draws), and
   * either could leave the flag latched with no stroke behind it. Latched, the guard in
   * `onPageDown` swallows EVERY subsequent pointerdown: no drawing, no placing, no navigation, for
   * the life of the mount. It was also the only guard in this file with no watchdog, while its two
   * siblings (`scrollingRef`, `gestureActiveRef`) both have one — and a lost pointerup is a known
   * WebKit failure class here (see `gestureWatchdog.ts`).
   *
   * Deriving it removes the failure mode rather than patching it: there is now one fact, so the
   * early returns are automatically correct — they leave `liveStrokeRef` holding the stroke that
   * genuinely is still live, and clear nothing that is not theirs.
   *
   * What it gates is unchanged: a concurrent finger/palm `pointerdown` is ignored while a stroke
   * is live (see `onPageDown`), because a pan/pinch/turn would scroll the page out from under the
   * pen and trip a `pointercancel` that cuts the line.
   */
  const penStrokeActive = (): boolean => liveStrokeRef.current !== null;
  /**
   * The FINGER that is currently writing, and where it last was in client coords.
   *
   * The seed a second finger needs to turn the pair into a pinch (see `secondFingerNavigates`). The
   * synthetic navigator works from client positions, and the first finger's are long gone by then —
   * it went down the drawing path, which stores page-local points, and its landing event is not
   * something a later handler can go back and read. So the one contact that might yet become half
   * of a pinch is remembered here, cheaply, and handed to `overlayNavDown` when its partner lands.
   *
   * Only ever a FINGER: a pen contact leaves it null, which is what keeps a resting palm beside a
   * Pencil swallowed as a palm (`secondFingerNavigates` says the same thing from the other side).
   * Set for every writer action, not just ink, so the zoom is reachable whatever tool is armed.
   */
  const drawFingerRef = useRef<{ id: number; x: number; y: number } | null>(null);
  /**
   * Is the writing finger STILL on the glass? Asked of the DOM, not of a flag we keep.
   *
   * WebKit drops a `pointerup` here often enough that this file carries three separate recoveries
   * for it, and a dropped one would leave `drawFingerRef` naming a finger that has already lifted.
   * Pinching against that phantom starts a two-pointer gesture only one of whose pointers ever
   * moves — and, worse, one whose `pointerup` will never arrive to end it, leaving the render
   * freeze latched on. `deadPointers`' convention exactly: a pointer we never recorded a capture
   * for is UNKNOWABLE, so it is trusted rather than judged.
   */
  const fingerStillDown = (id: number): boolean => {
    const el = captureElRef.current.get(id);
    if (!el) return true;
    return el.isConnected && el.hasPointerCapture(id);
  };
  /** Update the active page's live `<path>` straight in the DOM — no setState, no re-render. */
  const paintLive = (pageIndex: number, box: PageBox): void => {
    const path = livePathsRef.current.get(pageIndex);
    const s = liveStrokeRef.current;
    if (!path || !s) return;
    if (s.tool === "fountain") {
      // Variable-width filled outline, in the page's pixels (the live `<path>` is `fill`ed, not
      // stroked, for this tool — see MarkOverlay).
      const pts = s.points.map((p) => ({ x: p.x * box.width, y: p.y * box.height }));
      const base = FOUNTAIN_WIDTH_FRACTION * inkWidthScale * box.height;
      path.setAttribute("d", fountainOutline(pts, s.pressures, base));
    } else {
      path.setAttribute("d", livePathD(s.points, box.width, box.height));
    }
  };
  const [exporting, setExporting] = useState<{ done: number; total: number } | null>(null);
  const [exportNote, setExportNote] = useState<string | null>(null);

  const history = useAnnot((s) => s.history);
  const annotScoreId = useAnnot((s) => s.scoreId);
  // Not "loading" alone: the store may still hold the PREVIOUS import's document for the
  // render before the open effect below runs (and for as long as that open's flush of the
  // previous upload takes, the store reports it as loading). A stroke committed then is
  // filed under the other piece, on every device. FullscreenScore gates the same way.
  const annotLoading = useAnnot((s) => s.loading) || annotScoreId !== importId;
  const saveFailed = useAnnot((s) => s.saveFailed);
  const markDoc = history.present;
  /** The last grouping handed out, so `marksByPage` can return untouched pages' arrays by
   *  the SAME identity — the memoised overlays' bail-out test. */
  const prevMarksByPageRef = useRef(new Map<number, Mark[]>());
  /**
   * Every mark grouped by page, computed once per document change.
   *
   * `marksOnPage` filters the WHOLE document, and it was called once per near page inside the
   * render — so a commit re-scanned every mark five times over, on the pointerup path (see
   * `MarkShape` for why anything on that path matters). Grouping in one pass also hands each
   * overlay a STABLE array, which is what lets the memoised shapes below actually bail out.
   */
  const marksByPage = useMemo(() => {
    const byPage = new Map<number, Mark[]>();
    for (const m of markDoc.marks) {
      if (m.anchor.kind !== "pixel") continue;
      const list = byPage.get(m.anchor.page);
      if (list) list.push(m);
      else byPage.set(m.anchor.page, [m]);
    }
    // CHRONOLOGICAL order (the array order), so a later mark paints over an earlier one. That is
    // exactly the tape rule: laying tape covers whatever was already there (pen, highlighter),
    // while a pen stroke drawn AFTER the tape lands on top of it. No per-kind sorting.
    //
    // Keep the previous ARRAY for any page whose marks did not change. An edit lands on one
    // page, but this memo rebuilds every page's array from scratch — and every page's overlay is
    // permanently mounted (see the portal render), so a fresh identity per page would re-render
    // the whole document's overlays on each pointerup commit. Mark objects are preserved by
    // `markDoc`'s operations (new arrays, the same members), so member-wise identity is an
    // honest "unchanged" test, and with it a commit re-renders exactly the page it touched.
    const prev = prevMarksByPageRef.current;
    for (const [pg, list] of byPage) {
      const old = prev.get(pg);
      if (old && old.length === list.length && old.every((m, k) => m === list[k])) {
        byPage.set(pg, old);
      }
    }
    prevMarksByPageRef.current = byPage;
    return byPage;
  }, [markDoc]);
  /** Stable empty array, so a page with no marks does not get a fresh `[]` on every render. */
  const noMarks = useRef<Mark[]>([]).current;
  /**
   * The 1-BASED pages carrying at least one mark, for the export picker's ✎ badge and its
   * "Marked" shortcut. Derived from `marksByPage` (0-based, as anchors are) rather than
   * re-scanning the document, so it costs a walk of the key list and nothing more.
   */
  const markedPages = useMemo(
    () => new Set(Array.from(marksByPage.keys(), (p) => p + 1)),
    [marksByPage],
  );
  /**
   * The same set in DISPLAY pages — what the organizer's gallery is numbered in.
   *
   * `markedPages` counts pages of the FILE, and on an arranged sheet those are two different
   * numberings: the organizer would badge the wrong tiles and, worse, decide whether to ask
   * "duplicate with or without annotations?" about the wrong page. A page the arrangement
   * already shows clean has no marks to speak of, whatever the file holds.
   */
  const markedDisplayPages = useMemo(() => {
    const out = new Set<number>();
    const shown = plan?.length ?? numPages;
    for (let i = 1; i <= shown; i++) {
      const view = plan?.[i - 1] ?? { src: i };
      if (view.marks !== false && markedPages.has(view.src)) out.add(i);
    }
    return out;
  }, [plan, numPages, markedPages]);
  /**
   * One frame per DISPLAY page: which page of the file its marks come from, the box those
   * marks are measured in, and — for a trimmed page — the window of that box on screen.
   *
   * MARKS ARE NEVER TRANSFORMED. Ink is stored as fractions of the page of the FILE it was
   * drawn on, and it stays that way through any arrangement: a trimmed page is drawn by
   * handing the overlay the WHOLE page's box and an SVG `viewBox` over the kept rectangle, so
   * the browser does the cut. That is not a shortcut, it is what keeps the memo contract these
   * overlays depend on (see the portal below): re-framing every mark per render would hand
   * each page a fresh array on every edit and re-render the whole document's overlays inside
   * the pointerup flush. Memoised on the plan and the geometry, both of which change rarely.
   */
  const overlayFrames = useMemo(
    () =>
      pageGeom.map((box, i) => {
        const view = plan?.[i] ?? { src: i + 1 };
        const crop = view.crop;
        // The box the marks live in: the whole page, of which the wrapper shows `crop`.
        const full = crop ? { width: box.width / crop.w, height: box.height / crop.h } : box;
        return {
          srcIndex: view.src - 1,
          box: full,
          viewBox: crop
            ? `${crop.x * full.width} ${crop.y * full.height} ${box.width} ${box.height}`
            : undefined,
          // A page duplicated "without annotations" shows none, exactly as it exports.
          marks: view.marks !== false,
        };
      }),
    [pageGeom, plan],
  );
  const openScore = useAnnot((s) => s.open);
  const applyMarks = useAnnot((s) => s.apply);
  const undoMarks = useAnnot((s) => s.undo);
  const redoMarks = useAnnot((s) => s.redo);
  const flushMarks = useAnnot((s) => s.flush);
  const bookmarks = useBookmarks((s) => s.pages);
  const openBookmarks = useBookmarks((s) => s.open);
  const toggleBookmark = useBookmarks((s) => s.toggle);
  /** Only re-arranging the pages replaces the whole set — see `applyArrangement`. */
  const replaceBookmarks = useBookmarks((s) => s.replace);

  // Performance recordings hang off the same content hash (see recordings.ts); opening the
  // store here (idempotent) lets the top-bar 🎙 show a take count without mounting the panel.
  const openRecordings = useRecordings((s) => s.open);
  const recordingCount = useRecordings((s) => (s.scoreId === importId ? s.list.length : 0));
  const setDirection = useSheetPrefs((s) => s.setDirection);
  const drawing = tool !== "select";

  /**
   * "Send to your account" — the ⚙ menu row for a scan the sweep will never send by itself.
   *
   * Anything over `AUTO_UPLOAD_MAX` waits to be asked (library/shelf/scanSync): a sixty-page
   * scan is a long upload and a school's wifi is not the place to start one unbidden. But
   * "waits to be asked" used to mean nothing ever asked — the sweep noted the oversize ids
   * and the shelf sync dropped them — so the scan simply never reached the account, and the
   * other device's alert about it pointed at an action that did not exist. This row is that
   * action. Shown only while it is true (over the threshold, signed in, not on the account),
   * disabled offline, while it is on its way, and while the server refuses this account's
   * library until consent lands (`libraryHold` — a tap would be a long upload ending in the
   * same 403 the sweep already got, so the row says what is being waited on instead); the
   * progress and the outcome both land as notices, since the menu is closed by the time
   * either matters (sendScanFromReader). `sent` is this mount's memory of a landed send:
   * `accountHasScan` is read at render, and the row must vanish on the very next open of
   * the menu rather than offer to send the same file again.
   */
  const openScan = useImports((s) => s.list.find((d) => d.id === importId) ?? null);
  const signedIn = useCommunityAuth((s) => s.token !== null);
  const online = useConnectivity((s) => s.online);
  const libraryHold = useLibraryHold();
  const [sendPhase, setSendPhase] = useState<"idle" | "sending" | "sent">("idle");
  const sendRow = sendRowState(
    openScan,
    signedIn,
    accountHasScan(importId) || sendPhase === "sent",
    online,
    sendPhase === "sending",
    libraryHold !== null,
  );
  const sendToAccount = () => {
    if (!openScan || !sendRow.enabled) return;
    setSendPhase("sending");
    void sendScanFromReader(openScan).then((result) => {
      setSendPhase(result === "ok" ? "sent" : "idle");
    });
  };
  // The reader is re-pointed at another scan in place (see `importId` below), and one scan's
  // landed send says nothing about the next.
  useEffect(() => setSendPhase("idle"), [importId]);
  /** Latest tool + open state, for the double-tap handler (subscribed once) to read without going
   *  stale. Assigned in render — a plain "current value" mirror, like `pageRef`. */
  const latestToolRef = useRef<{ tool: Tool; toolsOpen: boolean }>({ tool, toolsOpen });
  latestToolRef.current = { tool, toolsOpen };
  /**
   * Show or hide the annotation tools — the SINGLE switch that decides whether a pointer writes.
   *
   * A Pencil contact goes through `notePenContact` (see `penPresence.ts`): it latches the sighting
   * and hands the writing to the pen, demoting a finger that was armed as the writer. It still
   * deliberately does NOT arm a writer or open the tools — auto-arming on first contact is what let
   * the pen draw on a freshly opened sheet with no annotation UI showing. Writing is the user's
   * explicit choice, made right here.
   *
   * Opening arms the pen (so pressing ✎ is immediately ready to draw, with the finger or the
   * Pencil per `penMode`); closing parks the tool back in read mode. That parking is not optional:
   * a writer left armed behind a hidden palette freezes the scroll container (`pagesStyle`) and
   * eats the tap-to-toggle gesture with nothing on screen to explain why. Tool and tools-open thus
   * move together, which is what keeps "is the pen allowed to write" answerable by one visible fact.
   */
  const setTools = (open: boolean): void => {
    // Opening restores the user's remembered "Draw with finger" preference — iPadOS's "if the tool
    // picker is visible, respect the pencil interaction setting"; from then until the tools close
    // it is the user's toggle alone (see `syncPenModeForOpen`).
    if (open) syncPenModeForOpen();
    setToolsOpen(open);
    setTool(open ? WRITER_DEFAULT_TOOL : "select");
  };
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // Re-laid out whenever the window changes: rotating the iPad switches between a single
  // page and a two-page spread, so the page geometry is derived from the viewport rather
  // than from a stored zoom level.
  // The page-turn axis the player chose (onboarding / settings). The store has held
  // this since onboarding but no reader honoured it; ←→ turns pages sideways, ↕ turns
  // them up-down. It drives the scroll axis AND the snap axis so a swipe turns exactly
  // one screenful either way.
  const direction = useSheetPrefs((s) => s.direction);
  const horizontal = direction === "horizontal";
  // Reader display prefs (device-local; see useReaderPrefs). These change how the sheet is
  // DRAWN and PAGED, not what the document is.
  const warmColors = useReaderPrefs((s) => s.warmColors);
  const miniPreview = useReaderPrefs((s) => s.miniPreview);
  const hideStatusBar = useReaderPrefs((s) => s.hideStatusBar);
  const spreadMode = useReaderPrefs((s) => s.spreadMode);
  const coverAlone = useReaderPrefs((s) => s.coverAlone);
  const pageAnim = useReaderPrefs((s) => s.pageAnim);
  const setWarmColors = useReaderPrefs((s) => s.setWarmColors);
  const setMiniPreview = useReaderPrefs((s) => s.setMiniPreview);
  const setHideStatusBar = useReaderPrefs((s) => s.setHideStatusBar);
  const setSpreadMode = useReaderPrefs((s) => s.setSpreadMode);
  const setCoverAlone = useReaderPrefs((s) => s.setCoverAlone);
  const setPageAnim = useReaderPrefs((s) => s.setPageAnim);
  /** The bottom filmstrip is shown only when there is more than one page AND the player
   *  hasn't turned the mini preview off. One derived fact so every strip-presence check agrees. */
  const showStrip = numPages > 1 && miniPreview;
  /**
   * What the top bar prints as "where I am": the whole SCREEN, not just the leaf it is filed under.
   * `page` is the screen's first page, so an open book reads "2–3 / 40" and a single page keeps the
   * plain "2 / 40" — asking `screenPairing` for both ends rather than assuming `page + 1` is what
   * keeps the lone cover and the odd last leaf from claiming a partner they do not have.
   */
  const curScreen = screenOfPage(page, pairing.perScreen, pairing.coverAlone);
  const screenLabel = pageRangeLabel(
    firstPageOfScreen(curScreen, pairing.perScreen, pairing.coverAlone),
    lastPageOfScreen(curScreen, pairing.perScreen, pairing.coverAlone, numPages),
  );
  /** Scroll behaviour for a page turn the READER performs (arrows, bookmarks, filmstrip, the
   *  settle at the end of a swipe). `instant` jumps; everything else animates. `book` only reaches
   *  this as a fallback — its turns move the scroll in one step under a leaf (see `endFlip`). */
  const turnBehavior: ScrollBehavior = pageAnim === "instant" ? "auto" : "smooth";
  /**
   * Does the reader have to drive the finger's page turn BY HAND for this animation setting?
   *
   * `slide` is what the native scroll-snap container already does — the finger drags the pages,
   * WebKit's momentum carries them, and the snap glides onto the next page. That native turn is
   * entirely the browser's: it emits `pointercancel` the moment it takes the gesture, so there is
   * no release for us to intercept and nothing to animate differently. Which is why `book` and
   * `instant` did nothing on a swipe (the only turn a reader actually makes in read mode) while
   * `slide` looked right — they only ever reached `goToPage`'s filmstrip/bookmark jumps.
   *
   * So for those two the reader takes the turn over, using the SAME synthetic navigator an
   * annotation session already runs on (`overlayNav*`, `fingerTurn.ts`): the drag still tracks the
   * finger 1:1, and the release settles the way the setting asks — a jump for `instant`, a jump
   * under the flip leaf for `book`. Left off for `slide`, so the default reading experience is the
   * untouched native one.
   */
  const handTurn = pageAnim !== "slide";
  /**
   * Does the DRAG itself leave the pages alone?
   *
   * `slide` is direct manipulation: the sheet tracks the finger and the next one peeks in at the
   * edge, because that IS the animation — the release just finishes the glide. The other two are
   * not, and the peek actively contradicts them:
   *
   *  - `instant` means the page is either here or gone. A sheet that slides an inch and springs
   *    back is exactly the animation this setting exists to switch off, so it must not move a pixel
   *    — the swipe is measured, and the reader teleports on release or does nothing at all.
   *  - `book` moves the LEAF, not the pages beneath it. The sheet lifts off the spine and follows
   *    the thumb through its arc; the scroll container underneath stays parked until the turn is
   *    committed (see `buildFlip`), which is what lets a cancelled turn cost nothing.
   */
  const noPeekTurn = handTurn;
  /**
   * Forces the layout rebuild whenever the host's LIVE box no longer matches the box the current
   * layout was BUILT for (`builtForRef`, recorded at the moment the rebuild effect measures).
   *
   * Why an invariant and not window-resize events: the layout is fixed pixels — every screen is
   * `width: hostWpx; height: hostHpx` — sized from `host.clientWidth/Height` read once, whenever
   * the rebuild effect happens to run. A rapid rotation animates the WKWebView's box over several
   * frames, and the resize event, React's render and the effect run are all asynchronous with
   * respect to that box. So the effect could run and measure the PREVIOUS orientation's box after
   * the final orientation's resize event had already been consumed into state — final state, stale
   * layout, and no dep left to ever fire again. That was the rapid-rotate bug: portrait showing a
   * shrunken two-page spread (a landscape-built layout), landscape showing a page shifted down
   * with its bottom half off-glass (a portrait-built layout), both permanent until reopen.
   *
   * The ResizeObserver closes it structurally: it is guaranteed to deliver whenever the observed
   * box actually changes, and `checkHostBox` compares that live box against what the layout was
   * built from — not against React state, which is exactly the thing that goes stale. Any
   * divergence bumps `layoutTick`; the rebuild re-measures and re-records, so the check converges
   * no matter how the rotation events raced. The window listeners stay on as a redundant signal
   * (the check is idempotent and costs two layout reads).
   *
   * The software keyboard never fires this: the WebView is not resized for it (no keyboard resize
   * mode is configured — `keyboardInset.ts` works off the visual viewport for the same reason), so
   * the host's layout box holds still and the guarantee at `textTop` — typing a text mark must not
   * re-rasterise the document — is preserved.
   */
  const [layoutTick, setLayoutTick] = useState(0);
  /** The host box the CURRENT layout was built from — 0×0 until the first build measures. */
  const builtForRef = useRef({ w: 0, h: 0 });

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const checkHostBox = () => {
      const { w, h } = builtForRef.current;
      if (host.clientWidth === w && host.clientHeight === h) return;
      setLayoutTick((t) => t + 1);
    };
    // Observe the HOST, not the window: the box the layout is actually built from includes the
    // overlay's safe-area padding, which can settle a frame after the window's own resize.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(checkHostBox);
    ro?.observe(host);
    window.addEventListener("resize", checkHostBox);
    window.addEventListener("orientationchange", checkHostBox);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", checkHostBox);
      window.removeEventListener("orientationchange", checkHostBox);
    };
  }, []);

  // Hide the native iOS status bar while reading, if the player asked for it. The cleanup
  // shows it again — whether the toggle went off or the reader unmounted — so a full-bleed
  // page never leaks out of the reader. `import()` matches how the rest of the app reaches the
  // plugin (main.tsx / useTheme.ts); on web the import rejects and we no-op.
  useEffect(() => {
    if (!hideStatusBar) return;
    let alive = true;
    void (async () => {
      try {
        const { StatusBar } = await import("@capacitor/status-bar");
        if (alive) await StatusBar.hide();
      } catch {
        /* not on a native shell — nothing to hide */
      }
    })();
    return () => {
      alive = false;
      void (async () => {
        try {
          const { StatusBar } = await import("@capacitor/status-bar");
          await StatusBar.show();
        } catch {
          /* not on a native shell */
        }
      })();
    };
  }, [hideStatusBar]);

  // --- load the document from the session cache or the local pin ----------------
  useEffect(() => {
    let cancelled = false;
    setRenderError(null);
    // A fresh decode is a fresh chance for every page (see `renderFailedRef`).
    renderFailedRef.current.clear();
    /**
     * AND A FRESH SET OF WORK QUEUES. `chainRef` serialises the jobs for one page so two pdf.js
     * renders of it can never overlap, and every chain in it belongs to the document being
     * replaced right here. Keeping them is what stopped a re-decode healing anything: a chain
     * whose head is a job awaiting the DEAD document never advances, so every job the new decode
     * queues for that page waits behind a corpse — and a page is marked in flight at request
     * time, so `renderPlan` answers "skip" for it from then on.
     *
     * Dropping the map cannot let two live renders collide: every job still holding the old
     * document bails at its next `abandoned()` check (the epoch has moved), and pages are
     * per-document objects, so an old job's `cleanup()` cannot reach the new document's pages.
     */
    chainRef.current.clear();
    // Retire the previous scan's disk bookkeeping HERE, in the one effect keyed on `importId`.
    // The build effect that refills it re-runs on page COUNT, so two scans of equal length
    // would otherwise share a page list — see `diskRef`.
    diskRef.current = null;
    diskPagesRef.current = new Set();
    diskPendingRef.current.clear();
    stopPrerender();
    // A DIFFERENT scan is being opened, so nothing this component still holds about the last one
    // is true of it. Dropped here, before the read, rather than in the failure branches alone:
    // the window is the whole load, and a slow decode is far commoner than a missing file. A
    // re-decode of the SAME scan (the ImageBitmap fallback, the error line's Retry) is not a
    // switch and must keep its geometry — the fallback is documented to leave the pages it has
    // already drawn alone if it fails too. The fast path below re-adopts in this same effect
    // body, so a cached scan is not blanked for a frame on the way past.
    if (adoptedForRef.current !== importId) forgetDocument();
    // FAST PATH: this scan was decoded earlier this session and the store kept the doc alive
    // across the tab-bounce remount. Reuse it — no re-fetch, no JPEG2000 re-decode — and adopt
    // its surviving raster cache so every page already rendered comes back from a blob, not blank.
    const cached = getReaderEntry(importId);
    // Only reuse the decode if it is still ALIVE. `closeReader` hands the doc back but keeps the
    // page snapshots, so a reopened scan lands here with `docReleased` set: re-decode below (the
    // bytes are local and the per-page work is what actually costs), and the kept snapshots make
    // every page it had already drawn paint instantly instead of starting blank.
    if (cached && !cached.docReleased) {
      docRef.current = cached.doc;
      entryRef.current = cached;
      rasterRef.current = cached.rasters;
      setError(null);
      adoptPlan(cached.numPages);
      setLoading(false);
      return () => {
        cancelled = true;
        // Cancel in-flight renders, but DO NOT destroy the doc or clear the rasters: the store
        // owns them so they outlive this unmount. Only closeReader()/switching scans destroys.
        // The display URLs are OURS though (see rasterUrlRef): the imgs go down with this
        // mount's DOM, so revoke now — a remount recreates them from the surviving blobs.
        tasksRef.current.forEach((t) => t.cancel());
        tasksRef.current.clear();
        retireRenderJobs(); // …and the jobs not yet in `tasksRef` (still awaiting a page)
        // The background walk holds `docRef` through its awaits — stop it before the doc goes.
        stopPrerender();
        docRef.current = null;
        entryRef.current = null;
        renderedRef.current.clear();
        dropAllRasterUrls();
      };
    }
    setLoading(true);
    setError(null);
    void (async () => {
      // Raw bytes, not base64: a big scan reaching pdf.js through `atob` and a per-byte loop
      // costs three extra copies of the whole file and freezes the reader before it can draw
      // anything. This is the same read the import path does — see state/fileBytes.ts.
      const bytes = await useImports.getState().readBytes(importId);
      if (cancelled) return;
      if (!bytes) {
        setError("This score isn't saved on this device.");
        setLoading(false);
        return;
      }
      try {
        const doc = await loadPdf(bytes, { bitmaps: safeDecodeForRef.current !== importId });
        if (cancelled) {
          void doc.loadingTask.destroy();
          return;
        }
        docRef.current = doc;
        // Hand the fresh decode to the session store so a later remount reuses it, and adopt its
        // (empty) raster map + LRU order as the pages fill in.
        const entry = putReaderDoc(importId, doc, doc.numPages);
        entryRef.current = entry;
        rasterRef.current = entry.rasters;
        adoptPlan(doc.numPages);
        // A fresh decode is a fresh layout, whatever the page count. The rebuild effect runs
        // the moment the epoch bumps — BEFORE this decode lands — finds no document and bails
        // with the previous wrappers still up; if the decode then reports the same page count
        // the reader would never rebuild over it. Ticking the layout here makes the rebuild
        // follow the decode, not the count (same batch as `adoptPlan`, so one rebuild).
        setLayoutTick((t) => t + 1);
        setLoading(false);
      } catch (e) {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : "Couldn't open this PDF.");
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
      // Stop every in-flight render, but leave the DECODE ALONE: the session store owns the doc
      // + rasters now (destroyed only on a real close or a scan switch — see useReaderSession), so
      // a tab-bounce remount finds them intact instead of re-fetching and re-decoding from blank.
      // The display URLs are this mount's own and are revoked with it (see rasterUrlRef).
      tasksRef.current.forEach((t) => t.cancel());
      tasksRef.current.clear();
      retireRenderJobs(); // …and the jobs not yet in `tasksRef` (still awaiting a page)
      // As on the fast path: the background walk holds `docRef` across its awaits, so stop it
      // before the doc is taken away rather than letting it discover the loss a poll later.
      stopPrerender();
      docRef.current = null;
      entryRef.current = null;
      renderedRef.current.clear();
      dropAllRasterUrls();
    };
  }, [importId, decodeEpoch]);

  // --- build page wrappers + wire lazy rendering (re-runs on size change) --------
  useEffect(() => {
    const host = hostRef.current;
    const doc = docRef.current;
    if (!host || !doc || numPages === 0) return;
    let cancelled = false;
    // The scroller is about to be emptied and re-filled; until it holds the reader's page again,
    // nothing may read a page number off it (see `rebuildingRef`).
    rebuildingRef.current = true;
    // A size change rebuilds every wrapper, so anything still drawing is rendering into
    // a canvas that is about to be thrown away — and would collide with the re-render.
    tasksRef.current.forEach((t) => t.cancel());
    tasksRef.current.clear();
    renderedRef.current.clear();
    // NB: the raster cache is NOT cleared here unconditionally — that would throw away every
    // finished page on a mere tab-bounce remount (same layout), which is the blank we are fixing.
    // It is retired further down only when the layout SIGNATURE actually changes (see layoutKey).
    // Zero every canvas in the OLD layout before detaching it. `replaceChildren()` orphans the
    // whole document's worth in one statement — up to the full live budget plus every
    // placeholder — and on iOS an orphaned canvas keeps its backing store until a GC that may
    // never come in time. This runs on every rotate and resize, so it is the difference between
    // rotating the iPad being free and it costing ~100MB a turn (see `discardCanvas`).
    discardCanvasesIn(host);
    host.replaceChildren();
    inFlightRef.current.clear();
    // Every canvas that existed is gone with the old layout, so nothing is resident any more.
    paintedRef.current.clear();
    wrappersRef.current = [];
    canvasHostsRef.current = [];
    overlayHostsRef.current = [];
    // A re-layout throws away the transformed screens, so the zoom view state is meaningless
    // now — reset to fit. This is also what satisfies "reset to fit on open/close/new doc":
    // opening a document mounts a fresh reader, and a size/rotation change rebuilds here.
    screensRef.current = [];
    pointersRef.current.clear();
    captureElRef.current.clear();
    framePointersRef.current.clear();
    if (zoomFrameRef.current) {
      cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    zoomRef.current = { ...ZOOM_IDENTITY };
    gestureScreenRef.current = null;
    // The screens themselves are about to be replaced, so the one that held the transform is gone
    // with them — forget it rather than leave a detached element to be reset later.
    zoomedScreenRef.current = null;
    // A relayout throws away every wrapper, so any in-flight gesture/stroke is over — clear the
    // guards so the fresh reconcile below is not blocked and a half-drawn stroke can't commit
    // against a page that no longer exists.
    gestureActiveRef.current = false;
    liveStrokeRef.current = null;
    // The old screens are about to be thrown away; the promotion effect re-runs on the fresh
    // pageGeom and hints the new on-view screen, so just forget the detached one here.
    promotedScreenRef.current = null;
    // Any turn in the air is of pages that no longer exist, at a size that no longer applies.
    flipRef.clear();
    setScrollLocked(false);
    // Unmount every overlay portal before its host node is thrown away: React must not be
    // left holding a container that is no longer in the document.
    setPageGeom([]);

    // Record what this layout is being built from BEFORE deriving anything: `checkHostBox`
    // compares the live box against exactly these numbers, so a box that moves after this line —
    // a rotation still animating, a safe-area inset settling — is guaranteed to re-trigger the
    // rebuild rather than leave a layout sized for a box that no longer exists.
    builtForRef.current = { w: host.clientWidth, h: host.clientHeight };
    const hostW = host.clientWidth || window.innerWidth;
    const hostH = host.clientHeight || window.innerHeight;
    // `single` forces one page even in landscape; otherwise a sideways screen is a spread.
    const perScreen = spreadMode === "single" ? 1 : pagesPerScreen(hostW > hostH);
    // Only a real spread can hold a lone cover: one page per screen already stands alone.
    const cover = coverAlone && perScreen > 1;
    // Space one page may occupy once the margins are removed. A spread's leaves ABUT, so only
    // the outer margins come off — see `pageFrame`.
    const slotW = pageSlotWidth(hostW, perScreen);
    const slotH = pageSlotHeight(hostH);
    const dpr = Math.min(window.devicePixelRatio || 1, DPR_CAP);
    perScreenRef.current = perScreen;
    coverAloneRef.current = cover;
    setPairing((prev) =>
      prev.perScreen === perScreen && prev.coverAlone === cover
        ? prev
        : { perScreen, coverAlone: cover },
    );
    screenSizeRef.current = horizontal ? hostW : hostH;
    axisHorizontalRef.current = horizontal;
    dprRef.current = dpr;
    slotWRef.current = slotW;

    // Retire the surviving raster cache ONLY when the layout it was drawn at has changed
    // (rotation, resize, dpr) — its pixels are resolution-specific and would blit at the wrong
    // size. A same-signature remount (leaving Library and coming back) keeps every blob, so those
    // pages restore instantly instead of re-decoding. First decode has layoutKey "" so this clears
    // an already-empty map and records the signature.
    // The ARRANGEMENT is part of the layout: display page 3 is different pixels once the pages
    // have been reordered, so an arrangement change must retire the cached rasters exactly the
    // way a rotation does. Unarranged scans keep their existing key, and their cache with it.
    const layoutKey =
      layoutSignature(hostW, hostH, horizontal, dpr) +
      (planRef.current ? `:a${planSignature(planRef.current)}` : "");
    const entry = entryRef.current;
    if (entry) {
      if (entry.layoutKey !== layoutKey) {
        entry.rasters.clear();
        entry.rasterOrder.length = 0;
        entry.layoutKey = layoutKey;
        // The display URLs point at those stale-resolution pixels, and every img that showed
        // them went down with the old wrappers above — revoke the lot. A same-signature
        // rebuild keeps them: the attach pass re-uses them for the same blobs.
        dropAllRasterUrls();
      }
    }

    /**
     * Point the DISK store at this layout, and ask it what it already holds.
     *
     * Keyed one notch finer than the memory cache: `spreadMode` decides whether a landscape
     * screen shows one page or two, which halves the slot width — and therefore the resolution
     * a page is rendered at — without changing the host box the signature is made from. The
     * in-memory rasters tolerate that (an `<img>` scales), but these pixels are kept for
     * months, so they are keyed by what they actually are rather than by what happened to
     * share a signature.
     *
     * Issued HERE, before the wrapper loop, so the listing overlaps the per-page size reads
     * below and has almost always resolved by the time the first reconcile wants it.
     */
    const diskKey = `${layoutKey}:p${perScreen}`;
    const diskAt = { docId: importId, key: diskKey };
    diskRef.current = diskAt;
    diskPagesRef.current = new Set();
    diskPendingRef.current.clear();
    prerenderFailedRef.current.clear();
    // A rebuild is a fresh chance for a page that failed: the slot is a different size, so the
    // canvas it needs is a different size too. Cheap now that a failed attempt frees itself.
    renderFailedRef.current.clear();
    retryRef.current.clear();
    blankRendersRef.current.clear();
    noRasterRef.current.clear(); // …and a different size is a different JPEG (see `noRasterRef`)
    // Every page number below counts what the reader SHOWS — the arrangement's length when this
    // scan has one, the file's page count when it does not.
    const shown = planRef.current?.length ?? doc.numPages;
    const storedPages = openLayout(importId, diskKey)
      .then((stored) => {
        // Adopt the listing the MOMENT it lands rather than waiting for the loop below to
        // finish measuring the document, and start pulling the pages around the reader back
        // into memory straight away. On a remount over a big scan the aspect probe below is N
        // awaits long, and every one of them used to be a blank screen; now the pixels are
        // decoded and waiting by the time there is a wrapper to put them in.
        if (cancelled || diskRef.current !== diskAt) return stored;
        diskPagesRef.current = stored;
        for (const n of diskRestoreTargets(
          pageRef.current,
          shown,
          KEEP_WINDOW,
          (p) => stored.has(p),
          (p) => rasterRef.current.has(p),
          () => false,
        ).slice(0, MAX_DISK_READS_IN_FLIGHT)) {
          // Nearest-first, so this takes the page the reader is on and its immediate
          // neighbours; every completion pumps the next (see `pumpDiskRestores`).
          restoreFromDisk(n);
        }
        return stored;
      })
      .catch(() => new Set<number>());

    void (async () => {
      let screen: HTMLDivElement | null = null;
      const geom: PageBox[] = [];
      // Wrappers are built for the pages the reader SHOWS, which is the arrangement's length.
      for (let n = 1; n <= shown; n++) {
        if (cancelled) return;
        let aspect = Math.SQRT2; // A4 fallback if a page's size can't be read
        const view = viewOf(n);
        try {
          // Deadlined: this loop runs once per page before ANY of them exist on screen, so a
          // single await that never settles is a score that never appears at all.
          const measured = await withDeadline(doc.getPage(view.src), RENDER_DEADLINE_MS, `measure(${n})`);
          const base = measured.getViewport({ scale: 1 });
          // A cropped page is a page of a different shape: the wrapper has to be the KEPT
          // rectangle, or the trimmed margins would still take up their space on screen.
          const c = view.crop;
          aspect = c ? (base.height * c.h) / (base.width * c.w) : base.height / base.width;
        } catch {
          /* keep the fallback */
        }
        if (cancelled) return;

        // Start a new screenful every `perScreen` pages — or, with a lone cover, after page 1 and
        // then every `perScreen` (see `screenPairing`). The SCREEN is the snap target, not the
        // page, so sideways a swipe turns the whole spread at once.
        if (startsScreen(n, perScreen, cover)) {
          screen = document.createElement("div");
          Object.assign(screen.style, {
            // One full screenful, sized on the scroll axis so exactly one lands per
            // swipe; `flex: 0 0 auto` stops the flex row from squeezing them together.
            width: `${hostW}px`,
            height: `${hostH}px`,
            flex: "0 0 auto",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            // NO gap: the two leaves of a spread meet at the gutter the way an open book's do.
            // A strip of reader grey between them read as two pages parked side by side rather
            // than as one bound sheet, which is the whole illusion the spread is for.
            gap: "0px",
            scrollSnapAlign: "start",
            // NO scrollSnapStop: "always" here. That forbids momentum from passing a
            // snap point, so a flick could never travel more than one page — it read as
            // the swipe freezing and needing a second flick. Snapping still lands the
            // scroll on a page; it just no longer blocks the gesture.
          } as CSSProperties);
          host.appendChild(screen);
          // Track the screen so a pinch can transform exactly the one on view.
          screensRef.current.push(screen);
        }

        const pw = Math.min(slotW, slotH / aspect);
        const w = document.createElement("div");
        w.dataset.page = String(n);
        // renderPage reads its target width from here: pages may differ in aspect, so
        // there is no longer one width that describes the whole document.
        w.dataset.cssw = String(pw);
        Object.assign(w.style, {
          width: `${pw}px`,
          height: `${pw * aspect}px`,
          flex: "0 0 auto",
          background: "#fff",
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          // A hairline edge + drop shadow marks where each page ENDS against the reader grey. At
          // fit this is the seam a swipe snaps across; zoomed, it is the demarcation the reader
          // otherwise lost — the page's boundary stays visible at any scale (the shadow scales with
          // the page), so a zoomed page-turn has something to read as "one page ended, the next
          // begins", paired with the rubber-band gap the pan reveals at that edge.
          // Framed on three sides inside a spread: the gutter is a fold, not two page edges.
          boxShadow: pageEdgeShadow(pageSide(n, perScreen, cover, shown)),
        } as CSSProperties);
        // The canvas host fills the wrapper and is the ONLY node the renderer replaces.
        const canvasHost = document.createElement("div");
        Object.assign(canvasHost.style, {
          position: "absolute",
          inset: "0",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        } as CSSProperties);
        // The overlay host sits on top, at exactly the page's box, and is never touched by
        // the rasteriser. React portals the SVG of marks into it.
        const overlayHost = document.createElement("div");
        Object.assign(overlayHost.style, {
          position: "absolute",
          inset: "0",
          // Transparent to touches by default; the overlay itself opts in when a tool is
          // active, so reading and page-turning behave exactly as before.
          pointerEvents: "none",
        } as CSSProperties);

        w.appendChild(canvasHost);
        w.appendChild(overlayHost);
        screen?.appendChild(w);
        wrappersRef.current.push(w);
        canvasHostsRef.current.push(canvasHost);
        overlayHostsRef.current.push(overlayHost);
        geom.push({ width: pw, height: pw * aspect });
      }
      if (cancelled) return;

      // What one live canvas will cost at this layout, taken from the LARGEST page actually
      // measured rather than from a nominal slot: pages in a scan differ in aspect, and the
      // budget must be sized for the worst one it will be asked to hold, not the average.
      // Mirrors the sizing in renderPage (fit to the slot, then × DPR), including its
      // MAX_CANVAS_PX back-off so an oversized page is not counted at a size it never allocates.
      canvasPxRef.current = geom.reduce((worst, g) => {
        const px = g.width * dpr * (g.height * dpr);
        return Math.max(worst, Math.min(px, MAX_CANVAS_PX));
      }, 0);

      /**
       * ADOPT THE DISK INDEX BEFORE THE FIRST RECONCILE — this is the reopen fix.
       *
       * Reconcile decides between "attach the pixels we have" and "start a pdf.js render", and
       * it can only prefer the first if it knows the store holds this page. Reconciling before
       * the listing lands would set a fresh render going for the page you are looking at,
       * which is the several-hundred-millisecond blank this whole cache exists to remove — and
       * the render would then win the race and make the read pointless.
       */
      const onDisk = await storedPages;
      if (cancelled) return;
      diskPagesRef.current = onDisk;
      // Publish the geometry only once every host exists, so the overlays mount together
      // with a complete set of containers rather than racing the build loop.
      setPageGeom(geom);
      /**
       * KEEP THE READER'S PLACE ACROSS THE REBUILD.
       *
       * `host.replaceChildren()` at the top of this effect collapsed the scroller, so the offset
       * is back at 0 — page 1 — while `pageRef` still holds the page the reader was actually on.
       * Every rebuild is a display change (rotate, resize, spread on/off, the cover pairing), never
       * a change of DOCUMENT, so the page you were reading is still the page you want; being
       * thrown to the front of a 200-page scan for flipping a setting is not.
       *
       * Instant and BEFORE the reconcile below, so the pass draws the pages that are about to be
       * on glass rather than page 1's; a fresh open has `pageRef` at 1 and skips it entirely.
       */
      const keep = pageRef.current;
      const step = screenSizeRef.current;
      if (keep > 1 && step > 0) {
        const target = screenOfPage(keep, perScreen, cover) * step;
        host.scrollTo(horizontal ? { left: target, behavior: "auto" } : { top: target, behavior: "auto" });
      }
      // The scroller is honest again — hand the page derivation back to it, and take the page off
      // it once here rather than waiting for a scroll event. Ordinarily that is simply the page
      // just restored; but a scroll DURING the build (measuring a 200-page scan is many awaits
      // long, and its wrappers go in as they are measured) moved the reader somewhere `pageRef`
      // does not know about, and the reconcile below would then draw the wrong window and leave
      // the page actually on glass blank until the next touch.
      rebuildingRef.current = false;
      const landed = Math.min(shown, currentPage());
      pageRef.current = landed;
      setPage((prev) => (prev === landed ? prev : landed));
      // Draw what belongs on screen now; every scroll re-runs the same pass.
      reconcile();
      // Then fill in everything nobody has looked at yet, in the background.
      startPrerender();
    })();

    return () => {
      cancelled = true;
      // Whatever this rebuild was in the middle of, it is over. A superseding rebuild sets the
      // flag again in its own setup (this cleanup runs first), so releasing it here only ever
      // frees a rebuild that was abandoned — never one that is still going to restore.
      rebuildingRef.current = false;
      /**
       * HAND BACK EVERY CANVAS THE READER IS HOLDING, on the way out.
       *
       * The rebuild path (rotate/resize) zeroes canvases at the top of this effect, but that
       * only ever runs when the reader is STAYING open — and closing it is the far more common
       * path: ✕, Escape, `onClose`, a root-tab bounce. React simply drops the portal, and by
       * this file's own premise (see `discardCanvas`) an orphaned canvas keeps its full backing
       * store charged against the WKWebView process until a GC that may arrive after the jetsam
       * killer. That is the whole live budget (~61MB on a 13-inch iPad) plus every placeholder,
       * per open-close cycle, with nothing forcing the reclaim.
       *
       * Cancel first, THEN zero: a render still painting into a canvas we are about to zero
       * would be drawing into a 0×0 surface, and cancelling it also stops the job before its
       * `abandoned()` check rather than after.
       *
       * `host` is the node this effect built into, captured in the closure — not `hostRef`,
       * which React may already have nulled by the time cleanups run.
       */
      tasksRef.current.forEach((t) => t.cancel());
      tasksRef.current.clear();
      // The background walk renders into wrappers this teardown is about to orphan, and its
      // pixels are keyed to a layout that is no longer the reader's. Stop it here; the rebuild
      // starts a fresh walk against the new layout, skipping whatever the old one banked.
      stopPrerender();
      discardCanvasesIn(host);
      paintedRef.current.clear();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numPages, layoutTick, horizontal, spreadMode, coverAlone, decodeEpoch]);

  /**
   * The page currently on screen, computed from the live scroll offset.
   *
   * Everything that decides what to keep must read this rather than the `page` state or
   * pageRef: the observer and the scroll listener fire in either order, so a stale value
   * made releaseFarPages judge the page you had just arrived at "far" and drop it.
   */
  const currentPage = (): number => {
    const host = hostRef.current;
    if (!host) return pageRef.current;
    const step = screenSizeRef.current || 1;
    const pos = axisHorizontalRef.current ? host.scrollLeft : host.scrollTop;
    return firstPageOfScreen(Math.round(pos / step), perScreenRef.current, coverAloneRef.current);
  };

  /**
   * Snap the scroller back onto a page when it has come to rest BETWEEN two of them.
   *
   * At rest the scroll offset should always be a whole number of screens: native
   * `scroll-snap: mandatory` guarantees it for a plain reading swipe, and the hand-driven turn
   * settles onto one explicitly (`overlayNavUp`). Two things defeat that and park the reader half
   * on one page and half on the next — the "stuck in the middle, one more swipe finishes the turn"
   * bug:
   *
   *   - A hand-driven turn (Pencil / finger-draw mode) whose `pointerup` WebKit dropped. The drag
   *     stopped wherever the finger left it and no settle ran — and `overlayNavDown` had already set
   *     `scroll-snap-type: none` for the drag, which only that missing `pointerup` would have
   *     restored. So snapping stays OFF and every later swipe free-scrolls to an arbitrary stop too.
   *     React cannot self-correct it: `pagesStyle` rewrites the property only when `scrollLocked`
   *     flips, and at fit it never does — the imperative `none` survives every re-render. Turn
   *     gestures also have no watchdog (unlike `scrollingRef` and the pinch/pan gesture), so nothing
   *     else recovers it. This is the leak.
   *   - A `reconcile` DOM mutation landing during a native flick's momentum, which WebKit is known
   *     to answer by abandoning the in-progress snap.
   *
   * Called from the scroll watchdog `done()` — i.e. ONLY once motion has fully stopped — so
   * re-snapping here cannot fight a live gesture (the hazard `onScroll`'s comment raises). The
   * heal is ATOMIC: an INSTANT jump onto the nearest page, then mandatory snapping restored, in
   * one synchronous pass. Both halves of that are load-bearing:
   *
   *   - INSTANT, not smooth. The first version of this glided (smooth `scrollTo`) with snapping
   *     off and restored `mandatory` at the glide's own rest — and a finger landing MID-GLIDE
   *     killed the animation but left the `none` behind, with no rest to restore it. Every
   *     subsequent swipe then free-scrolled ("you can just scroll nonstop"), each off-grid rest
   *     started another interruptible glide, and the state only healed when a swipe rammed the
   *     document's end — the clamp being the one rest that lands exactly on the grid. An instant
   *     jump has no window to interrupt: nothing can be left half-done.
   *   - RESTORE AFTER THE JUMP, never before. Restoring `mandatory` on an off-grid scroller makes
   *     WebKit start its OWN animated re-snap toward the nearest snap point; done before (or
   *     instead of) moving, that animation is the "page frozen between two pages, creeping
   *     across" the user watched. After the instant jump the offset IS a snap position, so the
   *     property change has nothing to animate.
   *
   * The cost is a visible half-page pop on the rare rest that is genuinely parked mid-page —
   * accepted deliberately: the pop is the recovery of an already-broken state, and every animated
   * alternative has proven interruptible or fightable on WebKit.
   *
   * It must never fire while a finger is still on the glass (a reader deliberately holding a page
   * mid-turn), so liveness is asked of the DOM, not of `pointersRef`: a dropped `pointerup` leaves a
   * stale entry the element has already disowned (`hasPointerCapture` is false) — which is exactly
   * the wedged turn we DO want to heal — while a real held finger still reports its capture.
   */
  const resnapIfParkedOffGrid = (): void => {
    const host = hostRef.current;
    if (!host) return;
    // Zoomed / parked-above-fit owns an off-fit offset on purpose; a live pinch/pan is mid-gesture.
    if (isZoomed(zoomRef.current) || gestureActiveRef.current) return;
    const step = screenSizeRef.current || 0;
    if (!(step > 0)) return;
    // Any pointer the DOM still holds is a finger genuinely down — leave it be. A pointer we never
    // captured (a native one-finger turn) is unjudgeable, so treat it as down too: its rest is
    // native snapping's to resolve, not ours.
    const pts = pointersRef.current;
    for (const pid of pts.keys()) {
      const el = captureElRef.current.get(pid);
      if (!el) return; // uncaptured → cannot confirm gone → do not touch the scroller
      if (el.isConnected && el.hasPointerCapture(pid)) return; // still down
    }
    // Every tracked pointer is gone; drop the stale bookkeeping a lost `pointerup` left behind so a
    // fresh gesture starts clean.
    pts.clear();
    captureElRef.current.clear();
    navDragRef.current = null;
    const axisH = axisHorizontalRef.current;
    const pos = axisH ? host.scrollLeft : host.scrollTop;
    const maxScroll = axisH
      ? host.scrollWidth - host.clientWidth
      : host.scrollHeight - host.clientHeight;
    const target = Math.min(Math.max(Math.round(pos / step) * step, 0), Math.max(0, maxScroll));
    // Only when genuinely parked off a boundary. A normal rest is already on the grid, so every
    // ordinary turn skips straight to the restore below and moves nothing.
    if (Math.abs(target - pos) > 1) {
      // Jump with snapping explicitly off: the abandoned-native-snap flavour of this parking
      // leaves `mandatory` up, and even an instant scroll under live mandatory snapping invites
      // WebKit to adjust the endpoint. The jump is synchronous, so the `none` lives for exactly
      // the lines between here and the restore — there is no window for a finger to inherit.
      host.style.scrollSnapType = "none";
      host.scrollTo(axisH ? { left: target, behavior: "auto" } : { top: target, behavior: "auto" });
    }
    // On the grid (either it already was, or the jump above just put it there): restore snapping.
    // This undoes any leaked `none`, and it matches what React's `pagesStyle` wants at fit, so
    // the imperative write can never desync from React.
    host.style.scrollSnapType = axisH ? "x mandatory" : "y mandatory";
  };

  /**
   * Draw a page's pixels into a small thumbnail and cache it as an object URL.
   *
   * TWO SOURCES, and choosing between them is the whole design:
   *
   *  - The RASTER CACHE first. Every page the reader has actually displayed is already held as a
   *    full-resolution JPEG (see `rasterRef`), so a thumbnail is a decode and a downscale — no
   *    pdf.js, no queue, nothing that can disturb the reader.
   *  - Otherwise render from the PDF, but ONLY for a page the reader is not currently showing.
   *    `renderPage` calls `pg.cleanup()` before it draws, so cleaning up here is safe for pages the
   *    reader will draw LATER — but doing it to a page whose canvas is live right now destroys the
   *    decoded image objects underneath it and the page goes white (this is why `runExport` has to
   *    clear every claim and re-reconcile afterwards). Skipping claimed pages costs nothing: the
   *    reader keeps only ~3 live, and it caches a JPEG for each of them on idle, so they arrive by
   *    the first route moments later.
   *
   * Goes through `queue(n, ...)` either way, because pdf.js hands out one PDFPageProxy per page and
   * rendering it concurrently makes one of the two come out blank.
   */
  const makeThumb = async (n: number): Promise<void> => {
    const cache = thumbCacheRef.current;
    if (cache.has(n) || thumbPendingRef.current.has(n)) return;
    thumbPendingRef.current.add(n);
    // `n` is a DISPLAY page under the arrangement in force now. `forgetPages` (a re-arrangement)
    // and the unmount both clear the cache while a job can still be past its awaits; the result
    // then lands through `settle`, which refuses it if the arrangement has moved — otherwise the
    // old arrangement's picture would sit under the new page number for the rest of the session.
    const gen = cache.generation;
    try {
      const cached = rasterRef.current.get(n);
      // DECODE STRAIGHT TO THUMBNAIL SIZE. The raster is a FULL-resolution page JPEG — decoding it
      // whole was a ~20-40MB bitmap per page, and a handful in flight was enough to jetsam the tab.
      // `createImageBitmap`'s resize options downscale IN the decoder, so the full bitmap never
      // exists. The page's own aspect (from its layout box) gives the target up front; where the
      // engine ignores or rejects the options, `decodeRasterThumb` falls back and the draw below
      // still downscales — slower, but never larger than one page at a time thanks to the cap.
      const bitmap = cached
        ? await decodeRasterThumb(cached, pageGeom[n - 1])
        : await renderThumbBitmap(n);
      if (!bitmap) return;
      const scale = THUMB_MAX_PX / Math.max(bitmap.width, bitmap.height);
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.drawImage(bitmap, 0, 0, w, h);
      bitmap.close();
      const blob = await new Promise<Blob | null>((res) =>
        canvas.toBlob((b) => res(b), "image/jpeg", 0.6),
      );
      // The thumbnail is in the blob now; zero the canvas rather than waiting for GC, which on iOS
      // arrives later than the jetsam killer (see `discardCanvas`).
      discardCanvas(canvas);
      if (!blob) return;
      if (cache.settle(gen, n, URL.createObjectURL(blob))) setThumbTick((t) => t + 1);
    } catch {
      /* a page that will not rasterise simply has no thumbnail; the tile shows its number */
    } finally {
      thumbPendingRef.current.delete(n);
    }
  };

  /**
   * Decode a full-resolution page JPEG down to thumbnail size, downscaling in the decoder so the
   * whole-page bitmap is never allocated. Falls back to a plain decode where the resize options are
   * unsupported — the caller's draw still shrinks it, and the per-job cap keeps even that bounded.
   */
  const decodeRasterThumb = async (blob: Blob, box: PageBox | undefined): Promise<ImageBitmap> => {
    const aspect = box && box.height > 0 ? box.width / box.height : 0.72;
    const rw = aspect >= 1 ? THUMB_MAX_PX : Math.max(1, Math.round(THUMB_MAX_PX * aspect));
    const rh = aspect >= 1 ? Math.max(1, Math.round(THUMB_MAX_PX / aspect)) : THUMB_MAX_PX;
    try {
      return await createImageBitmap(blob, {
        resizeWidth: rw,
        resizeHeight: rh,
        resizeQuality: "medium",
      });
    } catch {
      return createImageBitmap(blob);
    }
  };

  /** Rasterise a page small, for a thumbnail. Null when the reader is using that page right now. */
  const renderThumbBitmap = async (n: number): Promise<ImageBitmap | null> => {
    const doc = docRef.current;
    if (!doc) return null;
    if (renderedRef.current.has(n) || inFlightRef.current.has(n)) return null;
    return new Promise<ImageBitmap | null>((resolve) => {
      queue(srcOf(n), async () => {
        // Re-check inside the queue: the reader may have claimed this page while we waited.
        if (renderedRef.current.has(n) || inFlightRef.current.has(n)) return resolve(null);
        let canvas: HTMLCanvasElement | null = null;
        let pg: Awaited<ReturnType<PdfDoc["getPage"]>> | null = null;
        try {
          // Deadlined like the live path: a thumbnail that never settles holds one of the
          // strip's two job slots for the session, and two of those stop it dead.
          const view = viewOf(n);
          pg = await withDeadline(doc.getPage(view.src), RENDER_DEADLINE_MS, `thumb getPage(${n})`);
          pg.cleanup();
          const base = pg.getViewport({ scale: 1 });
          // The filmstrip shows the pages as the reader shows them, trims included — a tile of
          // the untrimmed page would not be a picture of the page it scrolls to.
          const kept = keptSize(base.width, base.height, view.crop);
          const scale = THUMB_MAX_PX / Math.max(kept.w, kept.h);
          const cut = cropRenderBox(base.width, base.height, view.crop, scale);
          const vp = pg.getViewport({ scale, offsetX: cut.offsetX, offsetY: cut.offsetY });
          canvas = document.createElement("canvas");
          canvas.width = cut.width;
          canvas.height = cut.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) return resolve(null);
          const thumbTask = pg.render({ canvas, canvasContext: ctx, viewport: vp });
          await withDeadline(thumbTask.promise, RENDER_DEADLINE_MS, `thumb render(${n})`, () =>
            thumbTask.cancel(),
          );
          resolve(await createImageBitmap(canvas));
        } catch {
          resolve(null);
        } finally {
          discardCanvas(canvas);
          // The bitmap is made; the page's full-resolution decode is dead weight from
          // here. Scrubbing the filmstrip of a long scan otherwise banked one of those
          // (~35MB) per page visited, for the life of the session.
          try {
            pg?.cleanup();
          } catch {
            /* best effort */
          }
        }
      });
    });
  };

  /**
   * Scroll to a page — the inverse of `currentPage()`.
   *
   * Pages are laid out in SCREENS, not pages (a sideways iPad shows a two-page spread), so the
   * snap target is `screenIndex * screenSize` and the page-to-screen step is `perScreenRef`. Doing
   * the arithmetic here rather than at each call site keeps the filmstrip and the bookmark jumps
   * from re-deriving it and drifting.
   *
   * Smooth, so a jump from the far end of a scan reads as travel rather than teleporting — and so
   * it lands on a snap point rather than fighting the snapping container. Any in-flight flick
   * settle is dropped first: it targets the page we are LEAVING, and letting it finish afterwards
   * would drag the reader straight back off the page just asked for.
   */
  // --- the "book" page turn -----------------------------------------------------
  //
  // The turn itself lives in `reader/pageFlip.ts`, shared with the engraved-score reader. All this
  // reader has to say is what a SLOT is: where it rests, and which page wrappers sit in it. Screens
  // here are one scrollport long by construction (see the layout pass), so a slot IS a screen.
  const pageTurn = useRef<PageTurn | null>(null);
  if (!pageTurn.current) {
    pageTurn.current = createPageTurn(() => {
      const layer = flipLayerRef.current;
      const host = hostRef.current;
      if (!layer || !host) return null;
      return {
        layer,
        host,
        axisHorizontal: axisHorizontalRef.current,
        // An open book even on the screens that hold one page — the lone cover and the odd last
        // page are missing leaves, not a different layout. See `spineOfSlot`.
        twoUp: perScreenRef.current > 1,
        offsetOf: (slot) => slot * (screenSizeRef.current || 0),
        pagesIn: (slot) => {
          const screen = screensRef.current[slot];
          return screen ? ([...screen.children] as HTMLElement[]) : null;
        },
      };
    });
  }
  const flipRef = pageTurn.current;
  const readerFlipLayerStyle = useMemo(() => flipLayerStyle(READER_GREY), []);
  /** The slot a scroll offset belongs to. */
  const slotAt = (offset: number): number => {
    const step = screenSizeRef.current || 0;
    return step > 0 ? Math.round(offset / step) : 0;
  };

  // `warp` is the filmstrip's tap-to-jump: the strip is a scrubber, so it teleports — no flip
  // leaf, no glide — whatever the page-turn animation is set to. The setting governs page TURNS;
  // a scrub through the strip is navigation, not a turn.
  const goToPage = (n: number, warp = false): void => {
    const host = hostRef.current;
    if (!host) return;
    // Fit FIRST, and here rather than at the four call sites, so every programmatic jump — the
    // filmstrip, a bookmark, a recording, and whatever is added next — is covered by construction.
    // Before the scroll on purpose: the flip below clones the pages it is turning, and a clone
    // taken while the screen is transformed carries the zoom into the leaf.
    const wasZoomed = isZoomed(zoomRef.current) || zoomedScreenRef.current !== null;
    resetZoomToFit();
    settleTargetRef.current = null;
    const step = screenSizeRef.current || 0;
    if (!(step > 0)) return;
    const screen = screenOfPage(n, perScreenRef.current, coverAloneRef.current);
    const target = screen * step;
    const at = axisHorizontalRef.current ? host.scrollLeft : host.scrollTop;
    /**
     * A jump taken FROM a zoomed page warps, whatever the animation setting is.
     *
     * Coming back to fit releases the zoom's scroll lock, and React writes that release —
     * scroll-snapping back to `mandatory` — a moment after this handler returns. A smooth
     * scrollTo would still be travelling then, and this file has this exact fight on record:
     * restoring mandatory snapping under a scroll that is still animating invites WebKit to
     * re-snap toward the NEAREST page instead of the one being travelled to (see the settle
     * path's note on parking off-grid). An instant scroll finishes inside this tick, so there
     * is nothing left in flight for the restored snapping to argue with. Landing straight on
     * the page is also the honest reading of the gesture: you were zoomed into one page and
     * asked for another.
     */
    const warpNow = warp || wasZoomed;
    // A jump that lands where we already are (tapping the current page's thumbnail) is not a turn:
    // a leaf sweeping over a page that never changed reads as a glitch.
    if (!warpNow && pageAnim === "book" && Math.abs(target - at) > 1) {
      if (flipRef.jump(slotAt(at), screen, target)) return;
    }
    const behavior: ScrollBehavior = warpNow ? "auto" : turnBehavior;
    host.scrollTo(
      axisHorizontalRef.current ? { left: target, behavior } : { top: target, behavior },
    );
  };

  /**
   * A Bluetooth page-turner pedal (and, for free, the arrow keys of any keyboard).
   *
   * A pedal press turns a SCREEN, not a page: with a two-page spread open, stepping forward must
   * land on the next spread rather than shuffle the right-hand leaf into the left-hand slot. So
   * the step is asked of `screenPairing` — which is also what keeps the lone cover and the odd
   * last leaf from being skipped past. Out of range is a no-op rather than a clamp, so a foot
   * resting on the pedal at the end of a piece does not keep re-scrolling the last page.
   *
   * Not a warp: the pedal is a page TURN, so it animates like the swipe it stands in for.
   */
  const pedalChainRef = useRef({ screen: -1, at: 0 });
  const pedalTurn = (dir: -1 | 1): void => {
    const perScreen = perScreenRef.current;
    const coverAlone = coverAloneRef.current;
    /**
     * Where the step counts FROM. Normally the live scroll position — never the settled `page`
     * state, which lags a turn already under way. But a second press landing while the first turn
     * is still gliding would read a position halfway between two screens and round back to the
     * one being left, so two quick presses would advance one page. Inside the window of a turn,
     * chain from the screen the last press ASKED for instead.
     */
    const now = performance.now();
    const chain = pedalChainRef.current;
    const screen =
      chain.screen >= 0 && now - chain.at < PEDAL_CHAIN_MS
        ? chain.screen
        : screenOfPage(currentPage(), perScreen, coverAlone);
    const to =
      dir === 1
        ? lastPageOfScreen(screen, perScreen, coverAlone, numPages) + 1
        : firstPageOfScreen(screen, perScreen, coverAlone) - 1;
    // Out of range is a no-op rather than a clamp — a foot resting on the pedal at the end of a
    // piece must not keep re-scrolling the last page — but the chain still stays anchored here,
    // so the press that comes back the other way steps from the right screen.
    if (to < 1 || to > numPages) {
      pedalChainRef.current = { screen, at: now };
      return;
    }
    pedalChainRef.current = { screen: screenOfPage(to, perScreen, coverAlone), at: now };
    goToPage(to);
  };
  // Deaf while a full-screen editor is over the page: the organizer and the export sheet have
  // their own idea of what a page is, and scrolling the reader behind them helps nobody.
  usePagePedal({ enabled: numPages > 0 && !organize && !exportSheet, onTurn: pedalTurn });

  /**
   * Run a page's work after whatever was already queued for that page.
   *
   * KEYED BY THE FILE'S PAGE, never by the display page. What this protects is one pdf.js
   * `PDFPageProxy`, and an arrangement can put the same one on screen twice: a duplicated page
   * shows at two display positions, and rendering both at once makes one of the two lose its
   * decoded image objects and come out BLANK — the same failure two concurrent renders of one
   * page have always caused, reachable now without leaving the document. Callers holding a
   * display page pass `srcOf(n)`.
   */
  const queue = (n: number, job: () => Promise<void>): void => {
    const prev = chainRef.current.get(n) ?? Promise.resolve();
    chainRef.current.set(
      n,
      prev.then(job, job).catch(() => {}),
    );
  };

  /**
   * Mark a page's raster as just-used and evict anything past the LRU cap (see `touchRaster`).
   * Called on every cache write AND every cache hit, so the pages a reader is actively paging
   * around stay resident and the ones left far behind are the ones that fall out — bounded memory,
   * whole-session coverage of the neighbourhood.
   */
  const bumpRaster = (n: number): void => {
    const entry = entryRef.current;
    if (!entry) return;
    // The cap is a PIXEL budget, not a page count: one page costs 6.4× more on a 13-inch iPad
    // than on a phone, and 64 of them there is over a gigabyte of decoded image. See
    // `RASTER_BUDGET_PX`.
    const { order, evict } = touchRaster(entry.rasterOrder, n, rasterCap(canvasPxRef.current));
    entry.rasterOrder = order;
    for (const p of evict) {
      entry.rasters.delete(p);
      // If the evicted page's img is on the page, leave it AND its URL alone: bumpRaster runs
      // from async encode callbacks, so tearing DOM out of the scroller here could land
      // mid-scroll, and revoking a URL under a live img blanks it after a WebKit purge. The
      // next guarded sweep sees "img with no raster" and takes both down together (sweepAction).
      if (!hostShowsRasterImg(canvasHostsRef.current[p - 1])) dropRasterUrl(p);
    }
  };

  /** The page's display URL, created lazily from its cached JPEG. See `rasterUrlRef`. */
  const rasterUrl = (n: number, blob: Blob): string => {
    const have = rasterUrlRef.current.get(n);
    if (have) return have;
    const url = URL.createObjectURL(blob);
    rasterUrlRef.current.set(n, url);
    return url;
  };
  /** Revoke one page's display URL. Callers guarantee its img is not (or no longer) attached. */
  const dropRasterUrl = (n: number): void => {
    const url = rasterUrlRef.current.get(n);
    if (!url) return;
    URL.revokeObjectURL(url);
    rasterUrlRef.current.delete(n);
  };
  /** Revoke every display URL — layout change (the pixels are stale), scan switch, or unmount.
   *  The blobs themselves are the session store's to keep or clear. DETACH BEFORE REVOKE, always:
   *  on an in-place scan switch (PdfReader is mounted without a key, so `importId` can change
   *  without an unmount) the old scan's imgs are still attached when this runs, and revoking
   *  under them lets a WebKit decoded-buffer purge blank a visible page mid-switch. On the
   *  unmount/rebuild paths the hosts are already gone or emptied and the detach is a no-op. */
  const dropAllRasterUrls = (): void => {
    rasterUrlRef.current.forEach((url, n) => {
      const host = canvasHostsRef.current[n - 1];
      if (host && host.querySelector("img")) {
        host.replaceChildren();
        paintedRef.current.delete(n);
      }
      URL.revokeObjectURL(url);
    });
    rasterUrlRef.current.clear();
  };

  /**
   * THE one way pixels enter the raster cache. Bumps the LRU, and drops any display URL made
   * for a PREVIOUS blob under the same page — an img attached later must show these pixels,
   * not whatever the page held the last time it was encoded.
   *
   * It is also the way pixels reach the DURABLE store, through `keepOnDisk` below — WHICH MEANS
   * THEY MUST ALREADY HAVE BEEN JUDGED. A blob is too late to ask whether the page was actually
   * drawn (that costs a decode, on the reader's hot path), so the three places that turn a page
   * canvas into a blob each check it first: the live idle `encode`, the background walk's
   * `prerenderPage`, and `cacheRasterThenDiscard` on demotion. Anything new that encodes a page
   * canvas belongs in that list — see `pageInk` for what banking an undrawn page costs.
   */
  const putRaster = (n: number, blob: Blob): void => {
    // A demotion encode can land AFTER unmount (its canvas is already detached, so no
    // isConnected guard bails it). `rasterRef` still points at the session store's surviving
    // map, but with `entryRef` gone the LRU could not account for the write — the blob would
    // sit outside `rasterOrder`, invisible to the cap, for ever. A cache miss is the honest
    // outcome: the next visit re-renders once.
    if (!entryRef.current) return;
    // This page's JPEG already proved undecodable once; caching it again would only rebuild the
    // blank it was dropped for. See `noRasterRef`.
    if (noRasterRef.current.has(n)) return;
    if (!hostShowsRasterImg(canvasHostsRef.current[n - 1])) dropRasterUrl(n);
    rasterRef.current.set(n, blob);
    bumpRaster(n);
    // The filmstrip could not thumbnail this page while the reader held it (see `blocked` in
    // `thumbsToRender`); now that its JPEG exists, it can — and only a tick re-runs the driver.
    // Gated on the strip actually being up so a background restore does not re-render the
    // reader for a strip nobody is looking at.
    if (chrome) setThumbTick((t) => t + 1);
    // …and through to disk, so these pixels outlive the app process. Skipped when the store
    // already holds this page — which is exactly the case when the blob CAME from the store.
    keepOnDisk(n, blob);
  };

  /**
   * Write a page's pixels through to the durable store.
   *
   * Fire-and-forget: the reader never waits on the disk, and a device that cannot store the
   * page (full disk, no filesystem on the web tier) simply keeps the old behaviour of
   * re-rendering it next time. `diskPagesRef` is only updated on a CONFIRMED write, so a
   * failure can never leave the reader believing in pixels it would then fail to read back.
   */
  const keepOnDisk = (n: number, blob: Blob): void => {
    const at = diskRef.current;
    if (!at || diskPagesRef.current.has(n)) return;
    void writePage(at.docId, at.key, n, blob).then((ok) => {
      if (ok && diskRef.current === at) diskPagesRef.current.add(n);
    });
  };

  /**
   * A source of pixels this page was relying on turned out not to exist. Forget it, and ask for
   * one more reconcile pass.
   *
   * THE NUDGE IS THE WHOLE POINT, and its absence was the reported blank page. `reconcile` is
   * driven by SCROLL — the settle watchdog, a gesture ending, a layout rebuild — so at rest it
   * does not run again until the reader moves. Every source of pixels, on the other hand,
   * resolves ASYNCHRONOUSLY and can resolve to nothing: a disk read that comes back empty, an
   * `<img>` that fails to decode. Dropping the dead source without re-running the planner leaves
   * the page exactly as the failure found it — blank, unclaimed, with nothing in flight and
   * nothing scheduled — for as long as the reader sits still.
   *
   * That is the reported bug, reproduced: settle on a page the prerender walk had banked,
   * `renderPlan` answers "restore-disk" (correctly — the index says the pixels are there), the
   * read comes back null, the page is dropped from the index with the comment "let it
   * re-render" — and nothing ever does. The page stayed blank until the reader scrolled away
   * and back, and its filmstrip tile stayed empty with it.
   *
   * So the rule is: whoever discovers that a page has no pixels must also re-ask what to do
   * about it. With the dead source gone, `renderPlan` now answers "fresh-render" and the page
   * draws.
   */
  const forgetDiskPage = (n: number): void => {
    const at = diskRef.current;
    diskPagesRef.current.delete(n);
    // …and take the file with it. Forgetting only the in-memory list would let the next open's
    // directory listing report the same unusable page as cached all over again.
    if (at) void dropPage(at.docId, at.key, n).catch(() => {});
    nudgeReconcile();
  };

  /**
   * One more reconcile pass, coalesced onto the next task.
   *
   * Coalesced because these failures arrive in bursts — the read-ahead has three reads in
   * flight and a wiped cache fails all three — and one pass answers for all of them. It is a
   * timeout rather than a microtask so it lands after the in-flight `finally` blocks have
   * finished updating the sets it reads. `reconcile` is idempotent and returns immediately
   * mid-scroll/mid-gesture, so a nudge that arrives at a bad moment costs nothing: the settle
   * pass that follows does the work.
   */
  const nudgeRef = useRef(0);
  const nudgeReconcile = (): void => {
    if (nudgeRef.current) return;
    nudgeRef.current = window.setTimeout(() => {
      nudgeRef.current = 0;
      // Not while the layout is being rebuilt: the scroller has been emptied, so the page
      // number derived from it is a lie (see `rebuildingRef`) and this pass would draw the
      // wrong window. The rebuild ends with its own reconcile, which covers whatever this
      // nudge was for.
      if (rebuildingRef.current) return;
      reconcile();
    }, 0);
  };
  useEffect(
    () => () => {
      if (nudgeRef.current) window.clearTimeout(nudgeRef.current);
      nudgeRef.current = 0;
      /**
       * RETIRE THE PAGE LIST AND THE DISK INDEX WITH THE MOUNT.
       *
       * Only effect CLEANUPS run on unmount, and the load and build cleanups above reset what
       * they own — the document, the entry, the claims, the URLs — but `wrappersRef`, the host
       * lists and `diskRef` are only ever reset in effect SETUPS, which never run again on an
       * instance that is gone. Left in place they keep every async tail of this reader alive
       * as if it were still on screen: a disk read that lands after the close reaches
       * `putRaster`, which refuses it (no entry), and its `finally` pumps the next read — which
       * targets the same page, because nothing put it in memory; a render the close cancelled
       * reports `drewNothing` and nudges a reconcile onto a timer that outlives the cleanup
       * above, and that reconcile attaches an img for every surviving raster, minting object
       * URLs into a map nothing will revoke, then pumps too. One such loop per closed reader,
       * three file reads deep, for the rest of the process.
       *
       * With the list empty and the index null, `reconcile` and `pumpDiskRestores` return on
       * their first line and every `diskRef.current !== at` guard in flight trips. Declared after
       * the load and build effects, so it runs after their cleanups are done with these refs.
       */
      wrappersRef.current = [];
      canvasHostsRef.current = [];
      overlayHostsRef.current = [];
      diskRef.current = null;
      diskPagesRef.current = new Set();
      diskPendingRef.current.clear();
    },
    [],
  );

  /**
   * Put a page's stored pixels back into the memory cache, and on the page.
   *
   * The cheap half of "never render the same page twice": a ~300KB JPEG read costs a few
   * milliseconds against the several hundred a pdf.js decode of the same page costs, so any
   * page the store holds is restored rather than re-rendered — whether it was rendered in an
   * earlier session, by the background prerender pass, or dropped from memory by the LRU.
   *
   * Every guard here exists because the read is async and the reader may have moved on: the
   * (document, layout) pair may have changed, a fresh render may have claimed the page, and a
   * read that comes back empty means the file is gone — in which case the page is dropped from
   * the index AND the planner is re-run (see `forgetDiskPage`), so the page renders from the
   * PDF instead of sitting blank waiting for a scroll that may never come.
   */
  const restoreFromDisk = (n: number): void => {
    const at = diskRef.current;
    if (!at || diskPendingRef.current.has(n) || rasterRef.current.has(n)) return;
    diskPendingRef.current.add(n);
    void (async () => {
      /**
       * Did this read fail to produce pixels? Then the page has NO source left — see
       * `forgetDiskPage`, which is what turns that back into a fresh render.
       */
      let lost = false;
      try {
        const blob = await readPage(at.docId, at.key, n);
        if (diskRef.current !== at) return; // rotated, or a different scan, while we read
        if (!blob || blob.size === 0) {
          lost = true;
          return;
        }
        /**
         * …AND THE COPY THAT READS BACK WHITE.
         *
         * The guards above only catch a page that is missing or unreadable. The one that
         * actually stranded a score was neither: builds before `pageInk` banked pages whose
         * images never decoded, so devices are carrying pristine, perfectly readable JPEGs of
         * nothing, for pages that render fine today. Nothing else can tell — which is why the
         * piece stayed blank across relaunches with no error to show for it.
         *
         * Screened on SIZE first so this repair is free on an ordinary score: a uniformly white
         * page compresses to a few KB, a page of music to hundreds, so only a page already
         * suspicious pays the decode. Dropping it puts the page back on the honest path —
         * `forgetDiskPage` deletes the file and re-asks the planner — and the re-render is
         * banked only if it draws something, so a page that really is blank settles rather
         * than cycling.
         */
        if (blob.size <= INK_SCREEN_MAX_BYTES && !(await blobHasInk(blob))) {
          // The read-back is asynchronous, so the reader may have rotated or moved on while it
          // ran; dropping now would delete a page of whatever layout is current instead.
          if (diskRef.current !== at) return;
          console.warn(`[PdfReader] cached page ${n} is blank — dropping it to re-render`);
          lost = true;
          return;
        }
        if (diskRef.current !== at) return;
        if (rasterRef.current.has(n)) return; // a render beat the read to it
        // `putRaster` refuses a blob once the reader entry is gone (see there), and a page it
        // refused is neither in memory nor lost: re-targeting it would read the same file
        // straight back and be refused again, for ever. Nothing to do but stop.
        if (!entryRef.current) return;
        putRaster(n, blob);
        attachRasterImg(n);
      } catch {
        lost = true; // unreadable — let it re-render
      } finally {
        diskPendingRef.current.delete(n);
        if (lost) forgetDiskPage(n);
        // A slot just freed up — start the next page of the read-ahead rather than waiting for
        // the reader to scroll and trigger another reconcile.
        pumpDiskRestores();
      }
    })();
  };

  /**
   * READ AHEAD FROM DISK, a few pages at a time.
   *
   * The store holds the whole document; memory holds as many pages of it as `rasterCap` affords
   * at this page size — 64 on a phone, ~12 on a 13-inch iPad, where a page costs 6.4× more. This
   * is the bridge between them: pages near the reader that exist on disk but not in memory are
   * read back BEFORE they are needed, so a flick across them meets a full-res img already in
   * the DOM rather than waiting even the few milliseconds a read costs.
   *
   * BOUNDED IN FLIGHT, which is the whole reason this is a pump and not a loop. The read-ahead
   * window is 25 pages wide, and on a device each read crosses the Capacitor bridge as a
   * ~400KB base64 string and ends in a ~5MP JPEG decode. Issuing all 25 at once — which is
   * exactly what opening a cached score would do — is a burst of several megabytes of transient
   * strings and a couple of dozen simultaneous decodes, on the frame the reader is trying to
   * paint. Three at a time keeps the pipe full without the spike; each completion pumps the
   * next, so the window still fills promptly and in nearest-first order.
   */
  const pumpDiskRestores = (): void => {
    const total = wrappersRef.current.length;
    if (!diskRef.current || !total) return;
    let slots = MAX_DISK_READS_IN_FLIGHT - diskPendingRef.current.size;
    if (slots <= 0) return;
    for (const n of diskRestoreTargets(
      currentPage(),
      total,
      PLACEHOLDER_WINDOW,
      (p) => diskPagesRef.current.has(p),
      (p) => rasterRef.current.has(p),
      (p) =>
        diskPendingRef.current.has(p) || inFlightRef.current.has(p) || renderedRef.current.has(p),
      // The same cap `bumpRaster` evicts against: a window wider than the cache would evict its
      // own pages as fast as it restored them, and the pump would never come to rest.
      rasterCap(canvasPxRef.current),
    )) {
      if (slots <= 0) break;
      restoreFromDisk(n);
      slots--;
    }
  };

  const renderPage = (n: number): void => {
    // Never rasterise mid-gesture — that is the block that stalls a pinch (Bug B). reconcile
    // already guards this, but renderPage is guarded too so no path can slip a render underneath
    // a live zoom. The gesture-end reconcile re-issues whatever was deferred.
    if (gestureActiveRef.current) return;
    const wrapper = wrappersRef.current[n - 1];
    // Everything below writes into the CANVAS host, never the wrapper: the wrapper also
    // holds the mark overlay, and replaceChildren on it would delete the annotations.
    const canvasHost = canvasHostsRef.current[n - 1];
    if (!wrapper || !canvasHost || !docRef.current) return;
    // Asked once, failed once — see `renderFailedRef`. Checked BEFORE the claim so a failing
    // page cannot be re-entered by the reconcile that runs on every scroll event.
    if (renderFailedRef.current.has(n)) return;
    /**
     * ONCE RENDERED, NEVER RENDERED AGAIN. A page with a cached raster is displayed by its
     * persistent full-res img and must never enter the claim/queue machinery below — a claim
     * on an img-backed page is one the self-heal would strip every pass (an img is not a live
     * canvas), and renderPage would then re-request the page for ever. Decided by the pure
     * `renderPlan` BEFORE any claim is taken, so the invariant is a unit test, not a hope.
     */
    const plan = renderPlan(
      n,
      renderedRef.current,
      inFlightRef.current,
      rasterRef.current.has(n),
      hostStateOf(canvasHost),
      diskPagesRef.current.has(n),
    );
    if (plan === "skip") return;
    if (plan === "bump-lru") {
      bumpRaster(n); // a visit is a use — keep the pages under the eye resident in the LRU
      return;
    }
    if (plan === "attach-img") {
      attachRasterImg(n);
      bumpRaster(n);
      return;
    }
    if (plan === "restore-disk") {
      // These pixels already exist — reading them back is milliseconds against the several
      // hundred a re-decode costs. No claim is taken: like the img path, a restored page holds
      // no live canvas, so it must never enter the claim machinery (see `renderPlan`).
      restoreFromDisk(n);
      return;
    }
    const cssW = Number(wrapper.dataset.cssw) || slotWRef.current;
    const dpr = dprRef.current;
    renderedRef.current.add(n);
    inFlightRef.current.add(n);
    const epoch = decodeEpochRef.current; // this job belongs to THIS decode — see `decodeEpochRef`
    queue(srcOf(n), async () => {
      /**
       * THE OUTER FINALLY IS LOAD-BEARING — see it at the bottom of this job.
       *
       * A page is marked in flight at REQUEST time, and two of the guards below return before
       * the inner `try` is entered, so on those paths the inner `finally` never ran and the page
       * stayed in `inFlightRef` for the life of the session. That is a permanently blank page,
       * and a silent one: `renderPlan` answers "skip" for an in-flight page, reconcile's
       * self-heal deliberately EXEMPTS in-flight pages, the filmstrip refuses to thumbnail one,
       * and `prerenderQuiet` waits on `inFlightRef.size > 0` — so the background walk stops for
       * every remaining page too.
       *
       * The guard that leaks is the ordinary one, "this wrapper belongs to a superseded layout",
       * which is what EVERY rebuild produces: a rotation, a resize, a spread toggle, or the
       * re-decode the reader performs to recover from a failure. The recovery path was leaking
       * the very state that made recovery impossible.
       */
      try {
        const doc = docRef.current;
        // Bail ONLY if the document went away or this wrapper belongs to a superseded
        // layout. Never bail on "it looks far now": reconcile owns that decision, and a
        // request dropped here would have nothing left to re-issue it.
        // Un-claim on the way out: this return used to leave `n` in `renderedRef` with nothing
        // behind it, and `renderPage` refuses to retry a claimed page — a permanent blank. The
        // self-heal in `reconcile` would now catch it either way, but a path that can leave a
        // false claim should not exist in the first place.
        if (!doc || wrappersRef.current[n - 1] !== wrapper) {
          renderedRef.current.delete(n);
          return;
        }
        /**
         * Should this job stop before it spends anything more, or attaches anything at all?
         *
         * TWO ways a job outlives the request that started it, and only one used to be checked:
         *
         * 1. A GESTURE started between this job being QUEUED and it reaching the head of its chain —
         *    or between two of its awaits (Bug B). The guard in `renderPage` is checked at request
         *    time only, and `queue` means a job can sit behind another for a second before it runs,
         *    so without a re-check here a pinch is still met with a fresh rasterisation. Dropping
         *    the page from `renderedRef` is what makes this recoverable: the gesture-end reconcile
         *    sees it as unrendered and re-requests it.
         *
         * 2. `release(n)` dropped this page's claim while the job was awaiting something that CANNOT
         *    be cancelled — `doc.getPage(n)`, which is not in
         *    `tasksRef`, which only exists once `pg.render()` has been called. That is the ordinary
         *    non-gesture case: settle on page 1, which queues cold ~1s renders for 1-3, then swipe
         *    to page 5 before they land. `release` cancelled nothing, and the job went on to attach
         *    a full ~20MB canvas to a page whose claim was gone — invisible to BOTH mechanisms that
         *    free canvases (`stalePages` and reconcile's release loop iterate `renderedRef`), so it
         *    could never be released again. Replaying the reported case gave 122MB of live canvases
         *    against a 64MB budget; the budget was simply not enforced over the DOM.
         *
         *    So the CLAIM is the job's licence to draw: if it is gone, this job was cancelled by a
         *    mechanism that had no other way to reach it, and it must free what it allocated and
         *    stop. It does NOT delete the claim (case 1 and the wrapper check do) — there is
         *    nothing of ours left in the set to delete, and a later `renderPage(n)` may already
         *    have re-claimed it for a job that IS wanted.
         */
        const abandoned = (): boolean => {
          // A superseded DECODE: the document this job was reading has been replaced (see
          // `decodeEpochRef`). Nothing it holds is about the document on screen any more.
          if (epoch !== decodeEpochRef.current) {
            renderedRef.current.delete(n);
            return true;
          }
          // A superseded layout: the wrapper we were asked to fill is no longer in the document.
          if (wrappersRef.current[n - 1] !== wrapper) {
            renderedRef.current.delete(n);
            return true;
          }
          if (gestureActiveRef.current) {
            renderedRef.current.delete(n);
            return true;
          }
          return !renderedRef.current.has(n);
        };
        if (abandoned()) return;
        /**
         * Hoisted so the catch can hand them back.
         *
         * Both used to be `const`s inside the try, which meant a render that THREW left its
         * full-page canvas (~20MB of backing store, which iOS keeps charged until a GC that may
         * arrive after the memory killer) and pdf.js's decoded page image (~35MB) alive with
         * nothing holding a reference that could free them. The background walk had always got
         * this right in its `finally`; the live path leaked one page's worth of memory per
         * failure — and, before `renderFailedRef`, it failed again on the very next scroll event.
         * `orphan` is the canvas while it is still OURS: it is cleared the instant the DOM takes
         * ownership, so the finally can never zero a canvas that is on screen.
         */
        let pg: Awaited<ReturnType<PdfDoc["getPage"]>> | null = null;
        let orphan: HTMLCanvasElement | null = null;
        let failed = false;
        try {
          // A raster appeared while this job waited its turn on the chain — the persistent img
          // is this page's display, and rendering it again is exactly what `renderPlan` exists
          // to forbid. Un-claim and stop; the next reconcile pass attaches the img. (The old
          // restore-into-a-canvas fast path lived here; the img made it obsolete — a revisited
          // page no longer has a render job at all.)
          if (rasterRef.current.has(n)) {
            renderedRef.current.delete(n);
            return;
          }
          const view = viewOf(n);
          pg = await withDeadline(doc.getPage(view.src), RENDER_DEADLINE_MS, `getPage(${n})`);
          // Last chance before the expensive part: getPage can itself await a network/worker fetch,
          // and a pinch that began — or a `release(n)` that landed — during it must not be answered
          // with a rasterisation. This is the await the reported repro sits in: the swipe to page 5
          // releases pages 1-3 while they are exactly here.
          if (abandoned()) return;
          // pdf.js's decoded image objects do not survive a previous render, so a FIRST
          // render must start from a clean page state or it draws a blank white page.
          // Sequenced inside the queue, so this can never land on top of a live render.
          pg.cleanup();
          const base = pg.getViewport({ scale: 1 });
          // Fit the page to its slot, then back off if that would exceed the platform's
          // canvas budget (see MAX_CANVAS_PX) — a softer page beats a blank one. A trimmed
          // page fits by its KEPT width, and is drawn by pushing the rest off the canvas.
          const scale = cropFitScale(base.width, base.height, view.crop, cssW * dpr, MAX_CANVAS_PX);
          const cut = cropRenderBox(base.width, base.height, view.crop, scale);
          const vp = pg.getViewport({ scale, offsetX: cut.offsetX, offsetY: cut.offsetY });
          const canvas = document.createElement("canvas");
          orphan = canvas; // ours until it is attached below
          canvas.width = cut.width;
          canvas.height = cut.height;
          Object.assign(canvas.style, { width: "100%", height: "100%", display: "block" });
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("no 2d context");
          const task = pg.render({ canvas, canvasContext: ctx, viewport: vp });
          tasksRef.current.set(n, task);
          await withDeadline(task.promise, RENDER_DEADLINE_MS, `render(${n})`, () => task.cancel());
          // Released (or superseded, or pinched) while the raster ran. `pg.render()` is cancellable
          // and `release` does cancel it, but a task that had already FINISHED when the cancel
          // arrived resolves normally — so the last word on whether to attach ~20MB to the DOM is
          // taken here, after the await, not before it. Discard rather than attach: the reconcile
          // that released this page decided it is not wanted, and attaching now would put a canvas
          // beyond the budget onto a page nothing is tracking.
          if (abandoned()) {
            discardCanvas(canvas);
            return;
          }
          /**
           * IT SAID IT DREW THE PAGE. DID IT?
           *
           * A pdf.js render whose images never became ready resolves exactly like one that drew
           * the whole page, leaving nothing but the painted background (see `pageInk`). The
           * cache gates below stop that white copy becoming this page's stored pixels, but on
           * screen it is still a blank sheet where the music should be — and because the page
           * then counts as painted, no self-heal ever looks at it again: it stays white until
           * the reader is rebuilt or reopened.
           *
           * The cause is almost always a moment (a decoder starved of memory while several
           * pages were in flight), so throw the render away and ask again. Un-claiming with no
           * pixels attached is precisely the state the outer `finally` calls `drewNothing`, so
           * the existing recovery does the work — no new retry path to keep in step.
           *
           * Bounded, because a page that is genuinely blank looks identical from here: after
           * `MAX_BLANK_RENDER_RETRIES` the white render is accepted and shown like any other.
           */
          if (!canvasHasInk(canvas)) {
            const blankTries = (blankRendersRef.current.get(n) ?? 0) + 1;
            blankRendersRef.current.set(n, blankTries);
            if (blankTries <= MAX_BLANK_RENDER_RETRIES) {
              console.warn(`[PdfReader] page ${n} drew blank — rendering it again`);
              discardCanvas(canvas);
              orphan = null; // handed back here, so the finally must not zero it twice
              renderedRef.current.delete(n); // un-claimed: the outer finally re-asks for a pass
              return;
            }
          }
          /**
           * NEVER swap the canvas in while the scroller is moving. This was the one DOM write in
           * the container that did not wait for rest (`reconcile` is gated, `attachRasterImg`'s
           * swap declines and re-issues) — and a cold render finishing under a live page turn is a
           * mid-momentum subtree swap, which WebKit answers by ABANDONING the snap animation: the
           * turn froze half-way between two pages, at whatever moment the raster happened to land.
           * Park instead: keep the finished canvas, wait for the watchdog's `done()` to wake this
           * job at rest, then re-check the claim and attach. The page is still in `inFlightRef`
           * while parked, so reconcile's self-heal leaves the claim alone, `renderPlan` refuses a
           * duplicate job, and `release()` still cancels us through the claim check on wake.
           */
          while (scrollingRef.current) {
            await new Promise<void>((wake) => settleWaitersRef.current.push(wake));
            if (abandoned()) {
              discardCanvas(canvas);
              return;
            }
          }
          // Swap in ONLY once it is fully drawn. Attaching the canvas up front meant the
          // page showed an empty white rectangle for as long as the scan took to decode.
          const outgoing = canvasHost.querySelector("canvas");
          canvasHost.replaceChildren(canvas);
          orphan = null; // on screen now — the DOM owns it, and the finally must not zero it
          // Free the placeholder we just displaced (see `discardCanvas`).
          discardCanvas(outgoing as HTMLCanvasElement | null);
          paintedRef.current.add(n); // this host now holds pixels — see the reconcile sweep
          // Keep the pixels so this page never has to be decoded again this session.
          // Encoding a ~5MP canvas to JPEG costs real main-thread time, so wait for a
          // quiet moment: the page is already on screen, and the cache only pays off the
          // NEXT time this page is visited.
          // "Idle" is not "not during a gesture": requestIdleCallback fires on its own schedule
          // (and the Safari fallback is a flat 200ms timer, which is worse — deterministically
          // mid-pinch), and a ~5MP toBlob is tens of ms of SYNCHRONOUS main thread. So re-check on
          // arrival and wait for another quiet moment instead (Bug B). Bounded, because the cache
          // is only an optimisation: after a few deferrals give up and let the page re-decode next
          // visit rather than spin idle callbacks for the life of the session.
          let encodeTries = 0;
          const encode = (): void => {
            // The page was released (or the layout rebuilt) while this encode waited for a quiet
            // moment, so its canvas has been detached and ZEROED by `discardCanvas`. Encoding it
            // now would cache a 0×0 blob as this page's pixels, and the next visit would restore
            // that — a blank page, cached, for the rest of the session. Bail: the cache is only an
            // optimisation, and losing this entry costs one re-decode. (This hazard is created by
            // the eager zeroing; before it, the canvas merely lingered.)
            if (!canvas.isConnected || canvas.width === 0) return;
            // And the same gate the walk applies (see `prerenderPage`): `putRaster` writes
            // through to the durable store, so caching a page that painted nothing but its
            // background is what turns one bad moment into a permanently blank page. The page
            // stays on screen exactly as it was drawn — a genuinely empty leaf must look
            // empty — it is simply never banked, so the next visit draws it again.
            if (!canvasHasInk(canvas)) {
              console.warn(`[PdfReader] page ${n} rendered blank — not caching it`);
              return;
            }
            if (gestureActiveRef.current) {
              if (++encodeTries > MAX_ENCODE_DEFERRALS) return;
              idle(encode);
              return;
            }
            canvas.toBlob(
              (blob) => {
                if (!blob) return;
                putRaster(n, blob); // into the LRU'd cache; the img shows these pixels from now on
              },
              "image/jpeg",
              0.92,
            );
          };
          idle(encode);
        } catch (e) {
          renderedRef.current.delete(n); // let it retry when it scrolls back into view
          // Cancelling a render (releaseFarPages) rejects with RenderingCancelledException —
          // routine bookkeeping, not a failure worth showing anyone.
          const cancelled = e instanceof Error && e.name === "RenderingCancelledException";
          // A throw from a superseded decode is the sound of that document being torn down, not
          // a page that cannot be drawn — see `decodeEpochRef`.
          if (!cancelled && epoch === decodeEpochRef.current) {
            failed = true;
            renderFailedRef.current.add(n); // one attempt per page — see `renderFailedRef`
            // Don't fail silently: a swallowed error here is indistinguishable from a blank
            // page, which is precisely what made the empty-scan bug so hard to place.
            console.warn(`[PdfReader] page ${n} failed to render`, e);
            const why = e instanceof Error ? e.message : "render failed";
            setRenderError((prev) => prev ?? why);
            noteRenderFailure(why);
          }
        } finally {
          tasksRef.current.delete(n);
          // The job has settled, however it ended. The page's claim in `renderedRef` becomes
          // checkable against the DOM once the OUTER finally drops it from `inFlightRef`, and the
          // self-heal in `reconcile` may judge it then (see `stalePages` — an in-flight page is
          // deliberately exempt).
          // Hand back everything this job allocated but never put on screen. On the happy path
          // `orphan` is already null (the DOM owns the canvas) and the page keeps its decoded
          // images for the next render; on a failure BOTH are ours to free, and freeing them is
          // what keeps a document of unrenderable pages from being an out-of-memory crash.
          discardCanvas(orphan);
          orphan = null;
          if (failed) {
            try {
              pg?.cleanup(); // ~35MB of decoded page image, for a page that drew nothing
            } catch {
              /* best effort — a page we cannot reach is a page we cannot leak */
            }
          }
          pg = null;
        }
      } finally {
        // The release no guard above can skip — see the note where this try opens.
        inFlightRef.current.delete(n);
        /**
         * AND IF IT DREW NOTHING, ASK FOR ANOTHER PASS.
         *
         * Every guard in this job can end it without pixels — a superseded wrapper, a claim
         * released while it waited, a gesture, a superseded decode. Each is correct alone, and
         * each was written assuming the reader would come back round, because `reconcile`
         * re-derives the whole window and re-requests whatever is missing. But `reconcile` is
         * driven by SCROLL: at rest there is no next pass, so a job that quietly gave up leaves
         * its page blank until the reader moves — on the last page of a score, until they turn
         * back; after a re-decode, for every page at once, so the recovery drew nothing at all.
         *
         * Bounded per page so this can never become a spin (see `MAX_BLANK_RETRIES`).
         */
        const drewNothing =
          !paintedRef.current.has(n) &&
          !renderedRef.current.has(n) &&
          !renderFailedRef.current.has(n) &&
          wrappersRef.current[n - 1] === wrapper;
        if (drewNothing) {
          const tries = (retryRef.current.get(n) ?? 0) + 1;
          retryRef.current.set(n, tries);
          if (tries <= MAX_BLANK_RETRIES) nudgeReconcile();
        } else {
          retryRef.current.delete(n);
        }
      }
    });
  };

  /** Stop the background walk — whether it is running or still waiting to start (see
   *  `startPrerender`). Idempotent; safe to call from any teardown. */
  const stopPrerender = (): void => {
    if (prerenderStartRef.current) {
      window.clearTimeout(prerenderStartRef.current);
      prerenderStartRef.current = 0;
    }
    if (prerenderRef.current) prerenderRef.current.stop = true;
    prerenderRef.current = null;
  };

  /**
   * Wait until the reader is doing nothing that a page render would spoil.
   *
   * The whole pass is a background nicety, so it never competes: not while a swipe is moving
   * (a rasterisation mid-scroll is the stutter `reconcile` refuses to cause), not during a
   * pinch, not while the live window still has a render in flight (the page under the eye is
   * always worth more than a page nobody has reached), and not while the app is in the
   * background — where the work would be half-done at best and is exactly the memory pressure
   * that gets a suspended app killed.
   */
  const prerenderQuiet = (token: { stop: boolean }): Promise<void> =>
    new Promise<void>((resolve) => {
      const tick = (): void => {
        if (token.stop) {
          resolve();
          return;
        }
        const busy =
          scrollingRef.current ||
          gestureActiveRef.current ||
          inFlightRef.current.size > 0 ||
          document.hidden;
        if (!busy) {
          resolve();
          return;
        }
        window.setTimeout(tick, PRERENDER_POLL_MS);
      };
      tick();
    });

  /**
   * Rasterise ONE page straight to the disk store, touching neither the DOM nor the memory
   * cache.
   *
   * The two omissions are the point. Nothing is attached, so the pass cannot disturb what is on
   * screen or spend a frame of layout; and nothing enters `rasterRef`, so a 200-page walk
   * cannot evict the pages under the reader's eye out of an LRU that only holds 64 (nor attach
   * 200 `<img>`s, which is what "keep every page in memory" would really mean — see
   * `imgAttachTargets`). Disk is the complete copy of the document; memory stays the hot set
   * over it.
   *
   * Sized exactly like `renderPage`, including the `MAX_CANVAS_PX` back-off, so the pixels it
   * banks are the pixels the live path would have drawn — a restored page is indistinguishable
   * from a freshly rendered one. Goes through `queue(n, …)` and registers its task in
   * `tasksRef`, so it can never run alongside the live render of the same page and any gesture
   * cancels it mid-flight (`cancelRenders`).
   */
  const prerenderPage = (n: number, token: { stop: boolean }): Promise<PrerenderResult> =>
    new Promise<PrerenderResult>((resolve) => {
      queue(srcOf(n), async () => {
        const at = diskRef.current;
        const doc = docRef.current;
        const wrapper = wrappersRef.current[n - 1];
        // Anything that means "not now" — the walk re-derives what is left on its next turn.
        if (token.stop || !at || !doc || !wrapper) {
          resolve("not-now");
          return;
        }
        // Someone else owns this page's pixels: the live renderer is drawing it (its own idle
        // encode will cache it), or it is cached already.
        if (renderedRef.current.has(n) || inFlightRef.current.has(n)) {
          resolve("not-now");
          return;
        }
        // And nothing at all while the live window is still drawing. `prerenderQuiet` already
        // waited for that, but a job can sit on its page's chain for a while before reaching
        // the head, and by then the reader may have settled somewhere new and started three
        // fresh renders. This walk's canvas is ~20MB and sits OUTSIDE `LIVE_CANVAS_BUDGET_PX`;
        // re-checking here keeps it from stacking on top of a full live window.
        if (inFlightRef.current.size > 0) {
          resolve("not-now");
          return;
        }
        if (rasterRef.current.has(n) || diskPagesRef.current.has(n)) {
          resolve("stored");
          return;
        }
        let canvas: HTMLCanvasElement | null = null;
        let pg: Awaited<ReturnType<PdfDoc["getPage"]>> | null = null;
        try {
          const cssW = Number(wrapper.dataset.cssw) || slotWRef.current;
          const dpr = dprRef.current;
          // Deadlined like the live path: the walk is strictly one page at a time, so one
          // await that never settles ends the whole background pass for the session.
          const view = viewOf(n);
          pg = await withDeadline(doc.getPage(view.src), RENDER_DEADLINE_MS, `walk getPage(${n})`);
          if (token.stop) {
            resolve("not-now");
            return;
          }
          // Same clean-slate requirement as the live path: pdf.js's decoded image objects do
          // not survive a previous render, and a page drawn without this comes out white.
          pg.cleanup();
          const base = pg.getViewport({ scale: 1 });
          const scale = cropFitScale(base.width, base.height, view.crop, cssW * dpr, MAX_CANVAS_PX);
          const cut = cropRenderBox(base.width, base.height, view.crop, scale);
          const vp = pg.getViewport({ scale, offsetX: cut.offsetX, offsetY: cut.offsetY });
          canvas = document.createElement("canvas");
          canvas.width = cut.width;
          canvas.height = cut.height;
          const ctx = canvas.getContext("2d");
          if (!ctx) throw new Error("no 2d context");
          const task = pg.render({ canvas, canvasContext: ctx, viewport: vp });
          tasksRef.current.set(n, task);
          await withDeadline(task.promise, RENDER_DEADLINE_MS, `walk render(${n})`, () =>
            task.cancel(),
          );
          if (token.stop || diskRef.current !== at) {
            resolve("not-now");
            return;
          }
          // THE RENDER RESOLVED — WHICH IS NOT THE SAME AS THE PAGE HAVING BEEN DRAWN.
          // pdf.js resolves a page whose images never became ready exactly like one it drew in
          // full, having painted nothing but the background (see `pageInk`). Banking that is
          // what makes a page blank FOR EVER: a white JPEG is a valid JPEG, so the store keeps
          // reporting the page as cached and the reader keeps preferring the white copy over
          // the PDF that could still draw it — on this open and on every open after it. Treat
          // it as unstorable: the walk moves on, and the page renders live when someone turns
          // to it.
          if (!canvasHasInk(canvas)) {
            console.warn(`[PdfReader] page ${n} rendered blank — not banking it`);
            resolve("failed");
            return;
          }
          const blob = await new Promise<Blob | null>((done) =>
            canvas!.toBlob((b) => done(b), "image/jpeg", 0.92),
          );
          if (!blob) {
            resolve("failed"); // the encoder refused these pixels; it will refuse them again
            return;
          }
          if (diskRef.current !== at) {
            resolve("not-now");
            return;
          }
          const ok = await writePage(at.docId, at.key, n, blob);
          if (ok && diskRef.current === at) diskPagesRef.current.add(n);
          resolve(ok ? "stored" : "failed");
        } catch (e) {
          // A gesture cancelled this render — the ordinary way the pass is interrupted, and not
          // a failure: the walk comes back to the page once the reader is still again. Anything
          // else is a page that will not rasterise, and asking again would spin the walk on it.
          resolve(e instanceof Error && e.name === "RenderingCancelledException" ? "not-now" : "failed");
        } finally {
          tasksRef.current.delete(n);
          // The full-page surface is ~20MB and iOS keeps a detached canvas charged until a GC
          // that may arrive after the jetsam killer, so hand it back NOW (see `discardCanvas`),
          // and hand pdf.js its decoded page image (~35MB) back with it. This is what makes
          // walking a 200-page document cost one page of memory rather than the document's.
          // Safe here, unlike at a bare call site: this IS the page's queue slot, so no render
          // of the same page can be in flight to be blanked by it.
          discardCanvas(canvas);
          try {
            pg?.cleanup();
          } catch {
            /* best effort — a page we cannot reach is a page we cannot leak */
          }
        }
      });
    });

  /**
   * RENDER THE WHOLE DOCUMENT, in the background.
   *
   * The reader used to rasterise a page only when it entered the live window, so a scan opened
   * at page 1 had never so much as looked at page 2: every first turn to a page cost a
   * multi-hundred-millisecond pdf.js decode, and the pages after the one you were on simply did
   * not exist yet. This pass walks the rest of the document while the reader sits still and
   * banks each page in the disk store, so the FIRST turn to any page is already as fast as the
   * second — and stays that way in every later session, because the store outlives the process.
   *
   * Strictly one page at a time. `queue` only serialises per PAGE, so a loop that fired every
   * page at once would start N concurrent cold JPEG2000 decodes; sequential is also what keeps
   * the transient cost at one canvas rather than the document's worth.
   *
   * The order is re-derived from the reader's CURRENT page on every turn of the loop, so the
   * walk follows the reader: jump to page 300 and the pass starts filling in around page 300
   * rather than plodding on from page 4.
   *
   * AND IT WAITS A BEAT BEFORE IT STARTS, which is not politeness — it is what stops the
   * document being banked TWICE. These pixels are keyed by the layout they were drawn at
   * (`layoutSignature`: the host box, the axis, the dpr, the pages per screen), so any change to
   * the host box is a different key and a whole second copy to render and write. A host box that
   * changes shortly AFTER the reader opens is exactly what a native shell does — a status bar
   * hidden from an effect, a safe-area inset settling, a keyboard resizing the web view — and
   * the walk, started immediately, spends that window banking a layout the reader is about to
   * stop using. Measured on a 12-page scan: a 20px change eight seconds in produced two full
   * copies in the index. On a 200-page scan that is the whole document rendered twice, on every
   * open — and with only `KEEP_LAYOUTS_PER_DOC` layouts kept, a third signature evicts the first,
   * so the score never finishes caching at all.
   *
   * Waiting costs a second of background work and nothing else: the pages ON SCREEN are drawn by
   * the live path, which is not delayed. Any rebuild inside the window cancels the pending start
   * (the build effect's cleanup calls `stopPrerender`) and the fresh build schedules its own.
   */
  const startPrerender = (): void => {
    stopPrerender();
    // Wrapped rather than passed by reference: `beginPrerender` is declared just below, and a
    // bare reference would be read at call time rather than at fire time.
    prerenderStartRef.current = window.setTimeout(() => beginPrerender(), PRERENDER_START_DELAY_MS);
  };

  const beginPrerender = (): void => {
    prerenderStartRef.current = 0;
    const token = { stop: false };
    prerenderRef.current = token;
    void (async () => {
      while (!token.stop) {
        const total = wrappersRef.current.length;
        if (!total || !docRef.current || !diskRef.current) return;
        const next = prerenderOrder(
          currentPage(),
          total,
          // "Already someone's job" rather than strictly "already cached". A page the live
          // window has CLAIMED is being drawn for the screen and caches itself on the way out
          // (the idle encode, then `cacheRasterThenDiscard` on release) — asking the walk to
          // render it too would rasterise the same page twice, and because the claim outlives
          // the render, the walk would otherwise hand back that same page on every turn of the
          // loop for as long as the reader sat on it.
          (n) =>
            renderedRef.current.has(n) ||
            rasterRef.current.has(n) ||
            diskPagesRef.current.has(n) ||
            prerenderFailedRef.current.has(n),
        )[0];
        if (next === undefined) {
          /**
           * Nothing the walk may render RIGHT NOW — two very different situations.
           *
           * The document is complete: every page is cached (or was tried and could not be), so
           * the walk is finished and ends. Or the only pages left are ones the live window is
           * holding: those come back into reach the moment the reader turns away from them, so
           * the walk waits rather than ending — ending would leave a document one page short
           * for the whole session, and it is precisely the page the reader opened on.
           */
          const cached = (n: number): boolean =>
            rasterRef.current.has(n) ||
            diskPagesRef.current.has(n) ||
            prerenderFailedRef.current.has(n);
          let outstanding = 0;
          for (let n = 1; n <= total; n++) if (!cached(n)) outstanding++;
          if (outstanding === 0) return;
          await new Promise<void>((wake) => window.setTimeout(wake, PRERENDER_POLL_MS));
          continue;
        }
        await prerenderQuiet(token);
        if (token.stop) return;
        const outcome = await prerenderPage(next, token);
        if (token.stop) return;
        // Only a page that was actually TRIED and could not be kept is retired. "not-now" (a
        // gesture cancelled the render, the live path owns the page) leaves it in the walk, and
        // `prerenderQuiet` makes the retry wait for the reader to be still again — otherwise a
        // reader who turns pages steadily would slowly retire the document.
        if (outcome === "failed") prerenderFailedRef.current.add(next);
        // Hand the main thread back between pages, always — this is background work.
        await new Promise<void>((wake) => idle(wake));
      }
    })();
  };

  /**
   * FALLBACK ONLY — swap a page's full-resolution canvas for a small copy of what it was
   * showing. The normal demotion path is the persistent full-res img (see demoteToRaster);
   * this runs only while the page's JPEG does not exist yet (encode pending, or failed), and
   * the next settled reconcile upgrades the placeholder to the img the moment it does.
   *
   * A fitted page is ~20MB of backing store, so they cannot all stay resident — but a
   * page must NEVER go blank. At a third scale it costs a tenth of the memory and
   * holds the page's place until the cached pixels take over. If the copy fails
   * for any reason we keep the full canvas: spending memory beats showing nothing.
   *
   * IDEMPOTENT: a canvas this produced is TAGGED (`dataset.ph`), and shrinking one again is a
   * no-op. The reconcile sweep calls this on every page holding pixels outside the live set on
   * every pass, so without the tag a page parked off-window would lose 70% of its remaining
   * resolution per scroll — a placeholder ground down to a single pixel within a dozen passes.
   */
  /**
   * Keep a page's finished pixels as a JPEG, then release the canvas.
   *
   * THIS IS WHY A REVISITED PAGE WAS ALWAYS LOW-RESOLUTION. The render path caches the raster on
   * an IDLE callback, but demotion zeroes the full canvas the instant a page leaves the window —
   * so the idle encode arrived to a 0x0 canvas, correctly bailed, and the page was never cached
   * at all. Every return then needed a fresh multi-hundred-ms pdf.js decode, and what you looked
   * at meanwhile was the cheap placeholder (or nothing). The eager zeroing that fixed the
   * out-of-memory crash had quietly disabled the cache that made paging back instant.
   *
   * So demotion is the LAST chance to keep these pixels, and it takes it: encode first, discard in
   * the callback. The canvas outlives the demotion by the length of one encode instead of being
   * freed synchronously — one page's worth of backing store, briefly, against never re-decoding
   * that page again this session.
   */
  const cacheRasterThenDiscard = (n: number, full: HTMLCanvasElement): void => {
    if (rasterRef.current.has(n) || full.width === 0) {
      discardCanvas(full); // already cached (or already gone) — nothing to save
      return;
    }
    // A page that rendered WHITE must never become its own cached copy (see `pageInk`). This is
    // the last of the three places pixels can be banked, and the easiest to overlook: it fires
    // when a page leaves the window, long after — and far from — the render that failed. Losing
    // the entry costs one re-decode on the way back, which is the honest price for a page nobody
    // has successfully drawn yet.
    if (!canvasHasInk(full)) {
      console.warn(`[PdfReader] page ${n} is blank — not caching it on demotion`);
      discardCanvas(full);
      return;
    }
    try {
      full.toBlob(
        (blob) => {
          // Store only — never attach the img from here. This callback can land mid-scroll or
          // mid-pinch, and 100% of DOM mutations stay on the guarded reconcile path; the next
          // settled pass upgrades the placeholder to the img (`sweepAction`'s "demote-to-img").
          if (blob) putRaster(n, blob);
          discardCanvas(full);
        },
        "image/jpeg",
        0.92,
      );
    } catch {
      discardCanvas(full); // an encode we cannot do must never cost us the release
    }
  };

  const shrinkToPlaceholder = (n: number): void => {
    const canvasHost = canvasHostsRef.current[n - 1];
    const full = canvasHost?.querySelector("canvas");
    if (!canvasHost || !full) return;
    if ((full as HTMLCanvasElement).dataset.ph === "1") return; // already a placeholder
    const small = document.createElement("canvas");
    small.width = Math.max(1, Math.round(full.width * PLACEHOLDER_SCALE));
    small.height = Math.max(1, Math.round(full.height * PLACEHOLDER_SCALE));
    small.dataset.ph = "1";
    Object.assign(small.style, { width: "100%", height: "100%", display: "block" });
    try {
      const sctx = small.getContext("2d");
      if (!sctx) return;
      sctx.drawImage(full, 0, 0, small.width, small.height);
      canvasHost.replaceChildren(small);
      paintedRef.current.add(n); // still holds pixels, just cheap ones — see the reconcile sweep
      // Save this page's pixels BEFORE letting the canvas go — see `cacheRasterThenDiscard`.
      // The backing store still MUST be released (leaving it to GC is what let five zoom cycles
      // accumulate hundreds of MB of invisible, still-charged canvases), just a beat later.
      cacheRasterThenDiscard(n, full as HTMLCanvasElement);
    } catch {
      /* keep the full canvas rather than risk emptying the page */
    }
  };

  /**
   * Put a page's cached pixels on the page as a PERSISTENT full-resolution `<img>`.
   *
   * THIS is what makes a revisited page never blank and never low-res: the img stays in the
   * DOM for as long as its raster stays in the LRU, so swiping back over rendered pages needs
   * zero work at any speed — no restore step, no settle wait, no decode gap. Its decoded
   * buffer is WebKit-managed and PURGEABLE (re-decoded from the blob URL on demand), which is
   * why it may sit outside the canvas pixel budgets without re-opening the jetsam crash the
   * budgets fixed: a canvas backing store is charged against the tab until we free it, an
   * img's decoded pixels are the engine's to drop and bring back.
   *
   * The swap follows the file's two iron rules for DOM work in the scroller:
   *  - Only reconcile-driven calls reach here (settled, gesture-free), and the async
   *    `decode()` completion RE-CHECKS scroll/gesture/wrapper-identity before touching the
   *    DOM — `decode`, like `createImageBitmap`, has no cancel, so the pre-attach check is
   *    the only stop (the `abandoned()` pattern).
   *  - `replaceChildren` into the CANVAS host only, styled byte-identically to the canvas
   *    (100%/100%, block), so an attach can never reflow layout or disturb the mark overlay
   *    in the sibling host.
   *
   * NEAR pages decode BEFORE the swap so an undecoded img can never paint (a white flash
   * where the page was); FAR pages attach immediately — nothing is watching, and holding the
   * outgoing ~20MB canvas through a decode await would defeat the release. `decoding="sync"`
   * covers the far img's first paint: if a flick reaches it before WebKit decoded it, the
   * paint waits a few ms for the decode instead of showing a white gap.
   *
   * An `<img>` also has iOS behaviours a canvas never had — long-press save/share callout,
   * drag, Live Text selection on the scan — all switched off here (and pointer events with
   * them: every gesture handler lives on the container and the overlay, so the pixels stay
   * the inert bystander they have always been).
   */
  const attachRasterImg = (n: number): void => {
    const host = canvasHostsRef.current[n - 1];
    const wrapper = wrappersRef.current[n - 1];
    const blob = rasterRef.current.get(n);
    if (!host || !wrapper || !blob) return;
    if (hostShowsRasterImg(host) || imgPendingRef.current.has(n) || inFlightRef.current.has(n))
      return;
    const img = document.createElement("img");
    img.dataset.raster = "1";
    img.decoding = "sync";
    img.draggable = false;
    img.alt = "";
    Object.assign(img.style, {
      width: "100%",
      height: "100%",
      display: "block",
      pointerEvents: "none",
      userSelect: "none",
    } as CSSProperties);
    // Vendor properties Object.assign can't reach: no save-image callout on long-press, no
    // image drag — behaviours the canvas never offered, so the reader must not grow them.
    img.style.setProperty("-webkit-touch-callout", "none");
    img.style.setProperty("-webkit-user-drag", "none");
    /**
     * These pixels are not pixels. Throw the blob away rather than showing its emptiness.
     *
     * `hostShowsRasterImg` already refuses to call a failed img a display, which stops the sweep
     * enshrining it — but on its own that only bought a re-attach of the SAME dead blob on every
     * pass, because `renderPlan` sees a raster and never offers a fresh render. A cached page
     * image that will not decode is therefore a permanently blank page with a permanently empty
     * filmstrip tile (the tile decodes the same blob), which is the failure this and
     * `forgetDiskPage` share. Dropping it — from memory AND from the store, since the stored
     * copy is where a bad one survives the session — puts the page back on the fresh-render path.
     */
    img.addEventListener("error", () => {
      imgPendingRef.current.delete(n);
      if (rasterRef.current.get(n) !== blob) return; // already replaced; nothing of ours is left
      if (host.contains(img)) host.replaceChildren();
      paintedRef.current.delete(n);
      rasterRef.current.delete(n);
      const entry = entryRef.current;
      // Out of the LRU order too, or the cap would go on counting a page it no longer holds.
      if (entry) entry.rasterOrder = entry.rasterOrder.filter((p) => p !== n);
      dropRasterUrl(n);
      noRasterRef.current.add(n); // once — see `noRasterRef`
      forgetDiskPage(n); // …which also nudges the planner
    });
    img.src = rasterUrl(n, blob);
    const swap = (): void => {
      imgPendingRef.current.delete(n);
      // Mirror `abandoned()`: the decode resolved into whatever the reader is doing NOW, and
      // every one of these facts may have changed while it ran. Skipping is always safe — the
      // attach is declarative (re-issued by every reconcile) so a skipped swap converges.
      if (wrappersRef.current[n - 1] !== wrapper) return; // superseded layout
      if (scrollingRef.current || gestureActiveRef.current) return; // never mutate mid-gesture
      if (inFlightRef.current.has(n)) return; // a fresh render owns this host now
      if (hostShowsRasterImg(host)) return; // another pass beat us to it
      if (!rasterRef.current.has(n)) return; // raster LRU-evicted while decoding
      const outgoing = host.querySelector("canvas");
      host.replaceChildren(img);
      // The canvas the img replaces — a demoted full render or the low-res placeholder — is
      // detached and unreachable; free its backing store now (see `discardCanvas`).
      discardCanvas(outgoing as HTMLCanvasElement | null);
      paintedRef.current.add(n); // this host holds pixels — see the reconcile sweep
    };
    if (isNear(n, currentPage(), KEEP_WINDOW)) {
      imgPendingRef.current.add(n);
      // Rejection is NOT failure: iOS can reject decode() spuriously under memory pressure,
      // and the img still loads and paints fine — so attach either way (`decoding="sync"`
      // keeps even that paint gapless).
      img.decode().then(swap, swap);
    } else {
      swap();
    }
  };

  /**
   * What happens to a page's full canvas when it leaves the live window.
   *
   * With a cached raster: the persistent full-res img takes over — the page looks IDENTICAL
   * (the very pixels the canvas held, as the JPEG both paths already showed on every revisit)
   * and costs no unpurgeable memory. Without one (the encode is still pending, or failed):
   * the old low-res placeholder path, whose encode-then-discard caches the pixels so the next
   * settled reconcile upgrades the placeholder to the img (`sweepAction`'s "demote-to-img").
   */
  const demoteToRaster = (n: number): void => {
    const host = canvasHostsRef.current[n - 1];
    if (!host || hostShowsRasterImg(host)) return;
    if (rasterRef.current.has(n)) {
      attachRasterImg(n);
      return;
    }
    shrinkToPlaceholder(n);
  };

  /** Drop canvases for pages far from the current one, so memory stays bounded. */
  /** Give up a page's full canvas, leaving its raster img (or placeholder) in place. */
  const release = (n: number): void => {
    // Stop an in-flight render BEFORE removing its canvas, so it can't come back and
    // re-render this page alongside a later one (see tasksRef). cleanup() is NOT called
    // here: it is asynchronous, so it could land inside a later render and blank it.
    // renderPage does it, in order, immediately before drawing.
    tasksRef.current.get(n)?.cancel();
    tasksRef.current.delete(n);
    // Dropping the claim is ALSO how a render that is past cancelling — awaiting `getPage`,
    // which is not in `tasksRef` — is told to throw its canvas away
    // instead of attaching it. See `abandoned()` in renderPage.
    renderedRef.current.delete(n);
    demoteToRaster(n);
    /**
     * Hand pdf.js's decoded page image back too — the LARGEST single term in the budget.
     *
     * A `PDFPageProxy` retains the full-resolution decoded scan in `objs` after a render, and a
     * 15-page document paged end-to-end therefore accumulated every page it had ever shown:
     * ~35MB each, hundreds of MB, for the life of the session. Releasing a page's canvas while
     * leaving its decode pinned only frees the smaller half.
     *
     * The comment this replaces was right about the hazard and wrong about the remedy: cleanup()
     * IS asynchronous and CAN land inside a later render and blank the page — which is precisely
     * why it goes through `queue`, the per-page chain that exists to serialise exactly this. On
     * the chain it cannot interleave with a render of the same page; it runs after whatever is in
     * flight has unwound and before the next render starts (which calls cleanup() itself anyway,
     * making a double call harmless). Cross-page interleaving is fine: pdf.js state is per-page.
     */
    const doc = docRef.current;
    if (!doc) return;
    queue(srcOf(n), async () => {
      // Re-check: the doc may have been closed while this waited its turn on the chain.
      if (docRef.current !== doc) return;
      try {
        // DEADLINED, and this one is not housekeeping paranoia — it is the await that wedged
        // the reader. It sits on the page's shared `queue` chain, so on a document whose worker
        // has died it never settles and every later job for that page queues behind it FOR
        // EVER: the page is marked in flight at request time, its render never even starts, and
        // `renderPlan` answers "skip" from then on.
        const stale = await withDeadline(
          doc.getPage(srcOf(n)),
          RENDER_DEADLINE_MS,
          `cleanup getPage(${n})`,
        );
        stale.cleanup();
      } catch {
        /* best-effort — a page we cannot reach is a page we cannot leak */
      }
    });
  };

  /**
   * Abandon every in-flight rasterisation because a pinch just started (Bug B).
   *
   * The request-time guards in `reconcile`/`renderPage` only stop work that has not BEGUN. A
   * swipe queues up to KEEP_WINDOW pages, each chained on its own key so they run CONCURRENTLY,
   * and a cold JPEG2000 scan takes ~0.5-1s each — so at the moment two fingers land there can be
   * five pdf.js renders painting the main thread, and nothing used to stop them. They then block
   * every frame of the pinch, which IS the stall the guards were added to prevent.
   *
   * Cancelling is safe and self-repairing: pdf.js rejects the task with
   * RenderingCancelledException, the job's catch drops the page from `renderedRef`, and the
   * single gesture-end reconcile re-requests whatever is still on screen. The page keeps its
   * placeholder meanwhile — the same state a scrolled-away page sits in.
   */
  const cancelRenders = (): void => {
    tasksRef.current.forEach((t) => t.cancel());
    tasksRef.current.clear();
  };

  /**
   * Make the rendered set match where the reader is, in one idempotent pass.
   *
   * This replaces an IntersectionObserver, and the difference is the whole point. An
   * observer is EDGE-triggered: it reports a page only when its visibility CHANGES. So
   * a render request dropped for any reason was never re-issued — and because the
   * read-ahead margin left nearby pages permanently "intersecting", no further event
   * ever came for them. Those pages stayed blank, or stuck at their placeholder, for
   * good. Declaring "these pages should be sharp" instead can be run as often as we
   * like and converges from any state, however it was reached.
   */
  const reconcile = (): void => {
    const total = wrappersRef.current.length;
    if (!total) return;
    // Do NOTHING to the DOM while a swipe is moving. Swapping a page's canvas inside a
    // scroll-snap container makes Safari re-evaluate snapping mid-gesture, which drags
    // the scroller back to the current snap point — scrolling forward agreed with the
    // pull, scrolling back fought it and felt locked. The settle pass (90ms after the
    // last scroll event) does all the work instead, and reconcile is idempotent so
    // nothing is lost by sitting this one out.
    if (scrollingRef.current) return;
    // And NOTHING while a pinch/zoomed-pan is in flight: a pdf.js render mid-pinch is a
    // multi-ms main-thread block that stalls the gesture (Bug B). One reconcile runs when the
    // gesture ends — see endSurfacePointer / overlayNavUp.
    if (gestureActiveRef.current) return;
    const cur = currentPage();
    /**
     * SELF-HEAL, before any decision is taken on the strength of `renderedRef`.
     *
     * Drop every claim the DOM does not back. This is what guarantees a cancelled render is
     * always retried: a pinch cancels page 5 mid-flight, page 5 keeps its (now false) claim, and
     * `renderPage` would refuse it for ever — the reported blank page. Re-deriving from the DOM
     * means the claim cannot outlive the pixels, whatever path lost them, including paths added
     * later that forget to un-claim. It is cheap (a querySelector per claimed page, at most the
     * budget's worth) and it runs on the pass that follows every gesture end and every scroll end.
     *
     * Pages still in flight are exempt — un-claiming one starts a second concurrent render of the
     * same page, which pdf.js paints WHITE. See `stalePages`.
     */
    for (const n of stalePages(renderedRef.current, inFlightRef.current, (p) =>
      hostHasLiveCanvas(canvasHostsRef.current[p - 1]),
    )) {
      renderedRef.current.delete(n);
    }
    /**
     * The pages that should hold a live canvas now: the window we WANT, cut to what the memory
     * budget can AFFORD (pure, unit-tested — see `budgetedPages` / `LIVE_CANVAS_BUDGET_PX`).
     *
     * This cut is the crash fix. `KEEP_WINDOW = 2` asks for five live canvases, and on a 13-inch
     * iPad five ~20MB canvases is ~100MB of backing store held permanently — before pdf.js's
     * decodes, the raster cache, or a single orphan. The budget trims that to three there and
     * leaves it at five on a phone, where the pages are small enough to afford. Everything
     * currently rendered but outside the affordable set is released to its placeholder (never to
     * nothing); iterate a COPY since release() mutates the set.
     */
    const want = budgetedPages(cur, total, KEEP_WINDOW, canvasPxRef.current, LIVE_CANVAS_BUDGET_PX);
    const wantSet = new Set(want);
    for (const n of [...renderedRef.current]) if (!wantSet.has(n)) release(n);
    /**
     * THE SWEEP: bound the pages that hold pixels but hold no CLAIM.
     *
     * The loop above can only reach pages in `renderedRef`, and two large terms are never in it:
     *
     *  - PLACEHOLDERS, which is every page ever released, i.e. every page ever visited. One is
     *    ~9% of a full canvas (~1.84MB on a 13-inch iPad) and nothing removed them, so a
     *    200-page scan paged end to end left ~368MB of invisible backing store — six times the
     *    live budget, and the only resident term with no bound at all.
     *  - STRAY FULL CANVASES, from a render that attached after its claim was released. The
     *    `abandoned()` check in renderPage is what stops those being created; this is the
     *    backstop, because a canvas nothing tracks is a canvas nothing can free, and the whole
     *    point of the budget is that it holds however the DOM got into its current state.
     *
     * `paintedRef` is the reader's own record of which hosts hold pixels — an over-set is
     * harmless (verified against the DOM below and pruned), an under-set would leak, and every
     * one of the three sites that attaches a canvas records itself here. Iterating it rather
     * than all `total` pages keeps this O(resident), not O(document).
     */
    const keepPlaceholders = new Set(
      budgetedPages(
        cur,
        total,
        PLACEHOLDER_WINDOW,
        placeholderPx(canvasPxRef.current),
        PLACEHOLDER_BUDGET_PX,
      ),
    );
    for (const n of [...paintedRef.current]) {
      const host = canvasHostsRef.current[n - 1];
      // "canvas, img": a host showing the persistent raster img HOLDS PIXELS and must stay
      // tracked — pruning it here would hide it from the sweep for good, and the one img state
      // that needs tearing down (raster LRU-evicted underneath it) would never be reached.
      if (!host || !host.querySelector("canvas, img")) {
        paintedRef.current.delete(n); // the DOM disagrees — it holds nothing, so neither do we
        continue;
      }
      const action = sweepAction(n, hostStateOf(host), wantSet, keepPlaceholders, rasterRef.current.has(n));
      if (action === "keep-full" || action === "keep-img") continue;
      if (action === "demote-to-img" || action === "placeholder") {
        // With a raster: the full-res img takes over from whatever canvas is on the page (a
        // demoted or stray full render, the low-res placeholder). Without: the placeholder
        // fallback, whose demotion-time encode feeds the upgrade on the next pass.
        demoteToRaster(n);
        continue;
      }
      // Evict: no raster (too far to be worth even a fallback placeholder), or an img whose
      // raster was LRU-evicted underneath it — once WebKit purged its decoded buffer it could
      // never re-decode, so it comes down NOW, on the guarded pass, with its URL.
      discardCanvasesIn(host);
      host.replaceChildren();
      paintedRef.current.delete(n);
      dropRasterUrl(n);
    }
    /**
     * THE NEVER-BLANK PASS: every page with cached pixels shows them, permanently. The sweep
     * above owns hosts that hold something; this covers the ones showing NOTHING — a fresh
     * mount over surviving rasters (tab bounce, reopen), a page far-evicted before its raster
     * existed. Idempotent and cheap (a set lookup per cached page, ≤ the LRU cap), and it is
     * why a fast flick across old pages finds full-res pixels already in the DOM instead of a
     * white gap: by the time the flick starts, there is nothing left to do.
     */
    for (const n of imgAttachTargets(rasterRef.current.keys(), paintedRef.current, inFlightRef.current)) {
      attachRasterImg(n);
    }
    // Read ahead from the disk store, a few pages at a time (see `pumpDiskRestores`). The
    // window is deliberately the placeholder's width, not the live one: a disk read is cheap
    // enough to spend on a page the reader MIGHT reach, and cheap enough that being wrong costs
    // nothing. Wider would only churn the memory LRU, which is what bounds how many `<img>`s
    // the document can have on the page at once.
    pumpDiskRestores();
    for (const n of want) renderPage(n);
  };

  /**
   * The page number, taken from how far the reader has scrolled.
   *
   * Each screenful is exactly one scroll "step", so the current screen is the offset
   * divided by that step — rounded, so the number flips when a page is more than half
   * way across rather than the instant its edge appears. Sideways that is the first
   * page of the spread, which is what a reader means by "the page I'm on".
   */
  useEffect(() => {
    const host = hostRef.current;
    if (!host || numPages === 0) return;
    let frame = 0;
    let settle = 0;
    const apply = () => {
      frame = 0;
      // A pinch can nudge the scroll container before scroll-lock engages; do NOT let that scroll
      // event run setPage + reconcile (a render) underneath the gesture (Bug B). The gesture-end
      // reconcile refreshes the page once the pinch is over.
      if (gestureActiveRef.current) return;
      // Mid-rebuild the scroller is empty (or half-built) and reads as page 1 — see
      // `rebuildingRef`. This effect re-runs on the very changes that rebuild (axis, rotation,
      // spread), so its mount-time `apply()` below lands squarely inside that window; taking the
      // page from it would overwrite the place the rebuild is about to restore.
      if (rebuildingRef.current) return;
      const n = Math.min(numPages, currentPage());
      pageRef.current = n;
      setPage((prev) => (prev === n ? prev : n));
      // Re-derive what should be sharp on EVERY scroll. It is cheap when nothing
      // changed (renderPage returns at once for pages already rendered), and it is what
      // guarantees a page can never be left blank or stuck blurry: whatever state the
      // reader ends up in, the next scroll puts it right.
      reconcile();
    };
    // Coalesce a burst of scroll events into one pass per frame, and mark the gesture
    // as in-flight so no heavy work starts underneath it. Once the scroll has been quiet
    // briefly, run one more pass — that is the one allowed to render fresh pages.
    const done = () => {
      if (settle) {
        clearTimeout(settle);
        settle = 0;
      }
      scrollingRef.current = false;
      // The flick settle (if any) has landed, so there is nothing left for a new swipe to finish
      // early. See `settleTargetRef`.
      settleTargetRef.current = null;
      // Motion has fully stopped: this is the one safe moment to re-snap. If a dropped `pointerup`
      // on a hand-driven turn (or a mid-momentum DOM mutation) left the reader parked between two
      // pages with snapping quietly off, put it right — instantly and atomically, see
      // `resnapIfParkedOffGrid`. On an ordinary rest (already on the grid) it only restores
      // snapping. Either way the scroller is at a genuine rest when it returns, so everything
      // below is safe to run in the same pass.
      resnapIfParkedOffGrid();
      // Wake any render job that finished mid-turn and parked its canvas rather than swapping it
      // into the container under a live snap animation (see the wait in `renderPage`). Resolved
      // before `reconcile` so the attaches land as the very next microtasks; parked pages are
      // still in `inFlightRef`, so reconcile's self-heal cannot mistake them for stale claims.
      for (const wake of settleWaitersRef.current.splice(0)) wake();
      reconcile();
      // Re-decide the resting layer promotion here rather than mid-turn — see `syncPromotion`'s
      // scrolling guard. Its own effect fired at the page flip, i.e. mid-scroll, and declined.
      syncPromotion();
      // Release any pass that declined while the turn was live (the thumbnail driver).
      setSettleTick((t) => t + 1);
    };
    /**
     * `scrollend` fires once scrolling AND the snap animation have finished, which is the only
     * moment it is safe to touch the DOM: mutating while the scroller is still settling makes
     * Safari re-snap, which quietly undid a gentle swipe and made it look like the first swipe
     * back never registered. So it stays the FAST path.
     *
     * But it is no longer the ONLY path. The timer used to be armed only where `scrollend` is
     * missing, which made a single dropped event unrecoverable: `scrollingRef` is cleared
     * nowhere else, and `reconcile` returns immediately while it is true — so one missing
     * `scrollend` wedges the reader permanently. Nothing renders again, nothing is released
     * again, and the page you land on stays white for ever. That is the *persistence* in the
     * bug report ("page 5 was blank"), and the reader manufactures the conditions itself: it
     * mutates `scroll-snap-type` mid-scroll on a nav drag, flips snap AND touch-action every
     * time zoom crosses 1×, and issues smooth `scrollTo`s that the next touch interrupts —
     * all things WebKit is known to drop the trailing `scrollend` for.
     *
     * So the timer is now armed UNCONDITIONALLY as a watchdog behind `scrollend`. Whichever
     * arrives first runs `done()`; the other finds its work already done. Cheap, because
     * `done()` is idempotent by construction (clear a flag, run an idempotent reconcile) and
     * `reconcile` returns in microseconds when nothing has changed. The 260ms must outlast a
     * snap animation, not just the finger.
     */
    const hasScrollEnd = "onscrollend" in window;
    const onScroll = () => {
      scrollingRef.current = true;
      if (!frame) frame = requestAnimationFrame(apply);
      if (settle) clearTimeout(settle);
      settle = window.setTimeout(done, 260);
    };
    apply();
    host.addEventListener("scroll", onScroll, { passive: true });
    if (hasScrollEnd) host.addEventListener("scrollend", done);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      if (settle) clearTimeout(settle);
      scrollingRef.current = false;
      // Wake every parked render job (see `settleWaitersRef`): this cleanup runs on rotation,
      // page-count change, axis switch and unmount, and a waiter left behind would block its
      // page's job queue for the life of the session. The woken jobs re-check `abandoned()` and
      // discard against the superseded wrapper.
      for (const wake of settleWaitersRef.current.splice(0)) wake();
      // This effect re-runs on a rotation, a page-count change or an axis switch — all of which
      // invalidate a recorded settle offset. See `settleTargetRef`.
      settleTargetRef.current = null;
      host.removeEventListener("scroll", onScroll);
      if (hasScrollEnd) host.removeEventListener("scrollend", done);
    };
  }, [numPages, horizontal, layoutTick, spreadMode, coverAlone]);

  /**
   * FORENSICS — leave the evidence BEFORE the renderer is killed.
   *
   * WHY THIS EXISTS. "It crashed while I was flipping through the score" is, on iOS, almost never
   * a crash of the app. WKWebView runs the page in a separate WebContent process, and when THAT
   * process runs out of memory the system kills it alone: the app process is untouched, so iOS
   * writes no crash report at all and Xcode/`devicectl` show nothing afterwards. Capacitor
   * catches the death and quietly calls `bridge.reset()` + `webView.reload()`, which from the
   * music stand looks exactly like a crash — the score vanishes, the app boots from the splash,
   * your place is gone — and leaves not one retrievable trace of what the reader was holding.
   *
   * So the marker is written BEFORE the fact, synchronously (a WebContent kill arrives with no
   * warning: no unload, no event, no chance to flush anything async), and read back on the next
   * open. See `readerForensics.ts` for the two storage tiers and how to pull the record off a
   * device.
   */
  const forensicsRef = useRef({ importId, title, numPages });
  forensicsRef.current = { importId, title, numPages };
  const readCrumb = (): ReaderBreadcrumb => ({
    importId: forensicsRef.current.importId,
    title: forensicsRef.current.title,
    page: pageRef.current,
    pages: forensicsRef.current.numPages,
    // The three that actually cost memory: hosts holding pixels, of which some are sharp
    // canvases, plus the JPEGs kept to repaint them. `pagePx` turns them into bytes.
    painted: paintedRef.current.size,
    rendered: renderedRef.current.size,
    rasters: rasterRef.current.size,
    pagePx: canvasPxRef.current,
    perScreen: perScreenRef.current,
    at: Date.now(),
  });
  const [readerCrash, setReaderCrash] = useState<ReaderCrash | null>(null);
  useEffect(() => {
    setReaderCrash(openReaderSession(readCrumb()));
    // Backgrounding is how iOS reclaims an app legitimately, and it always fires before the
    // termination that follows. Recording it is what keeps a routine reclaim from being
    // reported as a crash the next time the reader opens.
    const onVisibility = () => markReaderVisibility(document.visibilityState === "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      closeReaderSession(); // the reader was left on purpose — nothing died here
    };
    // Mount-only: `readCrumb` reads live refs, so the closure never goes stale.
  }, []);
  // One write per SETTLED page turn — `page` only moves when the scroll comes to rest, so this
  // never runs per scroll frame.
  useEffect(() => {
    markReaderCrumb(readCrumb());
  }, [page, numPages]);

  /**
   * Stop the native pan from sliding the page out from under a pinch (Bug B).
   *
   * The pinch handler flips `touch-action: none` on the container at the SECOND pointerdown, but
   * WebKit resolves touch-action when a touch sequence BEGINS: finger 1 landed while the
   * container was still `auto` (pagesStyle's read-mode default), so it has already qualified for
   * a native scroll-snap pan and mutating the property mid-sequence does not retroactively revoke
   * it. The container therefore keeps scrolling under the two fingers while `apply()` — correctly
   * — refuses to run, so the page counter and the render window lag behind where the scroller
   * actually ended up.
   *
   * The fix is the one ScoreView already uses: a NON-PASSIVE touchmove that preventDefaults, which
   * cancels the pan whatever touch-action said when the sequence started. Scoped to
   * `gestureActiveRef` — true only for a pinch or a zoomed one-finger pan, both of which we drive
   * ourselves from pointer events — so the one-finger swipe at fit still gets the native
   * scroll-snap page turn untouched. Registered once for the mount rather than per gesture: the
   * listener must already be attached when the second finger lands.
   */
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const onTouchMove = (e: TouchEvent) => {
      if (!e.cancelable) return;
      if (gestureActiveRef.current) {
        e.preventDefault();
        return;
      }
      // WHILE A TOOL IS ARMED, the Apple Pencil never drives a native scroll or page turn — it is
      // writing, and a swipe that turned the page mid-stroke was the reported bug. On a page
      // overlay the overlay's `touch-action: none` already blocks it, but a pen landing on the
      // bare surface (the grey gap between pages, a page outside the render window) reaches the
      // scroll-snap container with nothing to stop it. A pen touch reports `touchType: "stylus"`
      // (a WebKit extension); cancel its scroll wherever it lands. Only the native gesture is
      // cancelled — the pointer stream still flows, so drawing is unaffected.
      //
      // In READ mode (annotation off) the pen is deliberately left alone: with nothing to write,
      // a Pencil swipe is just a hand holding a pointer, and it turns the page like a finger —
      // per the user's ask. `latestToolRef` is the live tool; this listener mounts once.
      if (latestToolRef.current.tool !== "select") {
        for (let i = 0; i < e.touches.length; i += 1) {
          if ((e.touches[i] as Touch & { touchType?: string }).touchType === "stylus") {
            e.preventDefault();
            return;
          }
        }
      }
    };
    host.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => host.removeEventListener("touchmove", onTouchMove);
  }, []);

  /**
   * Is a layer of the reader's OWN up, one that owns Escape itself?
   *
   * Read through a ref because the keydown listener below is registered once (re-registering
   * it per state change would re-read `document.body.style.overflow` after it had already
   * been locked, and leave the page unscrollable after the reader closed).
   *
   * Escape used to reach that listener from behind every one of these and close the whole
   * reader: the page organizer's unsaved arrangement was thrown away without the save/discard
   * dialog its own Done flow insists on, a text mark being typed took the reader with it, and
   * an export composing in the background had `releaseDoc()` destroy the pdf.js document its
   * `getPage()` calls were still riding. None of those is "close the reader" — they are
   * "back", which each layer answers for itself.
   */
  const layerOpenRef = useRef(false);
  layerOpenRef.current =
    organize || exportSheet || editingName || pendingText !== null || exporting !== null;
  // Android Back: the same rule as Escape. A layer with a claim of its own (the
  // organizer, the export sheet, the crop editor) answers first by depth; one
  // without (a name being edited, a text mark being typed) holds the press here.
  useBackButton(() => {
    if (!layerOpenRef.current) onClose();
  });

  // Esc to close; lock the background scroll while the overlay is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !layerOpenRef.current) onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  /**
   * Keep the reader NAILED to the viewport while a text mark is being typed.
   *
   * The reader is `position: fixed`, so it is pinned to the viewport rather than the document —
   * and WKWebView answers a focused input near the bottom of the screen by scrolling its own view
   * up to reveal it. That carries the whole fixed overlay with it and exposes the Library screen
   * underneath: the "sheet music shifts up and I can see the screen beneath" the user reported.
   *
   * The panel docks under the TOP BAR (`keyboardInset.ts`), so at focus time the field is already
   * nowhere near where the keyboard will land and WebKit has nothing to reveal. The measurement
   * and the pin below are the backstops: the first re-seats the panel on a screen too short to
   * hold it clear, the second undoes a document scroll if the document happens to be scrollable.
   *
   * The visual-viewport listeners below are scoped to `pendingText` — they exist only to place the
   * panel, and would otherwise tick through the whole reading session for a number nothing reads.
   * The scroll pin itself is a lifetime listener gated on a deadline; see it for why.
   */
  useEffect(() => {
    // Undo a keyboard-avoidance scroll the instant it lands. `window.scrollTo` is the one that
    // moves a fixed overlay back; `document.body.scrollTop` is a different (and here inert) axis.
    //
    // Registered for the reader's whole life and gated on a deadline ref rather than added and
    // removed around `pendingText`. The keyboard's DISMISS animation runs for ~¼ second after the
    // panel unmounts, and a shift landing in that window would have had no listener left to undo
    // it — leaving the reader offset with the Library showing through, i.e. the reported symptom
    // at the END of the interaction instead of the start. A lifetime listener also cannot be
    // double-registered by a fast reopen, which an add/remove pair around a timeout could.
    pinToRef.current = window.scrollY;
    const pin = (): void => {
      if (performance.now() > pinUntilRef.current) return;
      if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
    };
    window.addEventListener("scroll", pin, { passive: true });
    return () => {
      window.removeEventListener("scroll", pin);
      // Closing the READER while the field is still up (the ✕ sits under the panel) tears this
      // listener down before iOS has finished
      // dismissing the keyboard — and React runs cleanups in declaration order, so the grace
      // period the `pendingText` effect sets below would arrive too late to be honoured by
      // anything. One last correction here is what actually closes that window.
      if (pinUntilRef.current > 0 && window.scrollY !== pinToRef.current) {
        window.scrollTo(0, pinToRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!pendingText) {
      setTextTop(TEXT_PANEL_TOP_PX);
      return;
    }
    const vv = window.visualViewport ?? null;
    const measure = (): void => setTextTop(textPanelTop(vv, window.innerHeight));
    const onViewportChange = (): void => {
      measure();
      if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
    };
    pinUntilRef.current = Infinity; // pin for as long as the field is up
    measure();
    if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
    vv?.addEventListener("resize", onViewportChange);
    vv?.addEventListener("scroll", onViewportChange);
    return () => {
      vv?.removeEventListener("resize", onViewportChange);
      vv?.removeEventListener("scroll", onViewportChange);
      // Keep pinning across the keyboard's dismissal, then stop.
      pinUntilRef.current = performance.now() + KEYBOARD_DISMISS_MS;
      if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
      // Back to the resting offset, so a reopened panel starts where it always starts.
      setTextTop(TEXT_PANEL_TOP_PX);
    };
  }, [pendingText]);

  /**
   * Keep the visible slice of the strip supplied with thumbnails.
   *
   * Only what is on screen (plus a little overscan) is ever requested — a 200-page IMSLP scan
   * rendered eagerly is the jetsam kill this reader already has a memory budget to prevent. The
   * pages are asked for nearest-first so the tiles under the user's eye fill in before the ones
   * at the edges, and generation is capped per pass so a fast scrub cannot queue hundreds of jobs
   * ahead of the reader's own renders.
   */
  useEffect(() => {
    if (!chrome || numPages === 0 || pageGeom.length === 0) return;
    // Never START thumbnail work mid-turn. This effect is keyed on `page`, which flips at the
    // MIDDLE of a turn — so with the strip up, a cold tile meant a full-resolution decode (or a
    // pdf.js render) landing as a multi-hundred-ms main-thread block at the exact seam of the
    // snap animation. That is the stall that lets the 260ms watchdog fire mid-motion and starves
    // the settle into a crawl. A declined pass is not lost: `done()` bumps `settleTick`, so it
    // re-runs the moment the reader is at rest.
    if (scrollingRef.current) return;
    const strip = stripRef.current;
    if (!strip) return;
    const range = visibleThumbRange(
      stripScrollRef.current,
      strip.clientWidth,
      thumbTilePx(pageGeom[0]),
      numPages,
    );
    const want = thumbsToRender(
      range,
      thumbCacheRef.current.keys(),
      thumbPendingRef.current,
      page,
      // A page the reader is holding can only be thumbnailed from its cached JPEG — see
      // `blocked` in `thumbsToRender`, and `renderThumbBitmap`, which refuses to rasterise a
      // page that is claimed or in flight. Asking anyway is what left the strip empty.
      (n) =>
        !rasterRef.current.has(n) &&
        (renderedRef.current.has(n) || inFlightRef.current.has(n)),
    );
    // Cap TOTAL jobs in flight, not new starts per pass — that distinction is what crashed the
    // reader. `want` already excludes what is pending, so slicing it alone let each pass start
    // THUMB_CONCURRENCY *more* on top of whatever was still running. The current-tile auto-scroll
    // fires a scroll event almost every frame, and each fire re-ran this effect, so a single page
    // turn stacked dozens of concurrent full-resolution decodes and the tab was jetsam-killed.
    // Subtracting what is already running is what holds the real ceiling.
    const slots = THUMB_CONCURRENCY - thumbPendingRef.current.size;
    for (const n of want.slice(0, Math.max(0, slots))) void makeThumb(n);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chrome, page, numPages, pageGeom, thumbTick, stripTick, settleTick]);

  /** Keep the current page's tile in view as the reader turns pages. */
  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !chrome || pageGeom.length === 0) return;
    const tile = thumbTilePx(pageGeom[0]);
    const left = (page - 1) * tile - strip.clientWidth / 2 + tile / 2;
    strip.scrollTo({ left: Math.max(0, left), behavior: "smooth" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, chrome]);

  /**
   * Auto-hide the chrome a few seconds after it appears, so the top bar and filmstrip get out of
   * the way of the music on their own — the way a video player's controls do.
   *
   * It stands down entirely while the reader is MID-TASK: tools out, a tool armed, the text field
   * open, or the settings popover open. In those states the chrome is what the user is working
   * with, and yanking it away on a timer would be hostile. The timer re-arms on real activity —
   * turning a page, scrubbing the strip, changing a bookmark — so it only fires after the reader
   * has actually been left alone, not a fixed three seconds after the last tap.
   */
  useEffect(() => {
    if (!chrome) return;
    // The transient popovers pin the chrome open — the settings sheet hangs off the top bar, the
    // text field needs it. So does a FINGER-ONLY drawing session: there the finger IS the pen
    // (`fingerDrawLock`), so it cannot also tap to bring the bars back, and auto-hiding would
    // strand the user with no visible close button. With a Pencil the finger is the navigator and
    // a tap toggles the bars (see `overlayNavUp`), so annotation there hides them freely.
    if (settingsOpen || recordingsOpen || pendingText || editingName || fingerDrawLock(drawing, penMode))
      return;
    const t = window.setTimeout(() => setChrome(false), CHROME_AUTOHIDE_MS);
    return () => window.clearTimeout(t);
    // `penMode` is in the list because it is half of the bail condition and the palette can flip
    // it while a timer is already armed. Turning "Draw with finger" on mid-countdown made the
    // finger the writer without cancelling the pending hide, and the trap closes behind it: with
    // the finger drawing, neither recovery tap works (both are gated on the same predicate), so
    // the top bar, its ✕ and the filmstrip stay gone until the tool is disarmed from the dock.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chrome, toolsOpen, settingsOpen, recordingsOpen, editingName, pendingText, drawing, penMode, page, stripTick, bookmarks]);

  // Performance mode hides the chrome and keeps it hidden: the only way it comes back is the
  // floating ✕ (which exits the mode). A tap on the sheet, which normally toggles the bars, is
  // suppressed while it is on (see the two toggle sites), so this is what puts them away.
  useEffect(() => {
    if (performanceMode) setChrome(false);
  }, [performanceMode]);

  // Drop a turn still playing if the reader unmounts mid-flip (this also kills its timer).
  useEffect(() => () => flipRef.clear(), [flipRef]);

  /**
   * Drop every thumbnail when the document or its layout changes.
   *
   * The object URLs are the reason this is not optional: a dropped URL that is never revoked keeps
   * its Blob alive for the life of the tab.
   */
  useEffect(() => {
    const cache = thumbCacheRef.current;
    cache.clear();
    thumbPendingRef.current.clear();
  }, [importId]);

  /** Release the thumbnails on unmount, and drop timers/frames that would fire after it. */
  useEffect(() => {
    const cache = thumbCacheRef.current;
    return () => {
      cache.clear();
      if (stripFrameRef.current) cancelAnimationFrame(stripFrameRef.current);
      if (tapChromeTimerRef.current) window.clearTimeout(tapChromeTimerRef.current);
    };
  }, []);

  // --- marks --------------------------------------------------------------------

  /**
   * Open this import's mark document.
   *
   * Keyed by `importId`, which is the CONTENT HASH from `useImports` — so re-importing the
   * same PDF (a second IMSLP download, a file picked again) lands on the same document and
   * inherits its markings instead of orphaning them. That is exactly what the
   * content-addressed id was for.
   */
  useEffect(() => {
    void openScore(importId);
    // Bookmarks are keyed by the same content hash, for the same reason — see `bookmarks.ts`.
    openBookmarks(importId);
    // Recordings too — same key, so a re-imported PDF inherits its takes.
    openRecordings(importId);
  }, [importId, openScore, openBookmarks, openRecordings]);

  /**
   * Apple Pencil double-tap → eraser, springing back on lift.
   *
   * The gesture arrives from native (see `pencil.ts`); off iOS the subscription is inert. It flips
   * to the eraser and opens the tools, remembering what was there so the eraser's `pointerup`
   * (`onPageUp`) can restore it — the standard iPad "double-tap to erase, lift to resume" flow.
   * Subscribed once; the handler reads the live tool from `latestToolRef` so it never goes stale.
   */
  useEffect(() => {
    return onPencilDoubleTap(() => {
      const { tool: cur, toolsOpen: wasOpen } = latestToolRef.current;
      if (cur === "eraser") return; // already erasing — nothing to toggle into
      eraserReturnToRef.current = { tool: cur, toolsOpen: wasOpen };
      // A double-tap is unambiguous Pencil contact — latch it, so a device that had never seen a
      // Pencil seeds the finger to navigation on the open this triggers. (If the user has already
      // chosen, their preference still wins: the latch only ever seeds an unset one.)
      notePenPointer("pen");
      if (!wasOpen) syncPenModeForOpen();
      setTool("eraser");
      setToolsOpen(true);
    });
  }, []);

  /** Write pending marks on the way out. The store already flushes on backgrounding; this
   *  covers closing the reader, which unmounts without any lifecycle event firing. */
  useEffect(() => () => void flushMarks(), [flushMarks]);

  /** Drop a pending zoom frame on unmount so it never runs against a torn-down screen. */
  useEffect(
    () => () => {
      if (zoomFrameRef.current) cancelAnimationFrame(zoomFrameRef.current);
    },
    [],
  );

  /**
   * Keep the on-view screen promoted to its own GPU layer AT REST — the fix for the first pinch
   * being janky while every later one is smooth.
   *
   * The compositor only builds a promoted layer the first time it SEES `will-change: transform`.
   * When that first sighting was the pinch's own `pointerdown` (the old code set the hint at
   * gesture start), the layer was assembled MID-gesture — the first pinch stuttered while the
   * layer was rasterised, and only afterwards, with the layer kept warm, did pinches feel smooth.
   * Setting the hint on the on-view screen while the reader merely sits there means the layer
   * already exists when the first finger lands, so the FIRST pinch is as smooth as the rest.
   *
   * Only the ONE screen on view is promoted (a single viewport-sized layer, bounded like the live
   * canvas — promoting every off-screen page would blow the memory budget MAX_CANVAS_PX guards).
   * The hint follows the page as it turns and is never toggled per gesture (toggling is the
   * teardown/rebuild we are avoiding — see `applyZoom`). Re-runs when the page changes or the
   * screens are rebuilt (`pageGeom`); cleared on unmount by the effect below.
   */
  /**
   * ...but ONLY while the reader is parked at fit — the bound on the promotion's cost.
   *
   * WebKit rasterises a composited layer at its effective scale, so a viewport-sized layer left
   * promoted while the reader sits at 4× zoom can cost ~16× its pixels: ~340MB for one screen,
   * re-allocated on every zoom cycle. Whether WebKit actually folds a CSS-transform ancestor
   * scale into `contentsScale` is genuinely uncertain (Chromium does; WebKit's own behaviour is
   * not something this code should bet a crash on), and the honest answer to an uncertain
   * multiplier of that size, in the one code path a user reported a crash from, is to not hold
   * the hint there at all. Parked zoomed, the hint is dropped and WebKit is free to release the
   * scaled raster.
   *
   * WHAT THIS COSTS, stated plainly: a pinch that begins from an ALREADY-ZOOMED parked page may
   * drop a frame while the layer is rebuilt. What it keeps is the case the promotion was won
   * for (e1027937) — the FIRST pinch from fit, which is how every zoom session starts, and the
   * one that was visibly janky. Smoothness on a repeat pinch is worth less than not losing a
   * reader's unsaved annotations to a jetsam kill, so the trade is taken deliberately.
   *
   * NEVER TOGGLED MID-GESTURE: tearing the layer down or building it under live fingers is the
   * exact stutter the resting promotion exists to avoid, and `applyZoom` flips `scrollLocked`
   * on the first zoomed frame of a pinch. So this bails while a gesture is active, and the
   * pointer handlers call it again once the gesture has settled.
   */
  const syncPromotion = (forPage: number = pageRef.current): void => {
    if (gestureActiveRef.current) return;
    // Nor mid-scroll: `page` flips at the MIDDLE of a turn, so the effect below lands this hint
    // change with the snap animation still in flight — tearing down the outgoing screen's
    // compositor layer while it is half on glass is a compositing rebuild under a live snap, the
    // same class of mid-momentum disturbance `reconcile` refuses. The watchdog's `done()` calls
    // this again once the turn has settled.
    if (scrollingRef.current) return;
    const parked = isZoomed(zoomRef.current);
    const idx = screenOfPage(forPage, perScreenRef.current, coverAloneRef.current);
    const screen = parked ? null : screensRef.current[idx] ?? null;
    const prev = promotedScreenRef.current;
    if (prev && prev !== screen) prev.style.willChange = "";
    if (screen) screen.style.willChange = "transform";
    promotedScreenRef.current = screen;
  };

  // Re-hint on a page turn or a rebuild; `scrollLocked` is in the deps so parking zoomed (or
  // returning to fit) re-runs the decision above.
  useEffect(() => {
    syncPromotion(page);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, pageGeom, scrollLocked]);

  /** Release the resting promotion hint on unmount, so a torn-down screen isn't left promoted. */
  useEffect(
    () => () => {
      if (promotedScreenRef.current) promotedScreenRef.current.style.willChange = "";
      promotedScreenRef.current = null;
    },
    [],
  );

  /**
   * Where a pointer event landed on a page, in NORMALISED 0..1 page coordinates.
   *
   * Measured against the overlay's own client rect rather than derived from the layout
   * numbers, so it stays correct through scroll position, safe-area insets and any
   * transform — and needs no invalidation when the page is re-laid out.
   */
  const pointOn = (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>): MarkPt => {
    const r = e.currentTarget.getBoundingClientRect();
    const p = {
      x: r.width > 0 ? (e.clientX - r.left) / r.width : 0,
      y: r.height > 0 ? (e.clientY - r.top) / r.height : 0,
    };
    // On a TRIMMED page the element is the kept rectangle, but a mark is a fraction of the
    // whole page of the file — the frame every mark on that page is already stored in, and
    // the one the overlay draws in (see `overlayFrames`). Converting here, at the single
    // point where a screen position becomes a page position, is what keeps every anchor,
    // every ink point and every eraser hit-test in one coordinate system.
    const crop = viewOf(pageIndex + 1).crop;
    return crop ? { x: crop.x + p.x * crop.w, y: crop.y + p.y * crop.h } : p;
  };

  const addAt = (m: Mark): void => applyMarks((d) => addMark(d, m));

  /** Erase every mark under the point. Object-level: a whole stroke or stamp goes, not a
   *  hole in the middle of one — see `inkGeom.hitTest` for why that is the right unit. */
  const eraseWholeAt = (pageIndex: number, p: MarkPt, box: PageBox): void => {
    const aspect = pageAspect(box);
    const hits = marksOnPage(markDoc, srcIndexOf(pageIndex))
      .filter((m) => hitMarkPixel(m, p, ERASE_RADIUS_FRACTION, aspect))
      .map((m) => m.id);
    if (hits.length > 0) applyMarks((d) => removeMarks(d, hits), eraseGestureRef.current);
  };

  /**
   * Precision erase: cut out only the part of each stroke the eraser was dragged over.
   *
   * `from` is the previous sample of the drag; the gap between the two is filled with
   * overlapping discs (`sweepDiscs`) because a pointermove at drag speed jumps far enough to
   * leave islands of untouched ink between samples. Marks that cannot be cut — a stamp, a
   * text note — fall back to whole-mark erase in the same pass: half a fingering is not a
   * mark, and an eraser that refused to touch them in this mode would read as broken.
   */
  const erasePreciseAt = (pageIndex: number, p: MarkPt, from: MarkPt | null, box: PageBox): void => {
    const aspect = pageAspect(box);
    const radius = ERASE_RADIUS_FRACTION * PRECISE_ERASE_SCALE;
    // Page fractions are anisotropic (x is a fraction of the WIDTH, y of the HEIGHT), so the
    // sweep is spaced in the aspect-corrected metric — the same correction `hitMarkPixel`
    // makes, and without it the discs are spread ~29% too far apart horizontally on a
    // portrait page and the erase comes out dotted.
    const discs = sweepDiscs(from, p, radius, aspect);
    if (discs.length === 0) return;
    const edits: MarkSplice[] = [];
    for (const mark of marksOnPage(markDoc, srcIndexOf(pageIndex))) {
      const a = mark.anchor;
      if (a.kind !== "pixel") continue;
      if (!isCuttable(mark)) {
        // The glyph kinds: whole-object erase, exactly as the stroke eraser does it.
        if (hitMarkPixel(mark, p, radius, aspect)) edits.push({ id: mark.id, with: [] });
        continue;
      }
      // `points` are stored relative to the anchor, so the discs must be too. Pieces
      // inherit the anchor, so one conversion serves the original and everything cut
      // from it.
      const local = discs.map((d) => ({ x: d.x - a.x, y: d.y - a.y }));
      // Cut what is CURRENTLY in the document for this mark — after an earlier sample of
      // this same drag, its pieces rather than the uncut original `markDoc` may still be
      // showing (it is captured per render, so a fast drag outruns it). Editing the stale
      // id would emit an edit `spliceMarks` finds nothing for: the sample would vanish.
      const current = eraseCutRef.current.get(mark.id) ?? [mark];
      const next: Mark[] = [];
      let changed = false;
      for (const m of current) {
        const pieces = precisionErase(m, local, radius, aspect, newId);
        if (!pieces) {
          next.push(m);
          continue;
        }
        changed = true;
        for (const piece of pieces) eraseBornRef.current.add(piece.id);
        edits.push({ id: m.id, with: pieces, unshared: eraseBornRef.current.has(m.id) });
        next.push(...pieces);
      }
      if (changed) eraseCutRef.current.set(mark.id, next);
    }
    if (edits.length > 0) applyMarks((d) => spliceMarks(d, edits), eraseGestureRef.current);
  };

  /** One sample of an erase drag, in whichever mode the bar has armed. */
  const eraseAt = (pageIndex: number, p: MarkPt, box: PageBox): void => {
    const from = eraseFromRef.current;
    eraseFromRef.current = p;
    if (eraserMode === "precise") erasePreciseAt(pageIndex, p, from, box);
    else eraseWholeAt(pageIndex, p, box);
  };

  const onPageDown = (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox): void => {
    if (annotLoading) return;
    hideHoverCursor(); // the tip has landed; the preview ring gives way to the real mark
    // A SECOND FINGER, while the finger itself is the writer, is a PINCH — not a palm. It is the
    // one gesture a drawing session's `touch-action: none` otherwise makes unreachable, so it is
    // decided FIRST: the palm guard below would swallow the very contact that means "zoom".
    // Discard the young stroke rather than commit it (see `secondFingerNavigates`), seed the
    // navigator with the first finger's last position, and hand this contact over as the pinch's
    // other half. From here both fingers are navigation until they lift.
    const firstFinger = drawFingerRef.current;
    if (
      firstFinger &&
      firstFinger.id !== e.pointerId &&
      fingerStillDown(firstFinger.id) &&
      secondFingerNavigates(e.pointerType, !penModeNow())
    ) {
      discardLiveStroke();
      pointersRef.current.set(firstFinger.id, { x: firstFinger.x, y: firstFinger.y });
      drawFingerRef.current = null;
      overlayNavDown(e);
      return;
    }
    // A second pointer landing while an ink stroke is live needs one of two OPPOSITE responses,
    // and telling them apart is what fixes the "lift the pen and quickly rewrite, nothing appears"
    // bug.
    //
    //  - DIFFERENT pointerId → a genuine second contact (a resting palm, a stray finger) while the
    //    pen is still drawing. Swallow it; the pen keeps its stroke.
    //  - SAME pointerId → impossible for a still-live pointer: one physical contact cannot fire two
    //    `pointerdown`s without a `pointerup` between them. So this is PROOF that the live stroke's
    //    `pointerup` never reached us — WebKit drops or reorders it under the synchronous commit a
    //    fast re-contact lands in. Without this branch that dropped up left `liveStrokeRef` latched
    //    forever (it has no watchdog, unlike `scrollingRef`/`gestureActiveRef`), so this guard then
    //    swallowed EVERY later contact — the pen quietly stopped writing. End the stale stroke and
    //    fall through to start this one, so the second stroke is the one that draws.
    //  - A PEN pointerId → proof by TYPE, `MarkOverlay`'s rule ported here. A palm is never a `pen`
    //    pointer and two Pencils cannot touch at once, so this is the Pencil taking over — the very
    //    contact that has just demoted the finger to navigation. Commit what the finger drew (it is
    //    real ink) and fall through, so the pen's first stroke draws instead of being swallowed as
    //    a palm and needing a second try.
    if (penStrokeActive()) {
      const live = liveStrokeRef.current;
      if (!live || (live.pointerId !== e.pointerId && !isPenPointer(e.pointerType))) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      commitLiveStroke();
    }
    // A Pencil ON THE GLASS, not merely sighted: latch it AND hand the writing over, so a finger
    // left armed as the writer is demoted to navigation before this very stroke is routed. Picking
    // the Pencil up is the choice; without this the palm draws first (see `notePenContact`).
    notePenContact(e.pointerType);
    const action = routePointer({
      tool: routeTool(tool),
      pointerType: e.pointerType,
      penSeen: penModeNow(),
    });
    // A finger once a Pencil is in use (palm rejection), or any pointer in read mode: this is a
    // NAVIGATION pointer. The overlay is `touch-action: none` so nothing native will pan/zoom it,
    // and being a portal its events never reach the surface handlers — so drive pan/pinch/turn by
    // hand from here. (In read mode the overlay takes no events at all, so this is only ever a
    // finger with a Pencil in use.)
    if (action === "pan") {
      overlayNavDown(e);
      return;
    }
    // Own the gesture: without capture a fast drag that leaves the SVG stops firing moves and
    // the stroke ends mid-air. preventDefault stops the pen from scrolling the now-scrollable
    // container (touch-action is `auto` once penSeen); stopPropagation keeps the tap off the
    // chrome toggle.
    e.preventDefault();
    e.stopPropagation();
    // Through `capturePointer`, not a bare `setPointerCapture`, so the capture is RECORDED: a
    // writing finger that later becomes half of a pinch must be judgeable by the gesture watchdog,
    // or a dropped `pointerup` would strand it in `pointersRef` with the render freeze latched on
    // and nothing able to tell it had gone. (It also stops a failed capture from throwing here.)
    capturePointer(e.currentTarget, e.pointerId);
    // Remember this contact if it is a FINGER doing the writing, so its partner can turn the pair
    // into a pinch (see `drawFingerRef`). The same predicate names both halves on purpose — the
    // question "is this a finger while the finger writes?" must not drift between them. Set before
    // the per-tool branches so a stamp/text/erase contact counts too: zoom stays reachable
    // whichever tool is armed, not only with ink.
    drawFingerRef.current = secondFingerNavigates(e.pointerType, !penModeNow())
      ? { id: e.pointerId, x: e.clientX, y: e.clientY }
      : null;
    const p = pointOn(pageIndex, e);

    if (tool === "stamp") {
      addAt({ id: newId(), kind: "stamp", symbol: stampSymbol, anchor: { kind: "pixel", page: srcIndexOf(pageIndex), ...p }, layer: AUTHOR_LAYER, at: Date.now() });
      return;
    }
    if (tool === "text") {
      setTextDraft("");
      setPendingText({ page: srcIndexOf(pageIndex), x: p.x, y: p.y });
      return;
    }
    if (tool === "eraser") {
      // A fresh drag: no previous sample to sweep from, no ids minted yet, and a new token
      // so this sweep is its own single undo step (see `markDoc.apply`'s `gesture`).
      eraseFromRef.current = null;
      eraseBornRef.current = new Set();
      eraseCutRef.current = new Map();
      eraseGestureRef.current = newId();
      eraseAt(pageIndex, p, box);
      return;
    }
    // Begin the stroke in the ref (not state), freeze concurrent pointers, and paint the initial
    // dot imperatively — a tap must show ink without waiting for a render. The tool is captured
    // NOW so a mid-stroke palette change cannot reclassify a line already being drawn.
    liveStrokeRef.current = {
      pointerId: e.pointerId,
      page: srcIndexOf(pageIndex),
      display: pageIndex,
      points: [p],
      pressures: [pressureOf(e)],
      tool,
    };
    paintLive(pageIndex, box);
  };

  /** Pointer force 0..1 for a fountain stroke. A finger/mouse reports 0, which would draw a
   *  hairline forever, so anything non-positive falls back to a mid press. */
  const pressureOf = (e: ReactPointerEvent<SVGSVGElement>): number =>
    e.pressure > 0 && e.pressure <= 1 ? e.pressure : FOUNTAIN_FALLBACK_PRESSURE;

  /**
   * The Pencil-hover preview: the MARK the armed tool would leave, drawn at the tip's projected
   * landing spot — same size, same thickness, same colour and opacity, at the current zoom (see
   * `hoverCursor`). On an M-series iPad the Pencil reports `pen` pointermoves with `buttons: 0` while
   * hovering above the glass, before it touches — so this shows where a stroke would begin, which
   * is the "where the tip would land" the user asked for. Positioned imperatively so a 120 Hz hover
   * costs no re-renders. Hidden on any contact and when the pen leaves.
   */
  const showHoverCursor = (e: ReactPointerEvent<SVGSVGElement>, box: PageBox): void => {
    const dotEl = hoverCursorRef.current;
    const glyphEl = hoverGlyphRef.current;
    if (!dotEl || !glyphEl) return;
    const spec = hoverCursor({
      // The RAW tool, deliberately not `routeTool(tool)`. That rename answers "who moves this
      // pointer" and folds text into stamp because both place on one tap — but a preview answers
      // "what will this tap LEAVE", and those two land completely different marks. Routed, the
      // text tool previewed whatever stamp happened to be armed: hover with Text selected and the
      // pointer said `mp`, a symbol the tap would never place.
      tool,
      pageHeightPx: box.height * (zoomRef.current.scale || 1),
      inkWidthScale,
      inkColor,
      tapeColor,
      eraserMode,
    });
    // The pen position is in client coords and both elements are `position: fixed`, so the same
    // translate places whichever one is showing. Round shapes and the stamp sit CENTRED on the
    // tip; the text caret does not — text is laid out `textAnchor: start`, i.e. it begins at the
    // tap and runs rightwards, so the caret stands at its left edge and is only centred
    // vertically (`dominantBaseline: central`).
    const to = `translate(${e.clientX}px, ${e.clientY}px)`;
    const at = `${to} translate(-50%, -50%)`;
    if (spec.kind === "glyph") {
      dotEl.style.display = "none";
      // The symbol is rendered ONCE at `HOVER_GLYPH_ART_PX` and scaled here, so a 120 Hz hover
      // never re-renders an SVG — only a transform changes.
      glyphEl.style.transform = `${at} scale(${spec.size / HOVER_GLYPH_ART_PX})`;
      glyphEl.style.color = spec.color;
      glyphEl.style.display = "block";
      return;
    }
    glyphEl.style.display = "none";
    if (spec.kind === "none") {
      dotEl.style.display = "none";
      return;
    }
    const ring = spec.kind === "ring";
    const caret = spec.kind === "caret";
    dotEl.style.width = `${caret ? spec.width : spec.diameter}px`;
    dotEl.style.height = `${caret ? spec.height : spec.diameter}px`;
    // Every branch sets every property any other branch touches: these are inline styles on one
    // long-lived element, so whatever the last tool wrote is still there when the next one shows.
    //
    // A disc is JUST the colour that will land. The border and the dark halo the eraser needs are
    // the two things that made a pen look like a hole punched in the page, so a disc carries
    // neither. Its `opacity` is the ink's own — a highlighter previewed opaque promises a solid
    // stripe it does not draw — and the eraser's ring stays fully opaque, because the ring is
    // chrome bounding the bite rather than a picture of anything that lands.
    dotEl.style.borderRadius = caret ? "0" : "50%";
    dotEl.style.border = ring ? `2px solid ${spec.color}` : "none";
    dotEl.style.boxShadow = ring ? "0 0 0 1px rgba(0,0,0,.4)" : "none";
    dotEl.style.background = ring ? "transparent" : spec.color;
    dotEl.style.opacity = spec.kind === "dot" ? `${spec.opacity}` : "1";
    dotEl.style.transform = caret ? `${to} translate(0, -50%)` : at;
    dotEl.style.display = "block";
  };

  const hideHoverCursor = (): void => {
    const dotEl = hoverCursorRef.current;
    if (dotEl) dotEl.style.display = "none";
    const glyphEl = hoverGlyphRef.current;
    if (glyphEl) glyphEl.style.display = "none";
  };

  const onPageMove = (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox): void => {
    // A HOVERING Pencil (pen pointer, no button pressed, no stroke live): show the landing preview
    // and do nothing else. Never during an active stroke — `buttons` is non-zero then.
    if (isPenPointer(e.pointerType) && e.buttons === 0 && !penStrokeActive()) {
      showHoverCursor(e, box);
      return;
    }
    // A pointer the NAVIGATOR took — a finger with a Pencil in use, or the finger whose stroke its
    // partner just turned into a pinch — drives pan/pinch/turn and never ink. Asked of the pointer
    // set rather than of the routing table, because a hijacked finger still routes as "draw" (the
    // toggle has not moved); `onPageUp` has always made the same check for the same reason.
    if (pointersRef.current.has(e.pointerId)) {
      overlayNavMove(e);
      return;
    }
    // Keep the writing finger's last position fresh, so a partner landing mid-stroke starts the
    // pinch from where the finger IS rather than from where it first touched down.
    const writing = drawFingerRef.current;
    if (writing && writing.id === e.pointerId) {
      writing.x = e.clientX;
      writing.y = e.clientY;
    }
    const action = routePointer({
      tool: routeTool(tool),
      pointerType: e.pointerType,
      penSeen: penModeNow(),
    });
    if (action === "pan") {
      overlayNavMove(e);
      return;
    }
    if (action === "erase") {
      // Only while the finger/pen is down — `buttons` is 0 for a hover, and erasing on hover
      // would delete marks a mouse merely passed over.
      if (e.buttons !== 0) eraseAt(pageIndex, pointOn(pageIndex, e), box);
      return;
    }
    if (action !== "draw") return; // a stamp/text tap has nothing to extend on move
    const s = liveStrokeRef.current;
    // Only the pointer that STARTED the stroke may extend it. A concurrent finger (blocked at
    // pointerdown, so it owns no stroke of its own) still emits moves over this SVG, and without
    // the id check its coordinates would be spliced into the pen's line.
    if (!s || s.pointerId !== e.pointerId || s.display !== pageIndex) return;
    // Append to the ref and repaint the live path straight in the DOM — no setState, so no
    // re-render, so no dropped frames and no pointercancel. This is the core of the mid-stroke fix.
    if (s.tool === "tape" && tapeStraight) {
      // Straight tape is a single segment from where the finger landed to where it is now, so the
      // preview redraws as a line rather than following the drag.
      s.points = [s.points[0] as MarkPt, pointOn(pageIndex, e)];
    } else {
      s.points.push(pointOn(pageIndex, e));
      s.pressures.push(pressureOf(e));
    }
    paintLive(pageIndex, box);
  };

  /**
   * Throw the live stroke away without committing it — the one path that must NOT keep the ink.
   *
   * Its only caller is the second finger of a pinch (`secondFingerNavigates`), where the "stroke"
   * is the dot or flick the first finger laid down in the moment before its partner touched. Every
   * other end-of-stroke path in this file deliberately COMMITS, including `pointercancel`, because
   * silently losing ink the user drew is the failure class the whole layer was built to fix. This
   * is the single exception, and it is one because the alternative is a stray mark on the page
   * after every zoom.
   */
  const discardLiveStroke = (): void => {
    const s = liveStrokeRef.current;
    liveStrokeRef.current = null;
    if (s) livePathsRef.current.get(s.display)?.setAttribute("d", "");
  };

  /**
   * Finish the live stroke and commit it as a mark. Idempotent — a null live stroke is a no-op —
   * so it is safe to call both from `onPageUp` and from the lost-`pointerup` recovery in
   * `onPageDown`.
   *
   * The anchor is the stroke's FIRST point and the stored points are relative to it, per
   * `types.ts`. Simplification happens once, here, rather than per move: RDP is only meaningful
   * over a finished stroke, and running it live would make the ink appear to shift under the finger
   * as points were dropped behind it.
   */
  const commitLiveStroke = (): void => {
    const s = liveStrokeRef.current;
    liveStrokeRef.current = null;
    // Clear the live path in the DOM; the committed mark (if any) renders from the document below.
    if (s) livePathsRef.current.get(s.display)?.setAttribute("d", "");
    if (!s) return;
    const origin = s.points[0];
    if (!origin) return;
    const rel = (p: MarkPt): MarkPt => ({ x: p.x - origin.x, y: p.y - origin.y });
    const anchor = { kind: "pixel" as const, page: s.page, x: origin.x, y: origin.y };
    const base = { id: newId(), anchor, layer: AUTHOR_LAYER, at: Date.now() };
    // The palette width is a MULTIPLIER over this surface's own default, so "fine" stays fine.
    const w = inkWidthScale;

    if (s.tool === "tape") {
      // Straight tape is exactly its two endpoints; freeform is simplified like ink.
      const pts = tapeStraight
        ? s.points.slice(0, 2).map(rel)
        : simplify(s.points.map(rel), PIXEL_INK_SIMPLIFY_TOLERANCE);
      if (pts.length === 0) return;
      addAt({ ...base, kind: "tape", points: pts, color: tapeColor, width: TAPE_WIDTH_FRACTION * w, straight: tapeStraight });
      return;
    }

    if (s.tool === "fountain") {
      // Points AND pressures simplified in lockstep, then relativised (the paired sanitise inside
      // `simplifyStroke` keeps them aligned; relativising after is a pure translate).
      const simplified = simplifyStroke(s.points, s.pressures, PIXEL_INK_SIMPLIFY_TOLERANCE);
      if (simplified.points.length === 0) return;
      addAt({
        ...base,
        kind: "ink",
        tool: "fountain",
        points: simplified.points.map(rel),
        pressures: simplified.pressures,
        color: inkColor,
        width: FOUNTAIN_WIDTH_FRACTION * w,
      });
      return;
    }

    const pts = simplify(s.points.map(rel), PIXEL_INK_SIMPLIFY_TOLERANCE);
    if (pts.length === 0) return;
    addAt({
      ...base,
      kind: "ink",
      tool: s.tool === "highlighter" ? "highlighter" : "pen",
      points: pts,
      color: s.tool === "highlighter" ? HIGHLIGHTER_COLOR : inkColor,
      width: (s.tool === "highlighter" ? HIGHLIGHTER_WIDTH_FRACTION : PEN_WIDTH_FRACTION) * w,
    });
  };

  const onPageUp = (e: ReactPointerEvent<SVGSVGElement>): void => {
    // This finger is off the glass, so it is no longer half of a possible pinch. Cleared FIRST, on
    // every path out of this handler, so a lift can never leave a stale position behind for the
    // next contact to pinch against.
    if (drawFingerRef.current?.id === e.pointerId) drawFingerRef.current = null;
    // A navigation pointer (a finger, Pencil in use) is tracked in `pointersRef` — end its
    // pan/pinch/turn rather than trying to commit a stroke it never drew.
    if (pointersRef.current.has(e.pointerId)) {
      overlayNavUp(e);
      return;
    }
    // Forget who captured this pointer. `onPageDown` records it (so a writing finger promoted into
    // a pinch is judgeable by the watchdog), and the nav path's `releasePointer` is the only other
    // place that clears it — without this a finished stroke would leave the Map holding its page's
    // SVG alive after the page was recycled.
    captureElRef.current.delete(e.pointerId);
    // This also fires on pointercancel (onPointerCancel={onUp}): a partial stroke is COMMITTED,
    // not dropped — losing the ink the user already drew is the exact failure this fix targets. The
    // imperative render should make cancel rare, but if one still fires the line is kept.
    //
    // Only the pointer that started the stroke may END it. A concurrent finger/palm — blocked at
    // pointerdown, so it is in neither `pointersRef` nor this stroke — still fires a pointerup over
    // this SVG, and without the id check it would commit and cut off the pen's line mid-stroke.
    const s = liveStrokeRef.current;
    if (s && s.pointerId !== e.pointerId) return;
    commitLiveStroke();
    // A double-tap-summoned eraser springs back to the prior tool once its erase is lifted.
    const back = eraserReturnToRef.current;
    if (back && tool === "eraser") {
      eraserReturnToRef.current = null;
      setTool(back.tool);
      setToolsOpen(back.toolsOpen);
    }
  };

  const commitText = (): void => {
    const at = pendingText;
    const body = textDraft.trim();
    setPendingText(null);
    setTextDraft("");
    if (!at || !body) return;
    addAt({
      id: newId(),
      kind: "text",
      text: body,
      size: TEXT_SIZE_FRACTION,
      anchor: { kind: "pixel", page: at.page, x: at.x, y: at.y },
      layer: AUTHOR_LAYER,
      at: Date.now(),
    });
  };

  // --- pinch-zoom & pan ---------------------------------------------------------
  /**
   * All zoom gestures route through here, on the SCROLL CONTAINER — never the mark overlay.
   * When a tool is armed the overlay owns the pointer (for drawing) and these handlers bow
   * out entirely (an early `drawing` return), so the two never fight: you zoom in Read mode,
   * then switch to a pen and the transform simply persists while you annotate the enlarged
   * page. The arithmetic all lives in pdfZoom.ts; this is only plumbing.
   */

  /** The screen element currently under the reader, from the live scroll offset. */
  const screenOnView = (): HTMLDivElement | undefined =>
    screensRef.current[screenOfPage(currentPage(), perScreenRef.current, coverAloneRef.current)];

  /** A client point expressed in pdfZoom's frame: the client coordinate minus the screen's
   *  *untransformed* layout origin. With transform-origin 0 0, the transformed rect's top-left
   *  is (layoutOrigin + t), so layoutOrigin = rect.left − tx — hence `client − rect.left + tx`. */
  const toFrame = (screen: HTMLDivElement, clientX: number, clientY: number): ZoomVec => {
    const r = screen.getBoundingClientRect();
    const s = zoomRef.current;
    return { x: clientX - r.left + s.tx, y: clientY - r.top + s.ty };
  };

  const screenSize = (screen: HTMLDivElement): ZoomSize => ({
    w: screen.offsetWidth,
    h: screen.offsetHeight,
  });

  /**
   * Snapshot the gesture screen's untransformed layout origin and size ONCE, at gesture start.
   *
   * With transform-origin `0 0`, the transformed rect's top-left is `layoutOrigin + t`, so
   * `layoutOrigin = rect.left − tx` — a value that does NOT depend on the live transform and so
   * never has to be re-read as the gesture moves the element. This is the single layout read of
   * the whole gesture; every per-move `toGestureFrame` then costs two subtractions.
   */
  const captureGestureFrame = (screen: HTMLDivElement): void => {
    const r = screen.getBoundingClientRect();
    const s = zoomRef.current;
    gestureOriginRef.current = { x: r.left - s.tx, y: r.top - s.ty };
    gestureSizeRef.current = { w: screen.offsetWidth, h: screen.offsetHeight };
  };

  /**
   * A client point in pdfZoom's frame, using the origin captured at gesture start — no layout read.
   *
   * Exactly equal to the live-rect `toFrame`: that returns `client − rect.left + tx`, and since
   * `rect.left = layoutOrigin + tx` the `tx` terms cancel to `client − layoutOrigin`, which is
   * what this computes. So the focal point stays pinned under the fingers, unchanged — the only
   * difference is that the offset is read once rather than every move.
   */
  const toGestureFrame = (clientX: number, clientY: number): ZoomVec => ({
    x: clientX - gestureOriginRef.current.x,
    y: clientY - gestureOriginRef.current.y,
  });

  /**
   * Write the transform straight onto the screen (identity clears it, so a page at fit is
   * byte-for-byte the layout it always had) and keep the scroll-lock flag in sync.
   *
   * `will-change` is NOT touched here: toggling it on and off forces the compositor to tear down
   * and rebuild the promoted layer, so it is set ONCE when a gesture starts and cleared ONCE when
   * it ends (see the pointer handlers) — never per frame, even when a pinch momentarily passes
   * back through fit.
   */
  const applyZoom = (screen: HTMLDivElement, next: ZoomState): void => {
    zoomRef.current = next;
    if (isZoomed(next) || next.tx !== 0 || next.ty !== 0) {
      screen.style.transformOrigin = "0 0";
      screen.style.transform = `translate(${next.tx}px, ${next.ty}px) scale(${next.scale})`;
      // Written here, where the transform is, so "which screen is off fit" is a fact rather than
      // an inference from the scroll offset (see zoomedScreenRef).
      zoomedScreenRef.current = screen;
    } else {
      screen.style.transform = "";
      screen.style.transformOrigin = "";
      if (zoomedScreenRef.current === screen) zoomedScreenRef.current = null;
    }
    setScrollLocked((was) => {
      const now = isZoomed(next);
      return was === now ? was : now;
    });
  };

  /**
   * Put the reader back to fit, wherever the zoom happens to be sitting.
   *
   * NAVIGATION IS NOT A GESTURE, and that is the whole point. A pinch can leave the reader zoomed
   * because scrolling is locked off fit, so the transformed screen stays the screen on view. A
   * filmstrip tap, a bookmark or a recording scrolls the host *directly*, straight past that lock:
   * without this the source screen keeps its 2.5×, `scrollLocked` stays true (so swipes no longer
   * turn pages, `touch-action` being none), and the destination is shown fit while the zoom state
   * still claims 2.5× — so the next single touch slams it to 2.5× at the old offset. A double-tap
   * dug the reader out; nothing else did.
   *
   * Resets the screen that actually holds the transform, not the one the scroll offset implies —
   * after a jump those are different screens, which is how the stale one got stranded.
   */
  const resetZoomToFit = (): void => {
    const stale = zoomedScreenRef.current;
    const atFit = !isZoomed(zoomRef.current) && zoomRef.current.tx === 0 && zoomRef.current.ty === 0;
    if (atFit && !stale) return;
    // Take the gesture's hands off the wheel first. A frame already queued by a pinch/pan (or
    // one queued by a pointer the watchdog has not yet reaped) would otherwise land AFTER this
    // reset and write the old transform straight back onto the screen we just cleared —
    // re-stranding it, with the reader now somewhere else entirely. flushZoom does nothing
    // without a gesture screen, so dropping it is what stops that frame.
    if (zoomFrameRef.current) {
      cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    gestureScreenRef.current = null;
    const screen = stale ?? screenOnView();
    if (screen) {
      applyZoom(screen, { ...ZOOM_IDENTITY });
    } else {
      // No screen to write to (mid-rebuild): the state still has to come back to fit, or the
      // reader stays locked against a transform nothing is showing.
      zoomRef.current = { ...ZOOM_IDENTITY };
      setScrollLocked((was) => (was ? false : was));
    }
    zoomedScreenRef.current = null;
  };

  /**
   * Apply the pending pinch/pan for this frame, once. Reads the LATEST pointer positions and the
   * baseline from the previous frame, so however many pointermoves fired since the last frame,
   * exactly one transform is written. All frame math goes through `toGestureFrame`, so there is
   * no layout read on this path at all.
   */
  const flushZoom = (): void => {
    zoomFrameRef.current = 0;
    const screen = gestureScreenRef.current;
    if (!screen) return;
    const pts = pointersRef.current;
    const frame = framePointersRef.current;
    const size = gestureSizeRef.current;

    if (pts.size >= 2) {
      // Pinch, driven by the first two pointers, from where they were last frame to where they
      // are now — both fingers together, unlike the old one-pointer-at-a-time per-event apply.
      // A pinch is not a pan, so drop any turn-axis tracking; a following one-finger pan re-seeds.
      const [idA, idB] = [...pts.keys()];
      const prevA = frame.get(idA);
      const prevB = frame.get(idB);
      const currA = pts.get(idA);
      const currB = pts.get(idB);
      if (prevA && prevB && currA && currB) {
        applyZoom(
          screen,
          pinchZoom(
            zoomRef.current,
            toGestureFrame(prevA.x, prevA.y),
            toGestureFrame(prevB.x, prevB.y),
            toGestureFrame(currA.x, currA.y),
            toGestureFrame(currB.x, currB.y),
            size,
          ),
        );
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      }
    } else if (pts.size === 1 && isZoomed(zoomRef.current)) {
      // One-finger pan while zoomed: pan WITHIN this page on both axes, hard-clamped at its edges.
      //
      // A zoomed swipe deliberately does NOT turn the page. It used to rubber-band past the edge
      // and settle onto the neighbour, but a page turn that happens mid-zoom is hard to aim and
      // lands you at an arbitrary spot on the next page. Turning is now only what it is at fit —
      // zoom back out (double-tap or pinch out) and swipe. Clamping on both axes is what makes the
      // page feel like it ends where it ends.
      const [id] = [...pts.keys()];
      const prev = frame.get(id);
      const curr = pts.get(id);
      if (prev && curr) {
        const before = zoomRef.current;
        const axisH = axisHorizontalRef.current;
        const pf = toGestureFrame(prev.x, prev.y);
        const cf = toGestureFrame(curr.x, curr.y);
        const turnRange = axisRange(before.scale, axisH ? size.w : size.h);
        const crossRange = axisRange(before.scale, axisH ? size.h : size.w);
        const turnBefore = axisH ? before.tx : before.ty;
        const crossBefore = axisH ? before.ty : before.tx;
        const turnT = clampAxis(turnBefore + (axisH ? cf.x - pf.x : cf.y - pf.y), turnRange);
        const crossT = clampAxis(crossBefore + (axisH ? cf.y - pf.y : cf.x - pf.x), crossRange);
        const next: ZoomState = axisH
          ? { scale: before.scale, tx: turnT, ty: crossT }
          : { scale: before.scale, tx: crossT, ty: turnT };
        applyZoom(screen, next);
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      }
    }
    // The positions we just consumed become the next frame's baseline.
    framePointersRef.current = new Map(pts);
  };

  /**
   * How far a finger may drift and still count as a TAP rather than a drag.
   *
   * 3px was too strict to be real. While zoomed every one-finger touch starts a pan, so a tap that
   * wobbled more than 3px was read as a drag — which is why double-tap-to-fit almost never
   * registered while zoomed in. A fingertip on glass routinely moves this much; the pan itself is
   * unaffected (it tracks the finger regardless), this only decides how the RELEASE is read.
   */
  const TAP_SLOP_PX = 10;

  /**
   * A zoomed swipe pans within the page and nothing more — see the pan handler. There is no
   * spring-back or page turn to run on release, because the pan is hard-clamped at the page's
   * edges rather than pulled past them. Turning pages is a fit-zoom action only.
   */

  /** Capture a pointer AND record who captured it, so the watchdog can test it for liveness. */
  const capturePointer = (el: Element, id: number): void => {
    try {
      el.setPointerCapture(id);
      captureElRef.current.set(id, el);
    } catch {
      // Best-effort: an uncaptured pointer simply isn't judgeable by the watchdog (see
      // `deadPointers`), so leaving it unrecorded is exactly right.
    }
  };

  /** Undo `capturePointer`. Releasing a capture the element no longer holds is a no-op. */
  const releasePointer = (el: Element, id: number): void => {
    captureElRef.current.delete(id);
    try {
      el.releasePointerCapture(id);
    } catch {
      /* best-effort */
    }
  };

  /**
   * The `touch-action` the scroll container is supposed to be RESTING at — `pagesStyle`'s own
   * answer, asked imperatively so a gesture can hand the scroller back to exactly it.
   *
   * WHY THIS IS NOT `""`. The gesture handlers write `touch-action: none` on the host mid-gesture
   * and used to hand it back by CLEARING the inline value, which is only right in read mode at fit
   * — the one state where `pagesStyle` also says `auto`. React writes a style property only when
   * the PROP changes, so a cleared "none" is never written again: for every armed tool, every
   * zoomed pan and both hand-driven turn settings — all of which `pagesStyle` holds at "none" —
   * the native scroll-snap scroller silently came back for the rest of the session, and the next
   * drag turned the page out from under a tool. Restore what the render would have said instead.
   */
  const restingTouchAction = (): string => (drawing || scrollLocked || handTurn ? "none" : "auto");

  /**
   * Recover from a gesture whose pointers are gone but whose end never arrived.
   *
   * Deliberately the MINIMUM: unfreeze rendering, hand scrolling back, and reconcile. It does not
   * try to reproduce the settle logic in `endSurfacePointer` (turn-to-page, double-tap, zoomed-pan
   * settle) because there is no pointer left to settle from — this is an error path, and its whole
   * job is to leave the reader in a state a normal gesture can start from again.
   */
  const recoverWedgedGesture = (): void => {
    gestureActiveRef.current = false;
    if (zoomFrameRef.current) {
      cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    framePointersRef.current.clear();
    gestureScreenRef.current = null;
    gestureMaxPointersRef.current = 0;
    navDragRef.current = null;
    // A half-turned leaf belongs to the gesture that is being written off; leaving it standing
    // would hide the reader behind a page frozen at 40°.
    flipRef.clear();
    const host = hostRef.current;
    if (host) {
      // `onSurfacePointerDown` set this to "none" imperatively and only the pointerup we never
      // got would have handed it back — without this the reader stays unscrollable. Back to what
      // the render says, not to nothing: see `restingTouchAction`.
      host.style.touchAction = restingTouchAction();
      if (!isZoomed(zoomRef.current)) {
        host.style.scrollSnapType = horizontal ? "x mandatory" : "y mandatory";
      }
    }
    setScrollLocked((was) => {
      const now = isZoomed(zoomRef.current);
      return was === now ? was : now;
    });
    requestAnimationFrame(() => {
      reconcile();
      syncPromotion();
    });
  };
  /**
   * The recovery the watchdog below actually calls. The interval is created once and would
   * otherwise keep the FIRST render's `recoverWedgedGesture` — a closure over `horizontal`,
   * `drawing`, `scrollLocked` and `handTurn` as they were at open. A recovery after the player
   * had switched to sideways turns wrote `y mandatory` onto an x-scrolling host, and one after a
   * tool was armed wrote `touch-action: auto` from the first render's `drawing === false`,
   * handing the native scroller back under a live pen — the very regression `restingTouchAction`
   * exists to prevent. Every other interval and frame in this reader reads refs; this one now
   * reads the closure the latest render wrote.
   */
  const recoverWedgedGestureRef = useRef(recoverWedgedGesture);
  recoverWedgedGestureRef.current = recoverWedgedGesture;

  /**
   * THE GESTURE WATCHDOG — the sibling `scrollingRef` already has (see `deadPointers` for why a
   * lost pointerup otherwise freezes every render for the life of the reader, and why liveness is
   * asked of the pointer rather than of a clock).
   *
   * Runs unconditionally, like the scroll watchdog, rather than being armed and disarmed around
   * each gesture: an arm/disarm pair has its own dropped-event failure mode, which is the bug
   * class being fixed here.
   */
  useEffect(() => {
    const id = window.setInterval(() => {
      if (!gestureActiveRef.current) return;
      const pts = pointersRef.current;
      const dead = deadPointers(pts.keys(), (pid) => {
        const el = captureElRef.current.get(pid);
        if (!el) return undefined; // never captured — unknowable, so not judged
        return el.isConnected && el.hasPointerCapture(pid);
      });
      for (const pid of dead) {
        pts.delete(pid);
        captureElRef.current.delete(pid);
      }
      // Only a gesture with NO pointers left is over. A pinch that lost one finger legitimately
      // continues on the other, and the surviving handlers will end it.
      if (dead.length > 0 && pts.size === 0) recoverWedgedGestureRef.current();
    }, GESTURE_WATCHDOG_MS);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onSurfacePointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // In read mode the overlay is transparent to pointers, so the Pencil's first contact lands
    // HERE. Latch it, and hand it the writing — a contact on the bare surface is the same choice as
    // one on the overlay, and the tools may already be open behind it (a pen landing on the grey
    // beside a page comes here too). See `notePenContact`.
    notePenContact(e.pointerType);
    // A finger reaches here to ZOOM. Block it only in a finger-only drawing session — once a
    // Pencil is in use the pen owns drawing (on the overlay above, a captured pointer that never
    // bubbles here) and the finger navigates, pan AND zoom. See `fingerDrawLock`.
    if (fingerDrawLock(drawing, penMode)) return; // the finger IS the tool — zoom only in Read mode
    // A WRITER IS ARMED AND THIS POINTER IS DELIBERATE (the Pencil, a mouse): it must not navigate,
    // wherever it landed. The per-page overlay catches every contact ON a page, but the bare surface
    // either side of one — the grey letterbox a fitted page leaves, the seam between two, the
    // safe-area padding — is THIS element, and from here the contact used to become a page turn:
    // `handTurn` hands it straight to the synthetic navigator, and `slide` lets it drive the native
    // scroll-snap that the `touchmove` stylus guard can only cancel if the main thread answers the
    // first move in time. That is the reported bug — "change to the eraser, put the Pencil straight
    // down, the page turns" — and it breaks the one promise `routePointer` exists to keep: a Pencil
    // on the glass is writing, never scrolling.
    //
    // SWALLOWED, not merely declined — `onPageDown`'s rule for a tool touch off the pages, for the
    // same reason: there is nothing to write on out here, and falling through would hand an
    // armed-tool press to the chrome toggle. Asked of the shared table rather than of the pointer
    // type, so the surface and the overlay can never disagree about who writes. READ MODE IS
    // UNTOUCHED: with no writer armed every pointer routes to "pan", so a Pencil swipe still turns
    // the page exactly like a finger. And a finger stays a navigator here — the case where the
    // FINGER is the writer has already returned above.
    if (routePointer({ tool: routeTool(tool), pointerType: e.pointerType, penSeen: penModeNow() }) !== "pan") {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // BELT-AND-BRACES for a leaked `scroll-snap-type: none`: whatever previously turned snapping
    // off and failed to restore it (an interrupted settle, a dropped pointerup — every past leak
    // has been a variant of "the restore was scheduled for a moment that never came"), the next
    // touch is the moment it stops being theoretical, because THIS gesture's release will want to
    // snap. touch-action must be declarative before a sequence starts, but snap-type is consulted
    // at the gesture's release — a pointerdown write is early enough. Only at fit: zoomed, `none`
    // is pagesStyle's own deliberate state.
    {
      const host = hostRef.current;
      if (host && !isZoomed(zoomRef.current) && host.style.scrollSnapType === "none") {
        host.style.scrollSnapType = horizontal ? "x mandatory" : "y mandatory";
      }
    }
    // `book` / `instant` want the reader to own the turn, so the whole gesture goes to the
    // synthetic navigator instead of the native scroller (which `pagesStyle` has just frozen for
    // this setting) — pinch, pan and turn alike, exactly as an annotation session routes them.
    // Delegated rather than reimplemented so there is only ever ONE turn-settle in this file.
    if (handTurn) {
      overlayNavDown(e);
      return;
    }
    const pts = pointersRef.current;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gestureMaxPointersRef.current = Math.max(gestureMaxPointersRef.current, pts.size);
    if (pts.size === 1) gestureMovedRef.current = false;

    const startPinch = pts.size === 2;
    const startPan = pts.size === 1 && isZoomed(zoomRef.current);
    if (startPinch || startPan) {
      // Freeze all canvas work for the gesture's life (Bug B): a reconcile/render mid-pinch blocks
      // the main thread and stalls the zoom. Set BEFORE touch-action so even a scroll that slips in
      // before the lock can't drive apply()→reconcile.
      gestureActiveRef.current = true;
      // And ABANDON what is already rasterising — the flag alone only stops work that has not
      // started, and a swipe leaves several concurrent renders in flight (see cancelRenders).
      cancelRenders();
      const screen = screenOnView() ?? null;
      gestureScreenRef.current = screen;
      if (screen) {
        // The one layout read of the gesture: cache the screen's untransformed origin + size so
        // no pointermove has to measure. Its compositor layer is already warm — the resting
        // promotion effect keeps the on-view screen promoted, so nothing is toggled here. Drop any
        // leftover settle transition so this gesture's frames track the finger, not animate.
        captureGestureFrame(screen);
        screen.style.transition = "";
      }
      // A fresh pan tracks its turn-axis travel from scratch (null → the pan branch seeds it).
      // Baseline the per-frame coalescing from the pointer set as it stands right now (this also
      // re-baselines cleanly when a second finger turns a pan into a pinch mid-gesture).
      framePointersRef.current = new Map(pts);
      // Lock scrolling NOW — imperatively too, because the state re-render lands a frame late
      // and the very next pointermove must not reach the native scroller.
      e.currentTarget.style.touchAction = "none";
      // Capture every live pointer so a finger that slides off the element still reports.
      for (const id of pts.keys()) capturePointer(e.currentTarget, id);
    }
  };

  const onSurfacePointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // A hovering Pencil (M-series iPad) fires pen pointermoves with no prior down, which the
    // gesture bookkeeping below ignores — but they are the earliest "a Pencil is here" signal, so
    // latch here, before the early return, to drop the ✋ as the pen approaches rather than on
    // first contact.
    if (isPenPointer(e.pointerType)) notePenPointer(e.pointerType);
    if (handTurn) {
      overlayNavMove(e); // the navigator owns this gesture — see onSurfacePointerDown
      return;
    }
    const pts = pointersRef.current;
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const curr: ZoomVec = { x: e.clientX, y: e.clientY };
    if (Math.abs(curr.x - prev.x) + Math.abs(curr.y - prev.y) > TAP_SLOP_PX) gestureMovedRef.current = true;
    // Record the latest position synchronously; the transform is written on the next animation
    // frame, so a burst of moves within one frame collapses to a single write.
    pts.set(e.pointerId, curr);

    const screen = gestureScreenRef.current;
    // Only an active pinch (≥2 fingers) or a one-finger pan while zoomed drives the transform.
    // At fit with one finger we are a passenger: leave the native scroll-snap swipe alone, and
    // schedule no frame.
    const zoomGesture =
      !!screen && (pts.size >= 2 || (pts.size === 1 && isZoomed(zoomRef.current)));
    if (zoomGesture && !zoomFrameRef.current) {
      zoomFrameRef.current = requestAnimationFrame(flushZoom);
    }
  };

  const endSurfacePointer = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (handTurn) {
      overlayNavUp(e); // settles the turn per the animation setting — see onSurfacePointerDown
      return;
    }
    const pts = pointersRef.current;
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    releasePointer(e.currentTarget, e.pointerId);
    if (pts.size > 0) return; // gesture continues on the remaining finger(s)

    // Gesture over: heavy work may resume, and one reconcile refreshes what should be sharp at the
    // settled zoom (a pinch changes no scroll, so nothing else would trigger it). Deferred a frame
    // so it lands after any settle/turn scroll this handler is about to do (Bug B).
    if (gestureActiveRef.current) {
      gestureActiveRef.current = false;
      requestAnimationFrame(() => {
        reconcile();
        // Re-decide the resting promotion now the zoom has settled: dropped if we parked zoomed,
        // restored if the pinch came back to fit. Must run HERE and not only from the effect —
        // a pinch that ends at the same `scrollLocked` it started at re-renders nothing.
        syncPromotion();
      });
    }
    // Drop any transform frame that hasn't run, and reset the coalescing baseline.
    if (zoomFrameRef.current) {
      cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    framePointersRef.current.clear();

    const wasTap = gestureMaxPointersRef.current <= 1 && !gestureMovedRef.current;
    gestureMaxPointersRef.current = 0;
    const screen = gestureScreenRef.current ?? screenOnView();
    gestureScreenRef.current = null;
    // Hand touch-action back to pagesStyle's decision (auto at fit, none when parked zoomed, none
    // for the whole of an annotation session) — as a VALUE, not by clearing it: React will not
    // re-write a property whose prop never changed. See `restingTouchAction`.
    e.currentTarget.style.touchAction = restingTouchAction();
    // will-change is NOT cleared here: the on-view screen stays promoted at rest (see the
    // promotion effect), so the compositor layer survives between gestures and the first pinch
    // after this one is already warm.


    // Same split as onSurfacePointerDown: a finger double-tap zooms once a Pencil is in use, and
    // is blocked only in a finger-only drawing session (tool armed, no Pencil seen).
    if (wasTap && !fingerDrawLock(drawing, penMode) && screen) {
      const now = Date.now();
      const last = lastTapRef.current;
      if (last && now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
        // Double-tap: toggle between fit and a moderate zoom, anchored at the tap.
        lastTapRef.current = null;
        applyZoom(screen, doubleTapZoom(zoomRef.current, toFrame(screen, e.clientX, e.clientY), screenSize(screen)));
        suppressClickUntilRef.current = Date.now() + CLICK_SUPPRESS_MS;
      } else {
        lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
      }
      return;
    }
    // Non-tap gesture ended: settle the lock to whether we are still zoomed.
    setScrollLocked((was) => {
      const now = isZoomed(zoomRef.current);
      return was === now ? was : now;
    });
  };

  // --- synthetic finger navigation (the reader drives the scroller by hand) ------
  /**
   * Once a Pencil is in use the overlay is `touch-action: none` (so the pen's stroke can never be
   * cancelled mid-line), which also turns OFF the finger's native scroll/pinch there — and the
   * overlay is a React portal, so a finger's events do NOT bubble to the surface handlers above.
   * So the overlay routes a finger ("pan") into these, which reproduce the surface's
   * pinch/pan/double-tap from the SAME zoom refs, PLUS the one thing native scroll-snap used to
   * give for free: a one-finger swipe at fit that turns the page. This is the GoodNotes split —
   * the pen writes, the finger navigates — for the raster reader.
   *
   * They serve a SECOND caller: with a `book`/`instant` page-turn animation the surface handlers
   * delegate straight here (see `handTurn`), because those settings need a release we can act on
   * and a native turn never gives one. Same navigator, same settle — only the entry point differs.
   */
  const navDragRef = useRef<{ start: number; startScroll: number; pos: number } | null>(null);
  /**
   * The last two scroll samples of a hand-driven turn drag, so its release has a VELOCITY.
   *
   * Without these the settle was position-only and a flick — the way a page is actually turned —
   * sprang back unless it crossed half a screen. See `fingerTurn.ts`.
   */
  const navSampleRef = useRef<{ prev: { pos: number; t: number } | null; last: { pos: number; t: number } | null }>({
    prev: null,
    last: null,
  });
  /**
   * Where the last flick's smooth settle is heading, while it is still animating.
   *
   * A flick's turn is measured from the page the swipe STARTED on, and a new swipe reads that
   * start from the container's live scroll offset. Mid-animation that offset is a FRACTION of a
   * page, which rounds back to the page being left — so flicking quickly to page through a score
   * re-targeted the page the previous flick was already heading to, and the reader advanced one
   * page per settle instead of one per flick. Snapping the in-flight animation to its destination
   * before the new drag begins makes consecutive flicks compose. Cleared when the scroll settles
   * (see the scroll watchdog), after which it is a no-op anyway — the container is already there.
   */
  const settleTargetRef = useRef<{ target: number; axisHorizontal: boolean } | null>(null);

  const overlayNavDown = (e: ReactPointerEvent<Element>): void => {
    const pts = pointersRef.current;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    gestureMaxPointersRef.current = Math.max(gestureMaxPointersRef.current, pts.size);
    if (pts.size === 1) gestureMovedRef.current = false;
    capturePointer(e.currentTarget, e.pointerId);
    const gesture = fingerGesture(pts.size, isZoomed(zoomRef.current));
    if (gesture === "pinch" || gesture === "pan") {
      // Freeze canvas work for the gesture's life (Bug B) — same as onSurfacePointerDown. A "turn"
      // (one finger at fit) drives the scroll container and is already covered by scrollingRef.
      gestureActiveRef.current = true;
      cancelRenders(); // in-flight rasters too, not just future ones — see onSurfacePointerDown
      navDragRef.current = null;
      const screen = screenOnView() ?? null;
      gestureScreenRef.current = screen;
      if (screen) {
        captureGestureFrame(screen); // layer already warm via the resting promotion
        screen.style.transition = ""; // drop any leftover settle transition
      }
      framePointersRef.current = new Map(pts);
    } else if (gesture === "turn") {
      // One finger at fit: swipe to turn the page. Drive the scroll container by hand (its native
      // scroll is off), and lift snapping for the drag so the page tracks the finger — snapping
      // is restored and the page settled on release.
      const host = hostRef.current;
      const axisH = axisHorizontalRef.current;
      if (host) {
        host.style.scrollSnapType = "none";
        // Finish any in-flight flick settle INSTANTLY before measuring, so this swipe starts from
        // a real page boundary and consecutive flicks compose into consecutive turns. A second
        // flick means "keep going", so completing the first one early is what the finger asked
        // for. No-op once the settle has landed. See `settleTargetRef`.
        // The axis is recorded with it: a settle measured vertically is a meaningless offset once
        // the reader has been switched to side-to-side paging, and replaying it would jump the
        // page somewhere arbitrary. Mismatched records are dropped, not applied.
        const settling = settleTargetRef.current;
        settleTargetRef.current = null;
        if (settling && settling.axisHorizontal === axisH) {
          host.scrollTo(axisH ? { left: settling.target } : { top: settling.target });
        }
        // A turn still playing out is over the moment a new one begins — its scroll was committed
        // when the finger lifted (see `endFlip`), so dropping the layer here leaves the reader on
        // the page that turn reached and this swipe measures from there. That is what makes rapid
        // flicks compose in `book` exactly as they do in `slide`.
        flipRef.clear();
        const startScroll = axisH ? host.scrollLeft : host.scrollTop;
        navDragRef.current = { start: axisH ? e.clientX : e.clientY, startScroll, pos: startScroll };
        navSampleRef.current = { prev: null, last: { pos: startScroll, t: performance.now() } };
      }
    }
  };

  const overlayNavMove = (e: ReactPointerEvent<Element>): void => {
    const pts = pointersRef.current;
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const curr: ZoomVec = { x: e.clientX, y: e.clientY };
    if (Math.abs(curr.x - prev.x) + Math.abs(curr.y - prev.y) > TAP_SLOP_PX) gestureMovedRef.current = true;
    pts.set(e.pointerId, curr);
    const nav = navDragRef.current;
    if (nav && pts.size === 1 && !isZoomed(zoomRef.current)) {
      const host = hostRef.current;
      if (host) {
        const axisH = axisHorizontalRef.current;
        const client = axisH ? e.clientX : e.clientY;
        const next = nav.startScroll - (client - nav.start);
        nav.pos = next;
        // WHERE THE DRAG GOES depends on what a turn is supposed to look like here.
        //
        //  - `slide` drags the pages themselves: the sheet tracks the finger, the next one peeking
        //    in at the edge, and the release glides it home. Direct manipulation.
        //  - `instant` must not move the sheet AT ALL. A reader who chose "no animation" is asking
        //    for the page to be there or not be there — a peek at the neighbour that then snaps
        //    back is precisely the animation they turned off. So the container is left alone and
        //    the swipe is measured against a scroll offset that only exists in `nav.pos`.
        //  - `book` moves the LEAF instead of the pages: the sheet lifts off the spine and follows
        //    the thumb through its arc, which is the whole point of a page flip.
        if (!noPeekTurn) {
          if (axisH) host.scrollLeft = next;
          else host.scrollTop = next;
        } else if (pageAnim === "book") {
          flipRef.drag(slotAt(nav.startScroll), nav.startScroll, next);
        }
        // Keep the last two samples so the release can tell a flick from a slow drag. Sampled from
        // the WANTED offset rather than reading `host.scrollTop` back, which would be a layout read
        // on every pointermove for a number we already have.
        const s = navSampleRef.current;
        s.prev = s.last;
        s.last = { pos: next, t: performance.now() };
      }
      return;
    }
    const screen = gestureScreenRef.current;
    const zoomGesture = !!screen && (pts.size >= 2 || (pts.size === 1 && isZoomed(zoomRef.current)));
    if (zoomGesture && !zoomFrameRef.current) zoomFrameRef.current = requestAnimationFrame(flushZoom);
  };

  const overlayNavUp = (e: ReactPointerEvent<Element>): void => {
    const pts = pointersRef.current;
    if (!pts.has(e.pointerId)) return;
    pts.delete(e.pointerId);
    releasePointer(e.currentTarget, e.pointerId);
    if (pts.size > 0) return; // gesture continues on the remaining finger(s)
    // Gesture over (Bug B): resume canvas work and reconcile once, a frame later so any settle/turn
    // scroll below has landed first. A one-finger "turn" never set the flag (scrollingRef covers
    // it), so this only fires for a pinch/zoomed-pan that did.
    if (gestureActiveRef.current) {
      gestureActiveRef.current = false;
      requestAnimationFrame(() => {
        reconcile();
        syncPromotion(); // same settle-time re-decision as endSurfacePointer
      });
    }
    if (zoomFrameRef.current) {
      cancelAnimationFrame(zoomFrameRef.current);
      zoomFrameRef.current = 0;
    }
    framePointersRef.current.clear();
    const nav = navDragRef.current;
    navDragRef.current = null;
    const wasTap = gestureMaxPointersRef.current <= 1 && !gestureMovedRef.current;
    gestureMaxPointersRef.current = 0;
    const screen = gestureScreenRef.current ?? screenOnView();
    gestureScreenRef.current = null;
    // will-change is left set: the on-view screen stays promoted at rest (see the promotion
    // effect), keeping the compositor layer warm between gestures.
    // Restore the container's page snapping whenever we come to rest at fit (a turn drag lifted
    // it; a pinch that ended zoomed leaves it to pagesStyle). Harmless when it was never lifted.
    const host = hostRef.current;
    const restoreSnap = (): void => {
      if (host && !isZoomed(zoomRef.current)) {
        host.style.scrollSnapType = horizontal ? "x mandatory" : "y mandatory";
      }
    };

    // A TAP is resolved FIRST, whatever the gesture was provisionally classified as at pointerdown.
    //
    // At fit a one-finger contact is a "turn" — `navDragRef` is set before we can know the finger
    // will not move — so a genuine tap would otherwise fall into the turn-settle branch below and
    // return, leaving the chrome toggle unreachable. That is what stranded the top bar (Close and
    // all) during Pencil annotation at fit: the bars auto-hid and the finger tap meant to bring
    // them back did nothing. Handling the tap here covers both fit (nav set) and zoomed (nav null).
    //
    // Single tap TOGGLES THE CHROME; double tap zooms. With a tool armed a tap on the sheet is the
    // pen's to draw and the finger is the navigator (palm rejection), so the finger is free to mean
    // "show/hide the bars" — the way it swipes to turn a page. The toggle is DEFERRED one
    // double-tap window so a double-tap-to-zoom can cancel it instead of also flipping the bars.
    if (wasTap) {
      navSampleRef.current = { prev: null, last: null };
      restoreSnap();
      // A wobble big enough to arm a turn but small enough to still be a tap: send the leaf back
      // down rather than leaving it standing at 3°.
      flipRef.cancel();
      if (screen) {
        const now = Date.now();
        const last = lastTapRef.current;
        if (last && now - last.t < 300 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 40) {
          lastTapRef.current = null;
          if (tapChromeTimerRef.current) {
            window.clearTimeout(tapChromeTimerRef.current);
            tapChromeTimerRef.current = 0;
          }
          applyZoom(
            screen,
            doubleTapZoom(zoomRef.current, toFrame(screen, e.clientX, e.clientY), screenSize(screen)),
          );
        } else {
          lastTapRef.current = { t: now, x: e.clientX, y: e.clientY };
          if (tapChromeTimerRef.current) window.clearTimeout(tapChromeTimerRef.current);
          tapChromeTimerRef.current = window.setTimeout(() => {
            tapChromeTimerRef.current = 0;
            // Performance mode: a tap never brings the bars back (read the live ref — this
            // handler is registered once for the mount).
            if (!performanceModeRef.current) setChrome((c) => !c);
          }, 300);
        }
      }
      return;
    }

    if (nav) {
      const samples = navSampleRef.current;
      navSampleRef.current = { prev: null, last: null };
      // End of a page-turn SWIPE (a tap was handled above): settle onto a page, honouring a FLICK
      // as well as distance. This used to be a bare `Math.round(pos / step) * step`, which silently
      // required half a screen of travel to turn — so an ordinary thumb flick always sprang back
      // and the reader felt stuck on the page you were on. See `fingerTurn.ts`.
      if (host) {
        const axisH = axisHorizontalRef.current;
        const step = screenSizeRef.current || 0;
        const target = settleTurnScroll({
          startScroll: nav.startScroll,
          // A no-peek turn (`book`, `instant`) never moved the container, so the swipe is judged
          // against the offset it WOULD have dragged to — the same number every other mode reads
          // straight back off the scroller.
          pos: noPeekTurn ? nav.pos : axisH ? host.scrollLeft : host.scrollTop,
          // A finger that dragged, paused, then lifted has no flick in it — but it also emits no
          // pointermove while it rests, so its last sample can be from the fast part of the swipe.
          // Age the samples out rather than turning a page the user had already decided against.
          velocity: sampleIsFresh(samples.last, performance.now())
            ? releaseVelocity(samples.prev, samples.last)
            : 0,
          step,
          maxScroll: axisH
            ? host.scrollWidth - host.clientWidth
            : host.scrollHeight - host.clientHeight,
        });
        const at = axisH ? host.scrollLeft : host.scrollTop;

        // A LEAF IS ALREADY IN THE AIR under the finger: the release only decides whether it lands
        // over or falls back. Committing is honest only if the settle agrees with the leaf that is
        // actually turning — a swipe that reversed mid-drag can settle onto a screen this leaf was
        // never carrying, and finishing it would leave the reader a page from where it looked.
        // The turn jumps the real scroll itself, so nothing is scheduled here.
        if (flipRef.live()) {
          settleTargetRef.current = null;
          restoreSnap();
          flipRef.release(slotAt(target), target);
          return;
        }
        // `book` with no leaf yet — a flick fast enough that no pointermove ever armed one. Build
        // the turn now and play it out; a page turn should look the same however briskly it is
        // asked for.
        if (pageAnim === "book" && step > 0 && target !== at) {
          settleTargetRef.current = null;
          restoreSnap();
          if (flipRef.jump(slotAt(at), slotAt(target), target)) return;
        }
        // Only worth recording when it will actually MOVE. A spring-back, a flick at the first or
        // last page, or a pre-layout `step` all settle to where the container already is, which
        // fires no scroll event — so `done()` would never run and the record would outlive its
        // 260ms instead of being cleared.
        settleTargetRef.current = target === at ? null : { target, axisHorizontal: axisH };
        if (target === at) {
          // Nothing will move (a spring-back that never left, or a pre-layout step): no scroll
          // event will ever fire, so no `done()` would run — snapping has to come back here.
          restoreSnap();
        } else {
          // The drag was direct manipulation; this settle is the TURN, so it animates the way the
          // display setting asks — `slide` glides, `instant` jumps. Snapping stays OFF until this
          // settle lands: restoring `mandatory` now, with the scroller mid-page, makes WebKit start
          // its own re-snap toward the NEAREST page while this scroll animates toward the COMMITTED
          // one — after a short flick those are OPPOSITE pages, and the two animators tugging at
          // the scroller is the "page freezes between two pages, then creeps across" bug. The
          // settle's rest runs `done()` → `resnapIfParkedOffGrid`, which restores mandatory once
          // nothing is in flight.
          host.scrollTo(
            axisH
              ? { left: target, behavior: turnBehavior }
              : { top: target, behavior: turnBehavior },
          );
        }
      } else {
        restoreSnap();
      }
      return;
    }
    restoreSnap();
    // A one-finger zoomed pan that wasn't a tap: settle the zoom lock.
    setScrollLocked((was) => {
      const now = isZoomed(zoomRef.current);
      return was === now ? was : now;
    });
  };

  // --- page surgery (crop / organize) + flattened export -------------------------

  /** Encode a canvas as JPEG bytes. */
  const canvasToJpeg = (canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> =>
    new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (!blob) {
            reject(new Error("couldn't encode a page"));
            return;
          }
          blob.arrayBuffer().then((b) => resolve(new Uint8Array(b)), reject);
        },
        "image/jpeg",
        quality,
      );
    });

  /**
   * Render one page to a real canvas at a target long edge, THROUGH the reader's per-page
   * queue — the same reason `runExport` queues: a pdf.js render that runs concurrently with the
   * on-screen render of the same page loses its decoded image objects and comes out blank.
   */
  const renderPageCanvas = (n: number, longEdgePx: number): Promise<HTMLCanvasElement> =>
    new Promise((resolve, reject) => {
      queue(n, async () => {
        let pg: Awaited<ReturnType<PdfDoc["getPage"]>> | null = null;
        try {
          const doc = docRef.current;
          if (!doc) throw new Error("document closed");
          pg = await withDeadline(doc.getPage(n), RENDER_DEADLINE_MS, `export getPage(${n})`);
          pg.cleanup();
          const base = pg.getViewport({ scale: 1 });
          const box = exportPageSize(base.width, base.height, longEdgePx);
          const canvas = document.createElement("canvas");
          canvas.width = box.width;
          canvas.height = box.height;
          const ctx = canvas.getContext("2d");
          if (ctx) {
            const vp = pg.getViewport({ scale: box.width / base.width });
            /**
             * IT SAID IT DREW THE PAGE. DID IT? Same question the screen path asks (see
             * `renderPage`), and the stakes are higher here: a pdf.js render whose images never
             * became ready resolves exactly like one that drew the page, and what that white
             * canvas becomes is a blank page in the PDF a student emails their teacher —
             * discovered by the teacher. The cache paths answer it by refusing to bank the
             * pixels; an export cannot refuse, so it re-renders instead, bounded the same way
             * because a genuinely blank leaf looks identical from here.
             */
            for (let tries = 0; ; tries++) {
              const exportTask = pg.render({ canvas, canvasContext: ctx, viewport: vp });
              await withDeadline(exportTask.promise, RENDER_DEADLINE_MS, `export render(${n})`, () =>
                exportTask.cancel(),
              );
              if (canvasHasInk(canvas) || tries >= MAX_BLANK_RENDER_RETRIES) break;
              console.warn(`[PdfReader] export page ${n} drew blank — rendering it again`);
              // The same clean slate the live path re-renders from: pdf.js's decoded image
              // objects do not survive a previous render, so the retry has to re-fetch them.
              pg.cleanup();
              ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
          }
          resolve(canvas);
        } catch (err) {
          reject(err);
        } finally {
          // The pixels are in the canvas by now, so pdf.js's ~35MB decode of this page
          // has done its job — hand it back. Cleaning up only BEFORE the render (as this
          // used to) frees the PREVIOUS page and keeps this one for the rest of the
          // session, so composing a whole document accumulated the entire document's
          // decodes and the WKWebView tab was OOM-killed mid-export. Safe here for the
          // same reason as prerenderPage's: this IS the page's queue slot, so no render
          // of the same page can be in flight to be blanked by it.
          try {
            pg?.cleanup();
          } catch {
            /* best effort — a page we cannot reach is a page we cannot free */
          }
        }
      });
    });

  /**
   * Everything `exportAnnotatedPdf` needs from this reader — page sizes, renders, the cut for
   * a crop, JPEG encoding — with every pdf.js call THROUGH the reader's per-page queue (see
   * `queue`). That is not caution: pdf.js hands out one PDFPageProxy per page, and rendering
   * it concurrently with the reader's own render makes one of the two silently lose its
   * decoded image objects and come out BLANK — which in an export means a blank page in the
   * file the student emails their teacher, discovered by the teacher.
   */
  const exportSource = (doc: PdfDoc): ExportPageSource => {
    /** Run a job in a page's queue and get its result back. */
    const queued = <T,>(n: number, job: () => Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        queue(n, async () => {
          try {
            resolve(await job());
          } catch (err) {
            reject(err);
          }
        });
      });
    return {
      // The FILE's page count, never the display count: a plan names pages of the file, and on
      // an arranged sheet those run past what is shown ("page 5 is outside 1..4" was the export
      // of a sheet with its first two pages deleted).
      pageCount: doc.numPages,
      pageSize: (n) =>
        queued(n, async () => {
          const vp = (
            await withDeadline(doc.getPage(n), RENDER_DEADLINE_MS, `export measure(${n})`)
          ).getViewport({ scale: 1 });
          return { width: vp.width, height: vp.height };
        }),
      renderPage: (n, px) =>
        queued(n, async () => {
          const pg = await withDeadline(doc.getPage(n), RENDER_DEADLINE_MS, `export getPage(${n})`);
          // Same reasoning as the reader's own path: pdf.js's decoded image objects do
          // not survive a previous render, so start from a clean page state.
          pg.cleanup();
          try {
            const base = pg.getViewport({ scale: 1 });
            const canvas = document.createElement("canvas");
            canvas.width = px.width;
            canvas.height = px.height;
            const ctx = canvas.getContext("2d");
            if (ctx) {
              const vp = pg.getViewport({ scale: px.width / base.width });
              const exportTask = pg.render({ canvas, canvasContext: ctx, viewport: vp });
              await withDeadline(exportTask.promise, RENDER_DEADLINE_MS, `export render(${n})`, () =>
                exportTask.cancel(),
              );
            }
            return canvas as unknown as ExportCanvas;
          } finally {
            // …and give it back AFTER, or exporting an N-page document holds N pages'
            // worth of full-resolution decodes (~35MB each) at once and the tab is
            // OOM-killed partway through — taking the export and any unsaved
            // annotations with it.
            try {
              pg.cleanup();
            } catch {
              /* best effort */
            }
          }
        }),
      cropPage: async (full, r) => {
        const cut = document.createElement("canvas");
        cut.width = r.width;
        cut.height = r.height;
        cut
          .getContext("2d")
          ?.drawImage(full as unknown as HTMLCanvasElement, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        return cut as unknown as ExportCanvas;
      },
      encodeJpeg: (canvas, quality) => canvasToJpeg(canvas as unknown as HTMLCanvasElement, quality),
    };
  };

  /**
   * Rasterise a page plan — order, repeats, crops, with or without the marks — into PDF bytes.
   * NON-DESTRUCTIVE: the open document is never touched; the bytes go to the share sheet or
   * into the Library as a NEW entry. Same rasterise-and-JPEG trade the marked export has
   * always made (a scan is already a photograph, so nothing meaningful is lost), which is
   * what buys page surgery with no PDF writer; one page at a time, to bound memory on a phone.
   *
   * IT THROWS RATHER THAN SWALLOWING A FAILURE. The organizer is the surface the user is
   * looking at when this runs, and it covers the reader's own note strip — so a failure has
   * to reach the caller to be shown at all.
   */
  const composePlan = async (
    plan: PageOp[],
    marks: boolean,
    onProgress?: (done: number, total: number) => void,
  ): Promise<Uint8Array> => {
    const doc = docRef.current;
    if (!doc || numPages === 0) throw new Error("nothing to export");
    setExportNote(null);
    setExporting({ done: 0, total: plan.length });
    try {
      return await exportAnnotatedPdf(markDoc, exportSource(doc), {
        quality: EXPORT_JPEG_QUALITY,
        plan,
        marks,
        onProgress: (done, total) => {
          setExporting({ done, total });
          onProgress?.(done, total);
        },
      });
    } finally {
      setExporting(null);
      // The export left a clean page state behind it, so let the reader redraw what is on
      // screen rather than trusting canvases that were rendered around it. DELIBERATE under
      // the persistent-img design: for raster-backed pages this reconcile swaps the on-screen
      // canvas for its JPEG img (renderPlan's "attach-img") rather than re-rendering — the
      // JPEG holds known-good pixels of the same render, whereas an unclaimed canvas the
      // export's pg.cleanup() churned around is exactly the thing this clear says not to
      // trust. Img-backed pages themselves are immune to that churn and reconcile no-ops.
      renderedRef.current.clear();
      reconcile();
    }
  };

  /**
   * Deliver composed bytes: `share` hands the PDF to the OS sheet (Save to Files / mail /
   * AirDrop — the user's "export to wherever"); `library` adds it as a NEW entry (a copy —
   * the original is untouched, so page surgery is never destructive). Returns a status line.
   *
   * A Library copy is filed beside its original and opens with the original's marks on it —
   * carried over as MARKS (re-anchored to the plan's pages, see `copyMarks.ts`), not burned
   * in, because a document in the Library is one you keep annotating. That is what makes the
   * organizer's marked tiles honest for this output as well as for the export.
   */
  const deliverComposed = async (
    plan: PageOp[],
    bytes: Uint8Array,
    suffix: "marked" | "pages",
    mode: "share" | "library",
  ): Promise<string> => {
    if (mode === "share") {
      // The file is named for which it is — `-marked` or `-pages` — so the two are telling
      // apart in a share sheet or a Files folder.
      const file = new File([new Uint8Array(bytes)], `${fileStem(docName, "score")}-${suffix}.pdf`, {
        type: "application/pdf",
      });
      const how = await shareOrSaveFile(file);
      // Four literals rather than one template: the note strip is a text node the DOM
      // translator looks up by its exact English, and a string assembled at runtime never
      // matches an entry — so each spelling is translated here, and the dictionary test
      // (which reads tf's first argument) can insist every locale has all four.
      const note =
        how === "shared"
          ? suffix === "marked"
            ? tf("Shared marked PDF", {})
            : tf("Shared PDF", {})
          : suffix === "marked"
            ? tf("Saved marked PDF", {})
            : tf("Saved PDF", {});
      setExportNote(note); // for after the organizer closes
      return note;
    }
    // Save a copy into the Library. Intrinsic size (PDF points) of the first output page is the
    // annotation reference frame the copy will normalise against, so derive it from the plan's
    // first page — cut down by its crop, if it has one.
    const doc = docRef.current;
    const first = plan[0];
    let iw = 612;
    let ih = 792;
    if (doc && first) {
      const vp = (
        await withDeadline(doc.getPage(first.src), RENDER_DEADLINE_MS, "export measure")
      ).getViewport({ scale: 1 });
      iw = vp.width * (first.crop?.w ?? 1);
      ih = vp.height * (first.crop?.h ?? 1);
    }
    const id = await hashBytes(bytes);
    // THE SAME ARRANGEMENT SAVED TWICE IS THE SAME DOCUMENT. The composed PDF carries no date,
    // producer or /ID, so its hash is the earlier copy's id, and `add` below would re-file
    // that copy under a new name while the marks written after it replaced whatever the
    // player had drawn on the copy since — a lesson's markings gone, for good when nothing
    // had synced. The copy that exists keeps its place and its marks; what this save would
    // have given it is folded in, and the player is told which it was.
    if (useImports.getState().has(id)) {
      const copied = marksForCopy(markDoc, plan, id);
      if (copied.marks.length > 0) {
        const owner = accountScope.owner();
        const existing = await loadDoc(id, storageFor(owner));
        const merged = marksForExistingCopy(existing, copied);
        if (merged !== existing) {
          await saveDoc(merged, storageFor(owner));
          // The account is behind by these marks; the next open of the copy pulls, merges
          // and pushes, and the marker keeps a sign-out purge off the only copy meanwhile.
          notePending(owner, id);
        }
      }
      const kept = tf("This copy is already in your Library — its markings were kept", {});
      setExportNote(kept);
      return kept;
    }
    // A copy is a new document in the grid, so it is named like every other save — with
    // "<name> (edited)" preset, which is what it would otherwise be called for good.
    const title = askSheetName(`${docName} (edited)`);
    const row = await useImports.getState().add(
      {
        id,
        kind: "pdf",
        title,
        source: "edit",
        byteSize: bytes.length,
        pageCount: plan.length,
        intrinsicW: iw,
        intrinsicH: ih,
      },
      base64FromBytes(bytes),
    );
    if (!row) throw new Error("couldn’t store the copy on this device");
    // Beside its original. Best-effort: a copy at the top level still beats no copy.
    try {
      const folders = useLibraryFolders.getState();
      const folder = folders.membership[`scan:${importId}`];
      if (folder) folders.assign(`scan:${id}`, folder);
    } catch {
      /* filing is a nicety */
    }
    // With its marks — the ones on the pages the plan kept, re-anchored to where those pages
    // now sit. Written under the copy's own id, for this account, exactly where the reader
    // will look when the copy is opened.
    const copied = marksForCopy(markDoc, plan, id);
    if (copied.marks.length > 0) {
      const owner = accountScope.owner();
      await saveDoc(copied, storageFor(owner));
      // …and straight to the account. Opening a score only PULLS, so without this push the
      // copy would open blank on the other device until it was edited here. Best-effort:
      // the marks are on this device either way, and the next edit of the copy pushes them.
      if (owner) {
        // `null` as the guard: this id was minted a moment ago, so the account has never
        // held anything for it and only an insert may apply.
        void pushMarks(id, serializeDoc(copied), copied.rev, null).catch(() => {
          /* offline, or the account is gone — the local write above stands */
        });
      }
    }
    // The organizer closes on success, so the reader's own note strip is where this is read.
    const saved = tf("Saved a copy to your Library", {});
    setExportNote(saved);
    return saved;
  };

  /**
   * Resolve one of the organizer's pages against the arrangement already in force.
   *
   * The organizer is a gallery of what the reader SHOWS, so every page number it hands back is
   * a display page and every crop it sets is a fraction of the page as displayed. One
   * `composePlans` resolves both into the file's own terms — which is the only place this
   * translation happens for the organizer, and why exporting an already-arranged sheet needs
   * no special case anywhere else.
   */
  const resolveDisplay = (op: PageOp): PageOp =>
    composePlans(planRef.current ?? identityPlan(sourcePagesRef.current), [op])[0] ?? op;

  /**
   * A small thumbnail of DISPLAY page `n` for the organizer — cut to `crop` as the plan cuts
   * it, WITH its marks when `marks` is true, the bare page when the export sheet's switch has
   * turned them off. Through the same `drawMarksOnPage` the flattener uses, in the same
   * draw-then-cut order, so a tile is a small picture of exactly the page the output will
   * hold rather than a second, drifting implementation.
   */
  const renderThumb = async (n: number, crop: PageCrop | undefined, marks: boolean): Promise<string | null> => {
    try {
      const view = resolveDisplay(crop ? { src: n, crop } : { src: n });
      // A cropped tile is rendered larger first, so the kept region still lands at ~260px.
      const cut = view.crop && !isFullPage(view.crop) ? view.crop : undefined;
      const longEdge = cut ? Math.min(1200, Math.round(260 / Math.max(cut.w, cut.h))) : 260;
      let c = await renderPageCanvas(view.src, longEdge);
      // A page the arrangement already shows clean stays clean in the gallery too.
      if (marks && view.marks !== false) {
        const ctx = c.getContext("2d");
        // `marksOnPage` is 0-based (it matches `Anchor.page`); pdf.js pages are 1-based.
        if (ctx) drawMarksOnPage(ctx, marksOnPage(markDoc, view.src - 1), { width: c.width, height: c.height });
      }
      if (cut) {
        const r = cropPx(c, cut);
        const part = document.createElement("canvas");
        part.width = r.width;
        part.height = r.height;
        part.getContext("2d")?.drawImage(c, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        c.width = 0;
        c.height = 0;
        c = part;
      }
      const u = c.toDataURL("image/jpeg", 0.6);
      c.width = 0;
      c.height = 0;
      return u;
    } catch {
      return null;
    }
  };

  /** A larger preview of DISPLAY page `n` as a data URL, for the crop editor — trimmed as the
   *  reader trims it, so a second crop is drawn against the page the organizer is showing. */
  const renderPreview = async (n: number): Promise<string | null> => {
    try {
      const view = resolveDisplay({ src: n });
      const cut = view.crop && !isFullPage(view.crop) ? view.crop : undefined;
      let c = await renderPageCanvas(
        view.src,
        cut ? Math.min(2600, Math.round(1500 / Math.max(cut.w, cut.h))) : 1500,
      );
      if (cut) {
        const r = cropPx(c, cut);
        const part = document.createElement("canvas");
        part.width = r.width;
        part.height = r.height;
        part.getContext("2d")?.drawImage(c, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
        c.width = 0;
        c.height = 0;
        c = part;
      }
      const u = c.toDataURL("image/jpeg", 0.82);
      c.width = 0;
      c.height = 0;
      return u;
    } catch {
      return null;
    }
  };

  /** The organizer's answer in the file's own terms — display pages resolved, crops composed. */
  const resolvePlan = (ops: PageOp[]): PageOp[] =>
    composePlans(planRef.current ?? identityPlan(sourcePagesRef.current), ops);

  /** Organizer "Export PDF": compose the plan, marks or not, and hand the file to the share sheet. */
  const exportPlanToShare = async (
    ops: PageOp[],
    marks: boolean,
    onProgress: (done: number, total: number) => void,
  ): Promise<string> => {
    const resolved = resolvePlan(ops);
    const bytes = await composePlan(resolved, marks, onProgress);
    return deliverComposed(resolved, bytes, marks ? "marked" : "pages", "share");
  };

  /** Organizer "Save copy": the plan's pages CLEAN into the Library, the marks carried as marks. */
  const savePlanAsCopy = async (
    ops: PageOp[],
    onProgress: (done: number, total: number) => void,
  ): Promise<string> => {
    const resolved = resolvePlan(ops);
    const bytes = await composePlan(resolved, false, onProgress);
    return deliverComposed(resolved, bytes, "pages", "library");
  };

  /**
   * Organizer "Save to this sheet": keep the arrangement, for this scan, from now on.
   *
   * NOTHING IS REWRITTEN. The plan is stored beside the scan and the reader rebuilt to read
   * through it (`reader/pagePlan.ts` says why that beats new bytes). The three things that
   * would otherwise be quietly wrong afterwards are handled here, in this order:
   *   • the pages the reader is holding — rasters, their object URLs, the disk listing — are
   *     all about the OLD arrangement, so they go, and the document is rebuilt from scratch;
   *   • bookmarks are display page numbers, so each is re-resolved through the page it was
   *     actually put on (`remapBookmarks`), and one whose page was deleted is dropped;
   *   • the Library's page count for this scan is now the arrangement's length.
   * Marks need nothing at all: they are keyed to the page of the FILE they were drawn on,
   * which is exactly what an arrangement does not change.
   */
  const commitArrangement = (resolved: PageOp[]): string => {
    const before = planRef.current ?? identityPlan(sourcePagesRef.current);
    if (resolved.length === 0) return "Keep at least one page.";
    savePlan(importId, resolved, sourcePagesRef.current);
    const next = isIdentityPlan(resolved, sourcePagesRef.current) ? null : resolved;
    planRef.current = next;
    setPlan(next);
    setNumPages(resolved.length);
    replaceBookmarks(remapBookmarks(before, resolved, bookmarks));
    useImports.getState().setPageCount(importId, resolved.length);
    forgetPages();
    const note = next
      ? resolved.length === 1
        ? tf("Saved — this sheet is now 1 page", {})
        : tf("Saved — this sheet is now {n} pages", { n: resolved.length })
      : tf("Back to the pages as scanned", {});
    setExportNote(note);
    return note;
  };

  /**
   * Forget every picture this reader holds of its pages, and rebuild the document.
   *
   * WHY THIS IS ONE FUNCTION AND WHY IT LISTS EVERYTHING: every cache in this component is
   * keyed by DISPLAY page, and after a re-arrangement display page 3 is different music. The
   * first version of this cleared the rasters and rebuilt the wrappers — and left the
   * filmstrip's thumbnail cache alone, which is only ever dropped when a different scan opens.
   * So the pages were right and the strip still showed the old ones; a tile or two got
   * regenerated as the player scrolled, and the strip ended up reading 3, 4, 5, 6, 5, 6.
   * Partial invalidation is how that class of bug happens, so every display-keyed store is
   * named here, next to the others, where the next one added will be seen to be missing:
   *   • the page snapshots and their object URLs (`rasterRef`, `rasterUrlRef`);
   *   • the render claims (`renderedRef`) and the disk listing (`diskPagesRef`);
   *   • the strip's thumbnails and its in-progress set (`thumbCacheRef`, `thumbPendingRef`).
   * The DECODED DOCUMENT IS KEPT. Destroying it and re-decoding sounded cleaner — "treat it
   * as a different document" — and stranded the reader: the layout effect ran while the
   * re-decode was in flight, found no document and bailed with the old wrappers still up, and
   * the decode then finished on the SAME page count, so nothing re-ran it. The file's pages
   * have not changed, only which of them are shown; the epoch bump below rebuilds the layout
   * synchronously over the document that is already here. The page cache's key carries the
   * arrangement's signature, so the disk never hands back a page from the old one either.
   */
  const forgetPages = (): void => {
    thumbCacheRef.current.clear();
    thumbPendingRef.current.clear();
    rasterRef.current.clear();
    dropAllRasterUrls();
    renderedRef.current.clear();
    diskPagesRef.current = new Set();
    bumpDecode();
  };

  /** Organizer "Save to this sheet": its gallery is DISPLAY pages, so resolve before committing. */
  const applyArrangement = (ops: PageOp[]): string => commitArrangement(resolvePlan(ops));

  /**
   * Organizer "Restore original": the scan as it was scanned.
   *
   * Deliberately NOT routed through `applyArrangement`: composing "show every page in order"
   * with the arrangement in force reproduces that arrangement (it is written in ITS display
   * pages, where the order is 1..n by definition). Restoring has to name the FILE's pages,
   * which is the one plan nothing needs to resolve.
   */
  const restoreOriginalPages = (): string => commitArrangement(identityPlan(sourcePagesRef.current));

  /**
   * Identity-STABLE plumbing for the mark overlays, so `memo(MarkOverlay)` can actually bail.
   *
   * Every page's overlay is mounted for the life of the document (see the portal render), so a
   * prop whose identity changed per render — the old inline `(e) => onPageDown(i, e, box)`
   * wrappers — would put the whole document's subtrees behind every re-render of this
   * component, including the synchronous pointerup commit (see `MarkShape` for why that path
   * matters). The handlers themselves must stay fresh closures (they read live state), so the
   * overlays get these never-changing trampolines and the latest closures are swapped in
   * behind them at commit — `useLayoutEffect`, not `useEffect`, so no pointer event can land
   * between paint and the swap and run a stale closure.
   */
  const overlayLatestRef = useRef({ onPageDown, onPageMove, onPageUp, hideHoverCursor });
  useLayoutEffect(() => {
    overlayLatestRef.current = { onPageDown, onPageMove, onPageUp, hideHoverCursor };
  });
  const overlayCbs = useRef({
    registerLivePath: (pageIndex: number, el: SVGPathElement | null) => {
      if (el) livePathsRef.current.set(pageIndex, el);
      else livePathsRef.current.delete(pageIndex);
    },
    down: (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox) =>
      overlayLatestRef.current.onPageDown(pageIndex, e, box),
    move: (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox) =>
      overlayLatestRef.current.onPageMove(pageIndex, e, box),
    up: (e: ReactPointerEvent<SVGSVGElement>) => overlayLatestRef.current.onPageUp(e),
    leave: () => overlayLatestRef.current.hideHoverCursor(),
  }).current;

  const hide = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  /**
   * The page filmstrip, memoised on ONLY the inputs it draws from.
   *
   * The reader re-renders on every mark commit, and that commit is flushed synchronously inside the
   * pen's `pointerup` (a discrete event). Rebuilding N page tiles there — 200 on a long scan — is
   * exactly the main-thread stall that makes a quick lift-and-rewrite miss its next contact. The
   * strip depends on none of the drawing state, so pinning it to its real inputs takes it off that
   * path entirely: a commit no longer touches it. `thumbTick` stands in for the thumbnail cache
   * (a ref), which the tiles read but cannot subscribe to.
   */
  const filmstrip = useMemo(() => {
    if (!showStrip || loading || error) return null;
    return (
      <div
        ref={stripRef}
        style={hide(stripStyle)}
        onClick={(e) => e.stopPropagation()}
        onScroll={() => {
          const strip = stripRef.current;
          if (!strip) return;
          stripScrollRef.current = strip.scrollLeft;
          // Coalesce a scroll burst into one re-run of the thumbnail driver per frame.
          if (stripFrameRef.current) return;
          stripFrameRef.current = requestAnimationFrame(() => {
            stripFrameRef.current = 0;
            setStripTick((t) => t + 1);
          });
        }}
      >
        {Array.from({ length: numPages }, (_, i) => {
          const n = i + 1;
          // The whole SCREEN is current, not just one page: sideways, a screen is a two-page
          // spread and both of its tiles are what you are looking at (as in the reference).
          const per = perScreenRef.current || 1;
          const cover = coverAloneRef.current;
          const onScreen = screenOfPage(n, per, cover) === screenOfPage(page, per, cover);
          const url = thumbCacheRef.current.peek(n);
          return (
            <button
              key={n}
              type="button"
              aria-label={tf("Page {n}", { n })}
              aria-current={onScreen}
              style={thumbTileStyle(onScreen, pageGeom[0])}
              onClick={() => goToPage(n, true)}
            >
              {url ? (
                <img src={url} alt="" style={thumbImgStyle} draggable={false} />
              ) : (
                <span style={thumbNumStyle}>{n}</span>
              )}
              {bookmarks.includes(n) && (
                <span style={thumbBookmarkStyle}>
                  <StarIcon size={11} filled />
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showStrip, loading, error, page, pageGeom, bookmarks, thumbTick, chrome]);

  return createPortal(
    // Announced as a modal dialog — see FullscreenScore for the same note. The
    // overlay is portalled into document.body, so without this the Library grid and
    // the bottom nav underneath stay in the accessibility tree and a VoiceOver swipe
    // walks off the reader into controls the reader is covering.
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Sheet music reader"
      style={overlayStyle}
      onClick={() => {
        // A pan/pinch/double-tap may end in a synthetic click; swallow one that lands inside the
        // suppression window so a zoom gesture never also toggles the chrome. The window expires
        // on its own, so a genuine tap after a gesture that emitted no click is not eaten.
        if (Date.now() < suppressClickUntilRef.current) {
          suppressClickUntilRef.current = 0;
          return;
        }
        // While a tool is armed the chrome is what you are aiming at — hiding it on a stray
        // tap would take the palette away mid-annotation. In performance mode a tap never
        // summons the bars (the ✕ is the only way back). And when the reader is hand-driving the
        // turn (`handTurn`), the navigator's own tap branch owns the toggle — letting this fire
        // too would toggle the bars twice for one tap, i.e. not at all.
        if (!drawing && !handTurn && !performanceMode) setChrome((c) => !c);
      }}
    >
      <div
        ref={hostRef}
        style={pagesStyle(horizontal, drawing, scrollLocked, penMode, handTurn)}
        onPointerDown={onSurfacePointerDown}
        onPointerMove={onSurfacePointerMove}
        onPointerUp={endSurfacePointer}
        onPointerCancel={endSurfacePointer}
      />

      {/* The "book" page-turn layer: empty and display:none until a swipe builds a turn in it, at
          which point it holds cloned pages and the leaf that turns between them (see `buildFlip`).
          Rendered BEFORE the warm tint, and at the same depth, so a page that is mid-turn is tinted
          exactly like the ones lying still underneath it. */}
      {pageAnim === "book" && <div ref={flipLayerRef} style={readerFlipLayerStyle} aria-hidden />}

      {/* Warm-paper tint over the pages, under the chrome (see warmOverlayStyle). */}
      {warmColors && <div style={warmOverlayStyle} aria-hidden />}

      {/* Performance mode's one way out — always visible, even with the chrome hidden. */}
      {performanceMode && (
        <button
          aria-label="Exit performance mode"
          title="Exit performance mode"
          style={perfExitStyle}
          onClick={(e) => {
            e.stopPropagation();
            setPerformanceMode(false);
            setChrome(true);
          }}
        >
          <CloseIcon />
        </button>
      )}

      {/*
        One SVG of marks per page, portaled into that page's overlay host — for EVERY page of
        the document, not a window around the current one.

        The overlays used to window on the settled page (±KEEP_WINDOW), and that is why marks
        TRAILED the page: warp from page 15 back to an annotated page 1 (filmstrip, a long
        flick) and its overlay did not even MOUNT until the scroll had settled — the page
        landed, then a beat later the fingerings appeared. Mounting every page also deletes the
        hazard that windowing was built around: portal mounts/unmounts inside the scroll-snap
        container mid-momentum make WebKit abandon the snap and park the turn half-way — a
        permanent overlay commits NOTHING at scroll time, which is stricter than the old
        wait-for-rest ever was. And the pen works the instant a page is reached, instead of
        after the window catches up.

        What bounds the cost (the old comment feared "hundreds of subtrees behind every edit"
        on a 200-page scan): `MarkOverlay` is memoised and every prop is identity-stable across
        renders — `marksByPage` hands untouched pages their previous arrays, the pointer
        plumbing is the `overlayCbs` trampolines — so a re-render of this component costs one
        shallow prop-compare per page, and an edit re-renders exactly the page it landed on.
        The DOM cost is one empty <svg> inside wrappers that already exist per page.
      */}
      {overlayFrames.map((frame, i) => {
        const host = overlayHostsRef.current[i];
        if (!host) return null;
        return createPortal(
          <MarkOverlay
            key={i}
            pageIndex={i}
            box={frame.box}
            viewBox={frame.viewBox}
            marks={frame.marks ? (marksByPage.get(frame.srcIndex) ?? noMarks) : noMarks}
            tool={tool}
            inkColor={inkColor}
            inkWidthScale={inkWidthScale}
            tapeColor={tapeColor}
            registerLivePath={overlayCbs.registerLivePath}
            onDown={overlayCbs.down}
            onMove={overlayCbs.move}
            onUp={overlayCbs.up}
            onLeave={overlayCbs.leave}
          />,
          host,
        );
      })}

      {loading && !error && (
        <div style={centerStyle}>
          <span className="spinner" /> Opening {title}…
        </div>
      )}
      {error && (
        <p style={centerStyle} className="status-bad mono">
          {error}
        </p>
      )}
      {/* Marks that could not be stored anywhere. Not dismissible and not styled as a
          transient toast: the condition (a full disk, a full localStorage quota) does not
          clear itself, every later edit is unsaved too, and a student who is not told loses
          the lesson's corrections without ever knowing. Telling them lets them screenshot the
          page or free some space. */}
      {saveFailed && (
        <p style={hide(renderErrorStyle)} className="status-bad mono">
          Your marks aren’t being saved — this device is out of storage.
        </p>
      )}
      {/* A page that fails to draw would otherwise just look like an empty sheet. The reader
          only attempts each page once (see `renderFailedRef`), so this line is also the way
          back: without it a broken page stayed broken until the reader was closed and the
          only alternative — retrying by itself — was what turned a blank page into a crash. */}
      {!error && renderError && (
        <p style={hide(renderErrorStyle)} className="mono">
          Couldn’t draw a page: {renderError}{" "}
          <button
            style={retryBtnStyle}
            onClick={(e) => {
              e.stopPropagation();
              setRenderError(null);
              renderFailedRef.current.clear();
              bumpDecode();
            }}
          >
            Try again
          </button>
        </p>
      )}

      {/* THE ANSWER TO "it crashed and I cannot know why". A WebContent kill leaves nothing on
          the device to read, so the previous session's own breadcrumb is the only account of it
          that exists. Shown once, on the next open, and dismissible: it is history, not a
          condition — but it names the page and the memory the reader was carrying, which is the
          part that says WHY. */}
      {readerCrash && (
        <p style={hide({ ...renderErrorStyle, background: "rgba(30,30,30,.85)" })} className="mono">
          {describeCrash(readerCrash)}{" "}
          <button
            style={retryBtnStyle}
            onClick={(e) => {
              e.stopPropagation();
              setReaderCrash(null);
            }}
          >
            Dismiss
          </button>
        </p>
      )}

      {/* The Pencil-hover landing preview: a disc for the ink tools, a ring for the eraser, a
          caret for text, the symbol itself for a stamp. Both elements stay mounted and are sized,
          positioned and
          shown imperatively (see `showHoverCursor`), so a hover stream never re-renders the
          reader — the only thing that does is arming a different symbol, which is a palette tap. */}
      <div ref={hoverCursorRef} style={hoverCursorStyle} aria-hidden />
      <div ref={hoverGlyphRef} style={hoverGlyphStyle} aria-hidden>
        {/* `fit="mark"` — the preview must be the STAMP, not the palette button: a text stamp
            lands at the full stamp height, while a button steps long labels down to fit its tile. */}
        <StampGlyph symbol={stampSymbol} size={HOVER_GLYPH_ART_PX} fit="mark" />
      </div>

      {/* --- top bar ---------------------------------------------------------------
          Everything that is ABOUT the document rather than the ink: leaving, where you are,
          marking your place, and the two settings worth reaching mid-practice. It replaces the
          floating ✕ and the bare page counter, which between them used the top-right and
          top-centre without ever looking like a place you could act. */}
      <div style={hide(topBarStyle)} onClick={(e) => e.stopPropagation()}>
        <button aria-label="Close" title="Close" style={barBtnStyle(false)} onClick={onClose}>
          <CloseIcon />
        </button>

        <div style={topBarTitleStyle}>
          {/* Tap the name to rename the sheet. A button (not the old static span) so it's a real
              tap target and reachable by keyboard; editing swaps it for a field that commits on
              Enter or blur and abandons on Escape. */}
          {editingName ? (
            <input
              autoFocus
              value={nameDraft}
              aria-label="Sheet music name"
              style={topBarNameInputStyle}
              onChange={(e) => setNameDraft(e.target.value)}
              onFocus={(e) => e.currentTarget.select()}
              onBlur={commitRename}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitRename();
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditingName(false);
                }
              }}
            />
          ) : (
            <button type="button" style={topBarNameBtnStyle} title="Rename" onClick={beginRename}>
              {docName}
            </button>
          )}
          {numPages > 1 && (
            <span style={topBarPageStyle}>
              {screenLabel} / {numPages}
            </span>
          )}
        </div>

        {/* Jump to the previous/next bookmarked page. Rendered only once something is bookmarked,
            so the bar stays quiet for the common case of a piece with no marks in it yet. */}
        {bookmarks.length > 0 && (
          <>
            <button
              aria-label="Previous bookmark"
              title="Previous bookmark"
              style={barBtnStyle(false)}
              disabled={nextBookmark(bookmarks, page, -1) === null}
              onClick={() => {
                const to = nextBookmark(bookmarks, page, -1);
                if (to !== null) goToPage(to);
              }}
            >
              <ChevronLeftIcon />
            </button>
            <button
              aria-label="Next bookmark"
              title="Next bookmark"
              style={barBtnStyle(false)}
              disabled={nextBookmark(bookmarks, page, 1) === null}
              onClick={() => {
                const to = nextBookmark(bookmarks, page, 1);
                if (to !== null) goToPage(to);
              }}
            >
              <ChevronRightIcon />
            </button>
          </>
        )}

        <button
          aria-label={bookmarks.includes(page) ? "Remove bookmark" : "Bookmark this page"}
          title={bookmarks.includes(page) ? "Remove bookmark" : "Bookmark this page"}
          aria-pressed={bookmarks.includes(page)}
          style={barBtnStyle(bookmarks.includes(page))}
          onClick={() => toggleBookmark(page)}
        >
          <StarIcon filled={bookmarks.includes(page)} />
        </button>

        <button
          aria-label={toolsOpen ? "Hide annotation tools" : "Show annotation tools"}
          title={toolsOpen ? "Hide annotation tools" : "Show annotation tools"}
          aria-pressed={toolsOpen}
          style={barBtnStyle(toolsOpen)}
          onClick={() => setTools(!toolsOpen)}
        >
          <PencilIcon />
        </button>

        {/* Tune and click WITHOUT leaving the page — each opens a small window that floats over
            the sheet and can be dragged wherever it isn't in the way. Deliberately not links to
            the tuner/metronome screens: those close the reader, and you want both of these
            *while* looking at the bar you're working on. See `reader/sheetTools.tsx`. */}
        <SheetToolButtons
          tools={sheetTools}
          btnStyle={barBtnStyle}
          onOpen={() => setRecordingsOpen(false)}
        />

        {/* Record or play a performance against this sheet — ForScore/Newzik's audio-on-a-score.
            Shares the top-right with settings, so opening one closes the other. */}
        <button
          aria-label="Recordings"
          title="Recordings"
          aria-pressed={recordingsOpen}
          style={barBtnStyle(recordingsOpen)}
          onClick={() => {
            setSettingsOpen(false);
            // The tuner holds the mic too, and two mic sessions fight on iOS — recording wins.
            sheetTools.close("tuner");
            setRecordingsOpen((v) => !v);
          }}
        >
          <RecorderIcon />
          {/* px: a count inside an icon slot, kept in line with the glyph beside it. */}
          {recordingCount > 0 && <span style={{ fontSize: 11, marginLeft: 1 }}>{recordingCount}</span>}
        </button>

        <button
          aria-label="Reader settings"
          title="Reader settings"
          aria-pressed={settingsOpen}
          style={barBtnStyle(settingsOpen)}
          onClick={() => {
            setRecordingsOpen(false);
            setSettingsOpen((v) => !v);
            setSettingsView("main");
          }}
        >
          <GearIcon />
        </button>
      </div>

      {/* Settings. A small MENU under the bar rather than a route: these are things you change
          BECAUSE of the page in front of you, so leaving the page to change them is the wrong
          shape. Two pages: the main list, and a Display sub-panel for how the sheet is drawn. */}
      {settingsOpen && chrome && settingsView === "main" && (
        <div style={menuPanelStyle} onClick={(e) => e.stopPropagation()}>
          {/* Page-turn axis — device-global and shared with Settings (`useSheetPrefs`). */}
          <div style={menuRowStyle}>
            <span style={menuLabelStyle}>Page turn</span>
            <div style={segGroupStyle}>
              <button
                style={segBtnStyle(!horizontal)}
                aria-pressed={!horizontal}
                title="Turn pages up and down"
                onClick={() => setDirection("vertical")}
              >
                <ArrowsVerticalIcon size={18} />
              </button>
              <button
                style={segBtnStyle(horizontal)}
                aria-pressed={horizontal}
                title="Turn pages left and right"
                onClick={() => setDirection("horizontal")}
              >
                <ArrowsHorizontalIcon size={18} />
              </button>
            </div>
          </div>

          <div style={menuDividerStyle} />

          <button
            style={menuActionRowStyle}
            onClick={() => {
              setSettingsOpen(false);
              setPerformanceMode(true);
            }}
          >
            <span style={menuActionLabelStyle}>Performance mode</span>
            <span style={menuHintStyle}>taps won’t show the bars</span>
          </button>

          {/* One row for the pages — reorder, duplicate, delete AND crop happen inside it, on a
              selection. A separate "Crop page N…" row implied crop was a different kind of
              thing from the other page surgery, and it never was. */}
          <button
            style={menuActionRowStyle}
            disabled={numPages === 0}
            onClick={() => {
              setSettingsOpen(false);
              setOrganize(true);
            }}
          >
            <span style={menuActionLabelStyle}>Organize pages…</span>
            <span style={menuHintStyle}>reorder · crop · duplicate</span>
            <span style={menuChevronStyle}>
              <ChevronRightIcon size={18} />
            </span>
          </button>

          <button
            style={menuActionRowStyle}
            disabled={exporting !== null || numPages === 0}
            onClick={() => {
              setSettingsOpen(false);
              setExportSheet(true);
            }}
          >
            <span style={menuActionLabelStyle}>Export PDF…</span>
            <span style={menuChevronStyle}>
              {exporting ? `${exporting.done}/${exporting.total}` : <ChevronRightIcon size={18} />}
            </span>
          </button>

          {/* Only for a scan the sweep leaves alone — see `sendRow`. The size is in the label so
              the player knows what they are agreeing to start on their connection. */}
          {sendRow.visible && openScan && (
            <button
              style={sendRow.enabled ? menuActionRowStyle : { ...menuActionRowStyle, opacity: 0.45 }}
              disabled={!sendRow.enabled}
              onClick={() => {
                setSettingsOpen(false);
                sendToAccount();
              }}
            >
              <span style={menuActionLabelStyle}>
                {tf("Send to your account ({size} MB)", { size: wholeMb(openScan.byteSize) })}
              </span>
              <span style={menuHintStyle}>
                {sendRow.tooBig
                  ? "over 100 MB — can’t be sent"
                  : sendRow.held && libraryHold
                    ? sendHoldHint(libraryHold)
                    : sendPhase === "sending"
                      ? "Sending…"
                      : !online
                        ? "Offline"
                        : ""}
              </span>
            </button>
          )}

          <button style={menuActionRowStyle} onClick={() => setSettingsView("pedal")}>
            <span style={menuActionLabelStyle}>Page-turner pedal</span>
            <span style={menuHintStyle}>{pedalOn ? "on" : "off"}</span>
            <span style={menuChevronStyle}>
              <ChevronRightIcon size={18} />
            </span>
          </button>

          <button style={menuActionRowStyle} onClick={() => setSettingsView("display")}>
            <span style={menuActionLabelStyle}>Display settings</span>
            <span style={menuChevronStyle}>
              <ChevronRightIcon size={18} />
            </span>
          </button>
        </div>
      )}

      {settingsOpen && chrome && settingsView === "pedal" && (
        <PedalSettingsPanel onBack={() => setSettingsView("main")} />
      )}

      {settingsOpen && chrome && settingsView === "display" && (
        <div style={menuPanelStyle} onClick={(e) => e.stopPropagation()}>
          <button style={menuBackRowStyle} onClick={() => setSettingsView("main")}>
            <span style={menuChevronStyle}>
              <ChevronLeftIcon size={18} />
            </span>
            <span style={menuActionLabelStyle}>Display settings</span>
          </button>

          <div style={menuDividerStyle} />

          {/* A two-page spread only materialises in landscape (portrait always shows one page);
              `single` overrides that so a sideways screen stays one page too. */}
          <div style={menuRowStyle}>
            <span style={menuLabelStyle}>Two-page spread</span>
            <div style={segGroupStyle}>
              <button
                style={segBtnStyle(spreadMode === "single")}
                aria-pressed={spreadMode === "single"}
                onClick={() => setSpreadMode("single")}
              >
                Single
              </button>
              <button
                style={segBtnStyle(spreadMode === "auto")}
                aria-pressed={spreadMode === "auto"}
                onClick={() => setSpreadMode("auto")}
              >
                Double
              </button>
            </div>
          </div>

          {/* HOW the spread pairs up. Only meaningful while a spread can show, so it is hidden
              under `single` rather than sitting there doing nothing. "Pages 1–2" is the original
              behaviour (an odd count leaves the last page alone); "Page 1 alone" opens like a
              printed book — a cover facing nothing, then 2–3, 4–5 … */}
          {spreadMode === "auto" && (
            <div style={menuRowStyle}>
              <span style={{ display: "flex", flexDirection: "column", gap: 1, minWidth: 0 }}>
                <span style={menuLabelStyle}>Start the spread on</span>
                <span style={menuHintStyle}>
                  {coverAlone ? "1 · 2–3 · 4–5 …" : "1–2 · 3–4 · 5–6 …"}
                </span>
              </span>
              <div style={segGroupStyle}>
                <button
                  style={segBtnStyle(!coverAlone)}
                  aria-pressed={!coverAlone}
                  onClick={() => setCoverAlone(false)}
                >
                  Pages 1–2
                </button>
                <button
                  style={segBtnStyle(coverAlone)}
                  aria-pressed={coverAlone}
                  onClick={() => setCoverAlone(true)}
                >
                  Page 1 alone
                </button>
              </div>
            </div>
          )}

          <MenuToggle
            label="Warm colours"
            hint="tint the paper warmer"
            on={warmColors}
            onChange={setWarmColors}
          />
          <MenuToggle
            label="Mini page preview"
            hint="the strip along the bottom"
            on={miniPreview}
            onChange={setMiniPreview}
          />
          <MenuToggle
            label="Hide status bar"
            hint="clock, date, battery"
            on={hideStatusBar}
            onChange={setHideStatusBar}
          />

          <div style={menuDividerStyle} />

          <div style={{ ...menuRowStyle, flexDirection: "column", alignItems: "stretch", gap: 8 }}>
            <span style={menuLabelStyle}>Page-turn animation</span>
            <div style={segGroupStyle}>
              {(
                [
                  ["slide", "Slide"],
                  ["book", "Book"],
                  ["instant", "Instant"],
                ] as const
              ).map(([value, text]) => (
                <button
                  key={value}
                  style={segBtnStyle(pageAnim === value)}
                  aria-pressed={pageAnim === value}
                  onClick={() => setPageAnim(value)}
                >
                  {text}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Recordings. Deliberately NOT gated on `chrome`: it stays mounted while open even after the
          top bar auto-hides, because unmounting it would tear down the recorder and drop a take in
          progress. It carries its own dark backdrop and ✕ (disabled mid-record), so it doesn't need
          the bar to be visible. */}
      {recordingsOpen && (
        <RecordingsPanel
          scoreId={importId}
          page={page}
          onJumpToPage={(n) => goToPage(n)}
          onClose={() => setRecordingsOpen(false)}
        />
      )}

      {/* Every page, side by side, tap to jump — the reference the user pointed at. Memoised in
          `filmstrip` so a stroke commit, which re-renders the reader synchronously on the pen's
          pointerup, cannot re-render all N page tiles underneath it and stall the next contact. */}
      {filmstrip}

      {/* --- annotation chrome ----------------------------------------------------
          The bar, the violin palette, the colour/width panel and undo all come from the
          shared `StampPalette`; the export button is the one control unique to this
          surface, so it rides in as `extra` rather than forking the bar. */}
      {!loading && !error && (
        <StampPalette
          tool={tool}
          onToolChange={setTool}
          stampSymbol={stampSymbol}
          onStampChange={setStampSymbol}
          inkColor={inkColor}
          onInkColorChange={(c) =>
            // The eyedropper samples the SCREEN, warm overlay and all -- see `unwarmPicked`.
            setInkColor(warmColors ? unwarmPicked(c) : c)
          }
          inkWidthScale={inkWidthScale}
          onInkWidthScaleChange={setInkWidthScale}
          canUndo={canUndo(history)}
          canRedo={canRedo(history)}
          onUndo={undoMarks}
          onRedo={redoMarks}
          allowText
          penMode={penMode}
          onPenModeChange={setPenMode}
          penStyle={penStyle}
          onPenStyleChange={setPenStyle}
          tapeColor={tapeColor}
          onTapeColorChange={setTapeColor}
          tapeStraight={tapeStraight}
          onTapeStraightChange={setTapeStraight}
          eraserMode={eraserMode}
          onEraserModeChange={setEraserMode}
          // Tied to the tools toggle ALONE, not the banners: the top bar and filmstrip auto-hide
          // to clear the music, but the drawing controls must stay while a tool is armed.
          hidden={!toolsOpen}
          // The dock rides WITH the banners: when the bottom filmstrip is up it sits above it, and
          // when the banners hide (a tap, or the 3s auto-hide) it drops into the freed space; the
          // top bar does the same for a top-docked bar. Both collapse to 0 when the banner is gone.
          bottomInset={chrome && showStrip ? STRIP_H : 0}
          topInset={chrome ? TOP_BAR_H : 0}
          extra={
            <button
              aria-label="Export marked PDF"
              title="Send marked PDF"
              style={exportBtnStyle}
              disabled={exporting !== null}
              // The dock's ↗ and the menu's "Export PDF…" are the same action and go to the same
              // place: the export sheet. Sending one straight to the exporter would make the
              // annotations choice depend on which button you happened to reach for.
              onClick={() => setExportSheet(true)}
            >
              {exporting ? `${exporting.done}/${exporting.total}` : <ShareIcon size={22} />}
            </button>
          }
        />
      )}

      {/* Typing a text mark. A panel rather than an input floating at the tap point: the
          tap point can sit under the keyboard, and an input that scrolls itself out of
          view is unusable exactly when it matters. */}
      {pendingText && (
        <div style={textPanelStyle(textTop)} onClick={(e) => e.stopPropagation()}>
          <input
            autoFocus
            value={textDraft}
            placeholder="poco rit."
            aria-label="Annotation text"
            style={textInputStyle}
            onChange={(e) => setTextDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitText();
              if (e.key === "Escape") setPendingText(null);
            }}
          />
          <button style={toolBtnStyle(false)} onClick={commitText} aria-label="Add text">
            <CheckIcon />
          </button>
          <button style={toolBtnStyle(false)} onClick={() => setPendingText(null)} aria-label="Cancel text">
            <CloseIcon />
          </button>
        </div>
      )}

      {exportNote && (
        <p style={hide(exportNoteStyle)} className="mono" onClick={(e) => e.stopPropagation()}>
          {exportNote}
        </p>
      )}

      {/* The pages screen — a full-screen modal in its own portal, so the reader's delicate
          gesture surface is never behind it. Non-destructive: every output is a new file. */}
      {organize && numPages > 0 && (
        <PageOrganizer
          pageCount={numPages}
          markedPages={markedDisplayPages}
          renderThumb={renderThumb}
          renderPreview={renderPreview}
          arranged={plan !== null}
          onSaveCopy={savePlanAsCopy}
          onApply={applyArrangement}
          onRestoreOriginal={restoreOriginalPages}
          onClose={() => setOrganize(false)}
        />
      )}
      {exportSheet && numPages > 0 && (
        <ExportSheet
          pageCount={numPages}
          offerMarks={markedDisplayPages.size > 0}
          // The whole sheet, as arranged: the identity in DISPLAY pages resolves through the plan.
          onExport={(marks, onProgress) => exportPlanToShare(identityPlan(numPages), marks, onProgress)}
          onClose={() => setExportSheet(false)}
        />
      )}

      {/* The floating tuner / metronome. LAST, and deliberately NOT wrapped in `hide()`: a tool
          you opened is not chrome, so tapping the page to read it full-bleed must not take the
          click away mid-passage. Each window's own ✕ is the way out. */}
      <SheetToolWindows tools={sheetTools} />
    </div>,
    document.body,
  );
}

/**
 * The marks on one raster page, as an SVG laid over its canvas.
 *
 * WHY SVG AND NOT A SECOND CANVAS: a canvas overlay would have to be re-rastered at the
 * page's device resolution on every edit and again on every resize, which is precisely the
 * cost the reader's careful memory handling exists to avoid — and it would put a
 * megapixel-scale allocation on the pointermove path. SVG re-renders declaratively from
 * the document, costs nothing to keep resident, and stays sharp at any zoom.
 *
 * The viewBox is the page's CSS PIXEL box, so every coordinate here comes from the SAME
 * `exportPdf` helpers the flattener uses, with only the box differing (screen pixels here,
 * export pixels there). That shared arithmetic is what guarantees the exported PDF matches
 * what was on screen — the two surfaces cannot drift, because there is only one
 * implementation of where a mark goes.
 */
/**
 * MEMOISED, with a contract on the caller: every prop must be identity-stable across the
 * parent's renders unless this page genuinely changed. One of these is mounted for EVERY page
 * of the document (see the portal render), so this memo is what turns a reader re-render from
 * "render 200 overlays" into "compare 200 prop sets" — and a stroke commit (flushed
 * synchronously inside pointerup) into a render of just the page it landed on. The handlers
 * therefore take `pageIndex`/`box` as ARGUMENTS (bound in fresh closures here, where only this
 * page re-renders) rather than being per-page closures built in the parent.
 */
const MarkOverlay = memo(function MarkOverlay({
  pageIndex,
  box,
  viewBox,
  marks,
  tool,
  inkColor,
  inkWidthScale,
  tapeColor,
  registerLivePath,
  onDown,
  onMove,
  onUp,
  onLeave,
}: {
  pageIndex: number;
  /** The box the MARKS are measured in — always the whole page of the file, trimmed or not. */
  box: PageBox;
  /**
   * The part of that box this page actually shows, for a trimmed page ("x y w h", in `box`
   * units). Omitted means the whole page. The SVG does the cut, so the marks themselves stay
   * in the file's coordinates and their arrays keep their identity — see `overlayFrames`.
   */
  viewBox?: string;
  marks: Mark[];
  tool: Tool;
  inkColor: string;
  inkWidthScale: number;
  tapeColor: string;
  /** Hand the parent this page's live-stroke `<path>` so it can mutate `d` imperatively. */
  registerLivePath: (pageIndex: number, el: SVGPathElement | null) => void;
  onDown: (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox) => void;
  onMove: (pageIndex: number, e: ReactPointerEvent<SVGSVGElement>, box: PageBox) => void;
  onUp: (e: ReactPointerEvent<SVGSVGElement>) => void;
  onLeave: () => void;
}) {
  const active = tool !== "select";
  return (
    <svg
      width="100%"
      height="100%"
      viewBox={viewBox ?? `0 0 ${box.width} ${box.height}`}
      preserveAspectRatio="none"
      style={{
        position: "absolute",
        inset: 0,
        // Only take touches when a tool is armed — otherwise swipes must reach the
        // scroll-snap container underneath and turn the page.
        pointerEvents: active ? "auto" : "none",
        // With a tool armed this layer is ALWAYS `touch-action: none`, for the pen AND the
        // finger. `auto` let iOS reinterpret a Pencil drag past ~1cm as a scroll and fire
        // `pointercancel`, snapping the line off — and preventDefault on pointerdown does not
        // reliably stop that on iOS, only touch-action does. `none` gives the pen its pointer for
        // the whole stroke (continuous line; never scrolls or turns a page). The finger loses its
        // native scroll here as a result, so PdfReader drives the finger's pan/pinch/page-turn by
        // hand (see `overlayNav*`) — the GoodNotes split: pen writes, finger navigates.
        touchAction: active ? "none" : "auto",
      }}
      onPointerDown={(e) => onDown(pageIndex, e, box)}
      onPointerMove={(e) => onMove(pageIndex, e, box)}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={onLeave}
      onClick={(e) => {
        if (active) e.stopPropagation();
      }}
    >
      {marks.map((m) => (
        <MarkShape key={m.id} mark={m} box={box} />
      ))}
      {/* The stroke under the finger, drawn from raw points — unsimplified, because it is not a
          document edit yet and the user must see exactly where the pen is. Rendered IMPERATIVELY:
          `d` is omitted from JSX and written via `setAttribute` on every pointermove (see the
          parent's `paintLive`), so a stroke costs zero React renders, the element is never
          remounted mid-line, and the pen's pointer capture is never dropped. Colour/width come
          from props and change only between strokes, so leaving them React-controlled is free. */}
      {/* The live path is FILLED for the fountain (a variable-width outline) and STROKED for
          everything else. `d` is written imperatively (see `paintLive`); these attributes are the
          per-tool style, React-controlled because they change only between strokes. */}
      <path
        ref={(el) => registerLivePath(pageIndex, el)}
        fill={tool === "fountain" ? inkColor : "none"}
        stroke={
          tool === "fountain"
            ? "none"
            : tool === "tape"
              ? tapeColor
              : tool === "highlighter"
                ? HIGHLIGHTER_COLOR
                : inkColor
        }
        strokeOpacity={tool === "highlighter" ? HIGHLIGHTER_ALPHA : 1}
        strokeWidth={
          (tool === "tape"
            ? TAPE_WIDTH_FRACTION
            : tool === "highlighter"
              ? HIGHLIGHTER_WIDTH_FRACTION
              : PEN_WIDTH_FRACTION) *
          inkWidthScale *
          box.height
        }
        strokeLinecap="round"
        strokeLinejoin="round"
        data-page={pageIndex}
      />
    </svg>
  );
});

/** One mark, in the page's pixel space. Placement comes entirely from `exportPdf`. */
/**
 * One mark, in the page's pixel space. Placement comes entirely from `exportPdf`.
 *
 * MEMOISED, and it is a correctness fix rather than a tidy-up. Committing a stroke updates the
 * mark store, and because `pointerup` is a discrete event React flushes that update SYNCHRONOUSLY,
 * inside the handler, before the browser gets the main thread back. Un-memoised, that commit
 * re-ran `toPath(inkPointsPx(...))` — a sanitise plus a Catmull-Rom→Bézier fit over EVERY stored
 * point of EVERY stroke on the page — for all five near pages. The cost therefore grew with how
 * much was already written, and it landed exactly as the pen came off the glass: lift and re-touch
 * quickly and the new contact began while the main thread was still blocked, which on WebKit is
 * the documented condition for a touch being handed to the scrolling thread and the page's
 * handlers being skipped. That is the reported "lift the pen and quickly write again and it
 * sometimes doesn't react".
 *
 * `mark` objects are preserved by `addMark` (a new array, the same members), and `box` only
 * changes on a relayout — so in the common case every existing shape now bails out and the commit
 * costs one new path instead of all of them.
 */
const MarkShape = memo(function MarkShape({ mark, box }: { mark: Mark; box: PageBox }) {
  const at = markPointPx(mark, box);
  if (!at) return null;

  if (mark.kind === "tape") {
    // An opaque cover-up strip: a fat, fully-opaque stroked path (round caps so the ends read as
    // torn tape, not a hard rectangle). Painted in document order, so it covers whatever was drawn
    // before it and is itself covered by anything drawn after — i.e. a pen writing ON the tape.
    const m = mark as TapeMark;
    return (
      <path
        d={toPath(inkPointsPx(m, box))}
        fill="none"
        stroke={m.color}
        strokeWidth={inkWidthPx(m, box)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }

  if (mark.kind === "ink") {
    const m = mark as InkMark;
    // A fountain stroke is a FILLED variable-width outline (SVG can't vary a stroke's width along
    // its length); everything else is a constant-width stroked centreline.
    if (m.tool === "fountain" && m.pressures) {
      return (
        <path d={fountainOutline(inkPointsPx(m, box), m.pressures, inkWidthPx(m, box))} fill={m.color} />
      );
    }
    return (
      <path
        d={toPath(inkPointsPx(m, box))}
        fill="none"
        stroke={m.color}
        strokeOpacity={m.tool === "highlighter" ? HIGHLIGHTER_ALPHA : 1}
        strokeWidth={inkWidthPx(m, box)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }

  if (mark.kind === "text") {
    const m = mark as TextMark;
    return (
      // start/central, matching drawText's textAlign "left" / textBaseline "middle" and
      // hitMarkPixel's text box. All three must agree or the eraser misses the glyphs.
      <text
        x={at.x}
        y={at.y}
        fill={MARK_INK_COLOR}
        fontFamily={MARK_FONT_FAMILY}
        fontSize={textSizePx(m, box)}
        textAnchor="start"
        dominantBaseline="central"
      >
        {m.text}
      </text>
    );
  }

  const size = stampSizePx(box);
  const art = STAMP_ART[mark.symbol];
  if (!art) return null;
  if (art.kind === "text") {
    return (
      <text
        x={at.x}
        y={at.y}
        fill={MARK_INK_COLOR}
        fontFamily={MARK_FONT_FAMILY}
        fontSize={size}
        textAnchor="middle"
        dominantBaseline="central"
      >
        {art.text}
      </text>
    );
  }
  if (art.kind === "poly") {
    return (
      <polyline
        points={art.points.map((p) => `${at.x + p.x * size},${at.y + p.y * size}`).join(" ")}
        fill="none"
        stroke={MARK_INK_COLOR}
        strokeWidth={Math.max(1, size * STAMP_STROKE_FRACTION)}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    );
  }
  // A composite glyph (articulation/ornament/navigation) — drawn by the shared SVG renderer so
  // the mark on the page matches its palette button exactly.
  return <g>{stampVectorNodes(art, at.x, at.y, size, MARK_INK_COLOR, mark.id)}</g>;
});

/** The Pencil-hover landing dot. Fixed to the viewport (the pen position is in client coords),
 *  never intercepts pointers, sits under the chrome. Everything that varies by tool — size,
 *  colour, and whether it is a filled disc or the eraser's ring — is set imperatively, so nothing
 *  here presumes a shape. */
const hoverCursorStyle: CSSProperties = {
  position: "fixed",
  left: 0,
  top: 0,
  display: "none",
  borderRadius: "50%",
  border: "none",
  background: "transparent",
  pointerEvents: "none",
  zIndex: 1001,
  willChange: "transform",
};

/** The size the hover stamp is drawn at ONCE; `showHoverCursor` scales the element from here down
 *  to the size the stamp will actually land at. Big enough that scaling stays crisp. */
const HOVER_GLYPH_ART_PX = 64;

/** The Pencil-hover stamp preview: the armed symbol, drawn in `currentColor` so one imperative
 *  `color` set tints the whole glyph. `transformOrigin` is the centre, so scaling keeps the symbol
 *  on the tip instead of walking it off. */
const hoverGlyphStyle: CSSProperties = {
  position: "fixed",
  left: 0,
  top: 0,
  display: "none",
  pointerEvents: "none",
  zIndex: 1001,
  transformOrigin: "center",
  willChange: "transform",
};

/** The reader's ground. Shared with the page-turn layer, which has to be opaque in exactly this
 *  colour to stand in for the reader while a turn plays over it. */
const READER_GREY = "#525659";

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  background: READER_GREY, // a reader grey, so page edges read against it
  overflow: "hidden",
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 12px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
};

/**
 * The scroll container, laid out along whichever axis the player turns pages on.
 *
 * While a tool is armed the container stops snapping and stops scrolling on touch. Without
 * that, a drawing gesture and a page turn compete for the same drag: iOS resolves the
 * ambiguity in favour of the scroller, so strokes died a few pixels in and the page slid
 * instead. Page turning stays available through the tool switch back to "Read", which is
 * one tap — and the page counter still tracks whatever scrolling does happen.
 *
 * KNOWN GAP, deliberately not fixed here. This freezes for EVERY armed tool, including the
 * tap-placed ones (stamp, text) that own no drag and therefore have nothing to protect — so on a
 * Pencil-less device, arming the text tool costs you page turning until you switch back to ✋.
 * Exempting them means either re-enabling native scroll (which does nothing while zoomed, where
 * `scrollLocked` forces `touch-action: none` anyway) or routing them through the synthetic
 * navigator (which mis-counts a resting palm as a pinch and blocks placement). Both were tried
 * and reverted; the real fix is to filter pen/palm pointers before counting, which is a larger
 * change than this bug warrants.
 *
 * `scrollLocked` does the same for zoom: a snapping, scrolling container fights a two-finger
 * pinch or a one-finger pan, so once the reader leaves fit (or while a pinch is in flight)
 * snapping AND native scroll go off and the transform owns the surface. At fit it is false,
 * so a one-finger swipe turns the page exactly as it always did.
 */
const pagesStyle = (
  horizontal: boolean,
  drawing: boolean,
  scrollLocked: boolean,
  penSeen: boolean,
  handTurn: boolean,
): CSSProperties => {
  // A finger-only user still needs the container FROZEN while a tool is armed, or a drawing
  // gesture and a page turn fight over the same drag (iOS gives it to the scroller). But once a
  // Pencil is in use the finger is meant to scroll — the pen draws on the overlay above, whose
  // captured, preventDefault-ed pointer does not scroll — so the container keeps snapping and
  // scrolling even with a tool armed. That is the GoodNotes split: pen writes, finger navigates.
  // Any armed tool freezes NATIVE panning. touch-action is resolved by WebKit at the START of a
  // touch sequence, so this must be declarative — setting it in pointerdown is already too late
  // for that gesture, which is why a Pencil could still drag the snap scroller and turn the page
  // out from under a stroke. `fingerDrawLock` deliberately left it scrollable once a Pencil was in
  // use, trusting the pen's captured pointer not to scroll; iOS does not honour that.
  //
  // SNAP IS LEFT ON. It is not what steals the gesture — touch-action is — and keeping it means the
  // finger's manual drag (overlayNav writes scrollTop directly) still SNAPS to a page on release,
  // which is the page-turn feel worth protecting. Only a zoomed pan turns snapping off.
  // `handTurn` freezes native panning for the same reason an armed tool does, but for the OTHER
  // half of the split: with `book`/`instant` the reader owns the page turn (see `handTurn` in the
  // component), so the native scroll must be out of the way or WebKit's momentum would run the
  // turn before the synthetic navigator ever saw the release. Declarative for the same reason —
  // touch-action is resolved when the touch STARTS.
  void penSeen; // the split now lives in touch-action alone; see above
  return {
  width: "100%",
  height: "100%",
  display: horizontal ? "flex" : "block",
  overflowX: horizontal ? "auto" : "hidden",
  overflowY: horizontal ? "hidden" : "auto",
  scrollSnapType: scrollLocked ? "none" : horizontal ? "x mandatory" : "y mandatory",
  touchAction: drawing || scrollLocked || handTurn ? "none" : "auto",
  WebkitOverflowScrolling: "touch",
  userSelect: "none",
  WebkitUserSelect: "none",
  };
};

const centerStyle: CSSProperties = {
  position: "absolute",
  top: "50%",
  left: "50%",
  transform: "translate(-50%, -50%)",
  color: "#fff",
  zIndex: 1001,
};

/** A button in the shared tool bar's `extra` slot — sized to match its own controls. */
const exportBtnStyle: CSSProperties = {
  minWidth: TOUCH_TARGET_PX,
  height: TOUCH_TARGET_PX,
  padding: "0 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "transparent",
  color: "#fff",
  fontSize: 17, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
};

const toolBtnStyle = (on: boolean): CSSProperties => ({
  minWidth: 40,
  height: 40,
  padding: "0 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: on ? "#fff" : "transparent",
  color: on ? "#111" : "#fff",
  fontSize: 16, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

/**
 * The type-a-text-mark panel, lifted clear of the software keyboard.
 *
 * Docked under the TOP BAR, at the opposite end of the screen from the keyboard — see
 * `keyboardInset.ts`. It used to sit above the bottom edge and be lifted once the keyboard was
 * measured, which is precisely the strip the keyboard lands on: WebKit scrolled the fixed reader
 * up to reveal the field before any measurement could arrive, showing the app underneath, then
 * animated back once the panel moved. Up here there is nothing to reveal, so nothing moves.
 *
 * `top` is the offset BELOW the safe-area inset, normally `TEXT_PANEL_TOP_PX`.
 */
const textPanelStyle = (top: number): CSSProperties => ({
  position: "absolute",
  top: `calc(env(safe-area-inset-top, 0px) + ${top}px)`,
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1003,
  display: "flex",
  alignItems: "center",
  gap: 6,
  padding: "8px 10px",
  borderRadius: 12,
  background: "rgba(0,0,0,.85)",
  maxWidth: "94vw",
});

const textInputStyle: CSSProperties = {
  minWidth: 180,
  height: 36,
  padding: "0 10px",
  borderRadius: 8,
  border: "1px solid rgba(255,255,255,.3)",
  background: "rgba(255,255,255,.08)",
  color: "#fff",
  fontSize: 16, // px on purpose: 16px keeps iOS from zooming the page on focus
};

const exportNoteStyle: CSSProperties = {
  position: "absolute",
  bottom: "calc(env(safe-area-inset-bottom, 0px) + 68px)",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1001,
  maxWidth: "88%",
  fontSize: "0.75rem",
  color: "#fff",
  background: "rgba(0,0,0,.7)",
  padding: "6px 12px",
  borderRadius: 8,
  textAlign: "center",
  transition: "opacity .2s",
};

/**
 * The top bar. Full-width and edge-anchored like `FullscreenScore`'s bottom bar, rather than the
 * floating pills this replaced — a strip of controls reads as a place you can act, where two
 * unrelated circles in opposite corners did not.
 */
/** The way back from a page that would not draw — see the error line. */
const retryBtnStyle: CSSProperties = {
  font: "inherit",
  padding: "2px 8px",
  marginLeft: 4,
  borderRadius: 999,
  border: "1px solid currentColor",
  background: "transparent",
  color: "inherit",
  cursor: "pointer",
};
const renderErrorStyle: CSSProperties = {
  position: "absolute",
  bottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  left: "50%",
  transform: "translateX(-50%)",
  zIndex: 1001,
  maxWidth: "88%",
  fontSize: "0.75rem",
  color: "#fff",
  background: "rgba(140,0,0,.75)",
  padding: "6px 12px",
  borderRadius: 8,
  textAlign: "center",
  transition: "opacity .2s",
};

/** Total height the filmstrip occupies, so the tool bar above it can clear it. */
const STRIP_H = THUMB_TILE_H + 18;

/** Approximate height of the top bar, so a TOP-docked tool bar clears it while the chrome is up.
 *  A little generous — the bar sits just under the top bar, not touching it. */
const TOP_BAR_H = 56;

/**
 * The filmstrip. Edge to edge along the bottom, scrolled sideways, over its own scrim so the
 * tiles read against the music behind them.
 *
 * `touchAction: pan-x` is deliberate: the reader underneath is a snap scroller on one axis or the
 * other, and without pinning the strip to its own axis a slightly diagonal drag along the tiles
 * gets claimed by the page container and turns the page instead of scrubbing.
 */
const stripStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  height: STRIP_H,
  zIndex: 1002,
  display: "flex",
  alignItems: "center",
  gap: THUMB_TILE_GAP,
  padding: `6px 8px calc(env(safe-area-inset-bottom, 0px) + 6px)`,
  overflowX: "auto",
  overflowY: "hidden",
  touchAction: "pan-x",
  WebkitOverflowScrolling: "touch",
  overscrollBehavior: "contain",
  background: "rgba(0,0,0,.62)",
  transition: "opacity .2s",
};

/** One page tile. The current SCREEN's tiles carry the outline, matching the reference. */
const thumbTileStyle = (current: boolean, box: PageBox | undefined): CSSProperties => ({
  position: "relative",
  flex: "0 0 auto",
  width: thumbTilePx(box) - THUMB_TILE_GAP,
  height: THUMB_TILE_H,
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 2,
  // A ring rather than a fill: the tile's job is to show the music, so the selection must sit
  // around it and never over it.
  border: current ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.25)",
  background: "#fff",
  color: "#555",
  fontSize: "0.6875rem",
  cursor: "pointer",
  overflow: "hidden",
});

const thumbImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  // The tile is a jump target; a long-press should not offer to save the page image.
  pointerEvents: "none",
};

/** Shown until the page's thumbnail has been generated, so a tile is never blank. */
const thumbNumStyle: CSSProperties = {
  color: "#888",
  fontSize: "0.75rem",
};

const thumbBookmarkStyle: CSSProperties = {
  position: "absolute",
  top: 1,
  right: 2,
  fontSize: 10, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  color: "#f5a623",
  textShadow: "0 0 2px rgba(0,0,0,.6)",
  pointerEvents: "none",
};

const topBarStyle: CSSProperties = {
  position: "absolute",
  top: 0,
  left: 0,
  right: 0,
  zIndex: 1002,
  display: "flex",
  alignItems: "center",
  gap: 4,
  padding: "8px 10px",
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 8px)",
  background: "rgba(0,0,0,.62)",
  transition: "opacity .2s",
  // Fully loaded — a bookmarked scan, both jump chevrons, write, tuner, metronome, record,
  // settings — the bar wants more width than a phone has. The title shrinks to an ellipsis
  // first (it is `minWidth: 0`), and past that the bar itself scrolls rather than pushing ⚙
  // off the edge where it cannot be reached at all. Vertical stays clipped: it is one row.
  overflowX: "auto",
  overflowY: "hidden",
  scrollbarWidth: "none",
};

/** The title block takes the slack, so the buttons sit at the two ends whatever the title's
 *  length — and a long IMSLP title truncates instead of pushing the controls off screen. */
const topBarTitleStyle: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  lineHeight: 1.2,
};

/** The name, as a tap-to-rename button styled to read as plain title text (no button chrome),
 *  still truncating with an ellipsis when the title is long. */
const topBarNameBtnStyle: CSSProperties = {
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  color: "#fff",
  fontSize: "0.875rem",
  fontFamily: "inherit",
  background: "transparent",
  border: "none",
  padding: 0,
  margin: 0,
  cursor: "pointer",
};

/** The rename field, shown in place of the name button while editing. */
const topBarNameInputStyle: CSSProperties = {
  maxWidth: "100%",
  width: "min(60vw, 360px)",
  color: "#fff",
  fontSize: 16, // px on purpose: 16px keeps iOS from zooming the page on focus (a control, not a label)
  fontFamily: "inherit",
  textAlign: "center",
  padding: "1px 8px",
  borderRadius: 8,
  border: "1px solid rgba(255,255,255,.55)",
  background: "rgba(255,255,255,.14)",
  outline: "none",
};

const topBarPageStyle: CSSProperties = {
  color: "rgba(255,255,255,.7)",
  fontSize: "0.75rem",
};

/** Bar buttons. Same white-fill/dark-glyph "on" idiom as `StampPalette`, so a pressed control
 *  means the same thing in both bars. `TOUCH_TARGET_PX` is the shared minimum. */
const barBtnStyle = (on: boolean): CSSProperties => ({
  minWidth: TOUCH_TARGET_PX,
  height: TOUCH_TARGET_PX,
  padding: "0 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: on ? "#fff" : "transparent",
  color: on ? "#111" : "#fff",
  fontSize: 18, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

// --- reader settings menu ----------------------------------------------------
// The card itself, its rows and its switches live in `reader/readerMenu.tsx` — the SCORE reader
// hangs the same menu off its own ⚙, and one implementation is what keeps the two readers' menus
// from drifting apart. Only the contents differ here (a scan crops and re-orders; a score
// re-engraves), which is the difference between the documents, not between the readers.

/** Floating exit button for performance mode — always visible, even with the chrome hidden. */
const perfExitStyle: CSSProperties = {
  position: "absolute",
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  right: "calc(env(safe-area-inset-right, 0px) + 12px)",
  zIndex: 1004,
  width: 40,
  height: 40,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "rgba(0,0,0,.5)",
  color: "#fff",
  fontSize: 18, // px on purpose: an icon slot, not text — the glyphs size themselves, and scaling the slot tips the row out of line
  lineHeight: 1,
  cursor: "pointer",
};

/**
 * The warm-paper tint. A full-viewport amber layer in `multiply` blend: white paper is
 * multiplied toward cream, black notation stays black (×amber = black), so it warms the
 * ground without muddying the ink. Sits above the pages and below the chrome, taking no
 * pointer events. Fixed to the viewport so it still covers a page mid-zoom.
 */
const warmOverlayStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1001,
  pointerEvents: "none",
  background: WARM_TINT,
  mixBlendMode: "multiply",
};

