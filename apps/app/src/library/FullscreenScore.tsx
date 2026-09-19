import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import {
  ScoreView,
  type AnnotationProps,
  type DerivedSizeInfo,
  type ScoreViewHandle,
} from "../omr/ScoreView.tsx";
import { PerPageScoreView, type PerPageScoreHandle } from "./PerPageScoreView.tsx";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { fetchListenTimeline } from "../live/listenParts.ts";
import { partLabels } from "./partLabels.ts";
import { makeScrubBeat } from "./scrubCursor.ts";
import {
  makePerfClock,
  performanceBeats,
  resolveTempoMap,
  type PlayTimeline,
} from "../live/timeline.ts";
import {
  ArrowUpRightIcon,
  ArrowsHorizontalIcon,
  ArrowsVerticalIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  GearIcon,
  PauseIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  RecorderIcon,
  StarIcon,
} from "../ui/icons.tsx";
import { type AnalyzeTarget, type ScorePart } from "../api/client.ts";
import { markScoreId } from "./layout/readerGeometry.ts";
import {
  ENGRAVING_SIZES,
  FROZEN_PAGE_ASPECT,
  unitsForSize,
  type EngravingSizeKey,
} from "./layout/frozenLayout.ts";
import { nextBookmark, useBookmarks } from "./bookmarks.ts";
import {
  MenuSegmented,
  MenuToggle,
  menuActionLabelStyle,
  menuActionRowStyle,
  menuBackRowStyle,
  menuChevronStyle,
  menuDividerStyle,
  menuHintStyle,
  menuPanelStyle,
} from "./reader/readerMenu.tsx";
import { SheetToolButtons, SheetToolWindows, useSheetTools } from "./reader/sheetTools.tsx";
import { loadScoreSize, saveScoreSize } from "./layout/scoreSize.ts";
import { isEmptyOverrides, loadOverrides, serializeOverrides } from "./layout/breakOverrides.ts";
import { loadReaderMode, resolveReaderMode, saveReaderMode } from "./layout/readerMode.ts";
import { PAGES_PER_ROW, leftPageOfRow, rowOfPage, sharesSpread } from "./layout/spreadRows.ts";
import { PedalSettingsPanel } from "./reader/PedalSetup.tsx";
import { PEDAL_CHAIN_MS, usePagePedal, usePedalPrefs } from "./reader/usePagePedal.ts";
import { pageRangeLabel } from "./layout/pageRange.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { useReaderPrefs, WARM_TINT, unwarmPicked } from "../state/useReaderPrefs.ts";
import { WRITER_DEFAULT_TOOL, type AnnotTool } from "./layout/penRouting.ts";
import { syncPenModeForOpen } from "./layout/penPresence.ts";
import { TOUCH_TARGET_PX, type EraserMode, type PenStyle } from "./annot/StampPalette.tsx";
import { addMark, canRedo, canUndo, removeMarks, replaceMarks, spliceMarks, useAnnot } from "./annot/markDoc.ts";
import { migratePixelMarks, type MigrateResult } from "./annot/markMigrate.ts";
import { PEN_COLOR, TAPE_COLOR, TEXT_SIZE_FRACTION } from "./annot/exportPdf.ts";
import { KEYBOARD_DISMISS_MS, TEXT_PANEL_TOP_PX, textPanelTop } from "./keyboardInset.ts";
import { RecordingsPanel } from "./RecordingsPanel.tsx";
import { layoutKey, useRecordings } from "./recordings.ts";
import { useMarksFullscreenReader } from "../state/useFullscreenReader.ts";
import type { Anchor, StampSymbol } from "./annot/types.ts";
import { libraryDialogCopy } from "./dialogCopy.ts";
import { appLocale } from "../i18n.ts";
import { useBackButton } from "../ui/hardwareBack.ts";
import { useTf } from "../i18n.ts";

/** The confirmation copy for the active locale. Read per call rather than once at
 *  module load: the player can change language while the reader is open. */
const copy = () => libraryDialogCopy(appLocale());

/**
 * Full-screen sheet-music reader for a library piece.
 *
 * WHAT THIS IS (and why it is so much smaller than it once was). The reader used to own its own
 * OpenSheetMusicDisplay engine — a second, parallel implementation of everything `ScoreView`
 * already does. It now RENDERS THROUGH `ScoreView` (one frozen engraving, pinch-zoomed by a
 * viewport transform, page-frame ink, page-break lock — all device-proven), and owns only what
 * `ScoreView` does not: the immersive shell, and the playback transport.
 *
 * THE CHROME COPIES `PdfReader`, deliberately. Same top bar (close · title + page counter ·
 * bookmarks · write · record · ⚙), same settings menu hanging off that ⚙ (`reader/readerMenu.tsx`,
 * shared so the two can't drift), same bottom banner anchored to the bottom edge with a
 * tap-to-jump filmstrip, same tap-anywhere-to-toggle with the same 3s auto-hide and the same
 * 200ms opacity fade — so the two kinds of sheet music in the library read as ONE reader with one
 * habit set. Warm paper, the mini page preview, the hidden status bar and performance mode are
 * that reader's too, off the same prefs (`useReaderPrefs`), because how a player likes to read is
 * a property of the player and not of which kind of file is open.
 *
 * What is different is exactly what a score can do that a picture cannot: the bottom banner
 * carries a playback transport (play/pause + scrubber on the performance clock, a part picker for
 * multi-part scores, and Play along into live grading), and the menu carries the re-engraving
 * choices — note size, per-page sizing, page turns, the MusicXML back out — where the scan
 * reader's carries crop, page organizing and PDF export.
 *
 * TAPS TOGGLE CHROME, NOT SEEK — the one behavior that departs from the inline reader. Both
 * gestures want the same tap, and this surface resolves it the way every PDF/video surface the
 * audience uses does: a tap flips the chrome; seeking is dragging the playback line (still live,
 * `ScoreView`'s own gesture) or the scrubber. `seekOnTap={false}` is that decision, and
 * `ScoreView` stops the propagation of a line-drag's trailing click so dropping the line never
 * doubles as a chrome toggle.
 *
 * BEATS vs SECONDS: the score cursor tracks the WRITTEN PAGE (a notation beat — jumps back on
 * a repeat, from `onBeat`) while the transport tracks the PERFORMANCE CLOCK (elapsed seconds,
 * monotonic, from `onTime`). They are deliberately two different quantities from two different
 * callbacks. Both now tick continuously: the cursor beat used to step note by note, which left
 * the line parked on the first half of a tie for the whole sustain instead of moving onto the
 * notehead it is tied to.
 */

/** Same auto-hide the PDF reader uses — one habit, both readers. */
const CHROME_AUTOHIDE_MS = 3000;
/** Window in which a second tap means ZOOM, not another chrome toggle — PdfReader's 300ms. */
const DOUBLE_TAP_MS = 300;
/** Filmstrip tile height, matching `PdfReader`'s strip so the two readers' bottoms rhyme. */
const THUMB_TILE_H = 92;
const THUMB_TILE_GAP = 4;
/**
 * Pages past this many get a numbered tile instead of a picture. Each thumbnail retains the
 * page's full serialized SVG in a blob for the reader's lifetime — fine for the etudes and
 * sonata movements this audience reads, but a symphony movement would pin tens of MB on a
 * device this app already has to nurse past jetsam (see the PDF reader's thumbnail caps). A
 * numbered tile still jumps; only the preview is given up, exactly `PdfReader`'s placeholder.
 */
const MAX_THUMB_PAGES = 24;
/**
 * The top bar's height over the sheet, handed to the palette as `paletteTopInset` so a
 * top-docked `StampPalette` clears the bar instead of sitting buried under it (the bar is
 * pinned visible for all of marking mode). 48px touch targets + 2×8px padding.
 */
const TOP_BAR_H = 64;

/**
 * The stamp a fresh reader offers — a bow direction, matching `PdfReader` and `ScoreView` so the
 * surfaces open the same way. Bowings are what a string player marks first; a fingering is chosen
 * per passage.
 */
const DEFAULT_STAMP: StampSymbol = "bowDown";

/** Ids need only be unique within one document; `randomUUID` is absent in older WebViews. Same
 *  shape as `PdfReader`'s and `MarkOverlay`'s — the marks they produce share one document. */
const newMarkId = (): string =>
  typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

/** How long the piece actually PLAYS, in seconds — repeats expanded, each section at its own
 *  tempo. (The written length would under-report a piece with repeats.) */
function performanceSeconds(tl: PlayTimeline, tempoMap?: [number, number][]): number {
  const map = resolveTempoMap(tl, tempoMap);
  return makePerfClock(tl, map)(performanceBeats(tl));
}

/** m:ss, the way a player expects to read a duration. */
function fmtTime(s: number): string {
  const t = Math.max(0, Math.round(s));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

export function FullscreenScore({
  musicXmlUrl,
  listen,
  drillUnits,
  downloadUrl,
  saved = true,
  onSave,
  reviewPageTurnsOnOpen = false,
  onPlayAlong,
  onClose,
}: {
  musicXmlUrl: string;
  /** What the in-reader Listen button should play. */
  listen: {
    target: AnalyzeTarget;
    title: string;
    tempoMap?: [number, number][];
    /**
     * A timeline the caller already has, for a piece the SERVER cannot supply one for
     * — a generated fundamentals sheet is built on this device and has no `source:id`
     * to fetch. Given one, the reader never asks the network: Listen sounds it and the
     * transport measures it. Absent (every server-backed piece) is unchanged.
     */
    timeline?: PlayTimeline;
  };
  /**
   * Engrave at THIS page width instead of the size preset — for a generated drill,
   * whose two or three bars are otherwise tiny notes marooned on a full A4 reading
   * page (the size presets are calibrated for real repertoire, and even XL is 1.2x
   * off what a drill wants). `scales/scaleEngraving.ts` computes the number and says
   * why a zoom cannot do this job.
   *
   * A DEFAULT, not a lock: the moment the player picks a note size themselves — or
   * has already picked one for this score — their choice wins and this is ignored.
   */
  drillUnits?: number;
  downloadUrl: string;
  /**
   * Is this piece IN the user's library (repertoire / offline / their own upload)?
   *
   * False = a PREVIEW of a piece they haven't saved: reading, zooming, the transport and the
   * filmstrip all work, but the practice surfaces stand down — no Play along, no ✎ mark-up
   * (the annotation layer isn't even mounted, so a Pencil landing on the sheet reads instead
   * of arming a writer). Saving is what makes a piece yours to practice and write on.
   */
  saved?: boolean;
  /**
   * Save this piece to the library (offline pin + repertoire when signed in). Shown as the
   * top bar's CTA while `saved` is false — the preview's one way to become a practice piece
   * without leaving the reader. Resolves true on success; the parent flipping `saved` is
   * what dismisses the button and brings ✎ / Play along in.
   */
  onSave?: () => Promise<boolean>;
  /**
   * Open with the page-turns panel showing — the save-time step: a save from the DETAIL
   * page lands here so the fresh piece's default turns (publisher's or computed, with
   * provenance) are shown for a one-glance accept. Closing the panel IS accepting; nothing
   * is gated on it. A save from the reader's own top bar does the same without this prop.
   */
  reviewPageTurnsOnOpen?: boolean;
  /** Leave the reader for the live play-along screen. */
  onPlayAlong: () => void;
  onClose: () => void;
}) {
  const tf = useTf();
  useBackButton(onClose); // Android Back closes the reader, like Escape and the ✕
  // Tell the app shell it is covered, so the studio's practice clock can follow
  // you in here — the bars it normally speaks through are all underneath us.
  useMarksFullscreenReader();
  const listenRef = useRef<ListenHandle>(null);
  const scoreRef = useRef<ScoreViewHandle>(null);
  /** The div the reader fills — also where the filmstrip finds the engraved page SVGs. */
  const fillRef = useRef<HTMLDivElement>(null);

  /**
   * Which reader is mounted: the per-page one (each page engraved at its OWN note size, so every
   * page fills itself) or the single frozen engraving. They are interchangeable now — same chrome,
   * page turns, spread, ink, cursor, drag-seek and ink migration — so this is purely about which
   * layout a piece deserves.
   *
   * THE DEFAULT IS THE POINT (Ken's rule). Per-page sizing only differs from one engraving when the
   * pages hold DIFFERENT numbers of measures, which is exactly what hand-editing the page turns
   * creates: an 8-bar page and a 15-bar page at one size leaves the sparse one half blank. So a
   * piece whose turns the user has edited opens per-page, and a piece on OSMD's own pagination —
   * where every page already fills at one size — opens on the device-proven single engraving. Read
   * from the same storage both readers persist turns to, so the choice matches the piece on OPEN.
   *
   * The ▤ toggle remains as an override (either layout, any piece) and RECORDS the choice against
   * the piece, because pixel ink is exact only against the layout it was drawn on — see
   * `readerMode.ts`, which owns the whole resolution rule and its legacy-ink exception.
   *
   * Resolved twice, by design: once here from what is known synchronously, and once when the marks
   * land (the effect below). `resolveReaderMode` only ever changes its mind in the legacy-ink case.
   */
  /**
   * The piece's stable identity — the SAME key the marks are stored under. The reader mode must
   * share it, because what the mode protects is layout-exact ink: `markScoreId` exists precisely
   * because the MusicXML URL "carries query parameters and can differ per fetch", so keying the
   * mode by URL would lose it while the ink it belongs to persists — and the piece would reopen
   * on the other layout with its drawings shifted. (Page turns are a separate, pre-existing
   * URL-keyed store; losing those only ever costs the per-page default, which is safe.)
   */
  const scoreId = markScoreId(listen.target);
  const openRecordings = useRecordings((s) => s.open);
  const recordingCount = useRecordings((s) => (s.scoreId === scoreId ? s.list.length : 0));
  /**
   * Bookmarked pages — the PDF reader's store and its ★, on a score. Keyed by the same `scoreId`
   * the marks and the takes use, so everything a player leaves on a piece is filed together.
   * `bookmarks.ts` counts pages from ONE (it is the number printed in the bar); this reader counts
   * from zero internally, which is what `pageNum`/`goToPage` below translate between.
   */
  const bookmarks = useBookmarks((s) => s.pages);
  const openBookmarks = useBookmarks((s) => s.open);
  const toggleBookmark = useBookmarks((s) => s.toggle);
  useEffect(() => {
    openRecordings(scoreId);
    openBookmarks(scoreId);
  }, [scoreId, openRecordings, openBookmarks]);

  const [perPage, setPerPage] = useState(
    () =>
      resolveReaderMode({
        stored: loadReaderMode(scoreId),
        hasCustomTurns: !isEmptyOverrides(loadOverrides(musicXmlUrl)),
        hasPixelInk: false, // not knowable yet — the effect below corrects this one case
      }) === "perPage",
  );
  const perPageRef = useRef<PerPageScoreHandle>(null);

  // --- chrome (the PDF reader's state machine) -----------------------------------------
  const [chrome, setChrome] = useState(true);
  /** Pending single-tap chrome toggle, cancellable by a second tap (= double-tap zoom). */
  const tapTimerRef = useRef(0);
  useEffect(() => () => window.clearTimeout(tapTimerRef.current), []);
  /**
   * What the reader below is showing: how many pages, which one is under the viewport, and whether
   * it is arranged as a two-up SPREAD. `current` is always a single page — a spread reports its
   * LEFT leaf — so `spread` is what tells the counter's filmstrip that the facing leaf is on screen
   * beside it (see the strip's `sharesSpread`).
   */
  const [pageInfo, setPageInfo] = useState({ count: 0, current: 0, spread: false });

  /**
   * The ⚙ menu — `PdfReader`'s, down to the two pages (a main list, and a Display sub-panel for
   * how the sheet is drawn).
   *
   * WHY THE SCORE READER NEEDED IT. Its top bar had grown to eight unlabelled glyphs — a letter
   * that cycled note sizes, ⧉, ▤, ⤵, ⤓ — while the scan reader put the same KINDS of choice
   * behind ⚙ with words beside them. Two readers of the same library, two vocabularies. The bar
   * now carries what the PDF reader's carries (leave · where you are · mark your place · write ·
   * record) and everything else moved in here, where it can say what it does.
   */
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsView, setSettingsView] = useState<"main" | "display" | "pedal">("main");
  /** Only for the menu row's "on"/"off" hint — the listener reads the store itself. */
  const pedalOn = usePedalPrefs((s) => s.map.on);
  /** The floating tuner / metronome windows — the scan reader's, from `reader/sheetTools.tsx`.
   *  Not a popover off the bar: they move, and they stay put over the page. */
  const sheetTools = useSheetTools();
  /**
   * Performance mode: while it is on, a tap on the sheet no longer toggles the chrome, so a
   * player turning pages mid-piece can't summon the bars over the music by accident. The one way
   * out is the floating ✕ (`perfExitStyle`), which is deliberately always visible.
   */
  const [performanceMode, setPerformanceMode] = useState(false);
  const performanceModeRef = useRef(false);
  performanceModeRef.current = performanceMode;
  useEffect(() => {
    if (performanceMode) setChrome(false);
  }, [performanceMode]);

  /**
   * Page-turn axis — device-global, shared with the PDF reader and Settings (`useSheetPrefs`).
   * Both score readers already lay their pages out along it; this is just the place to change it
   * without leaving the piece, exactly as the PDF reader's menu offers.
   */
  const direction = useSheetPrefs((s) => s.direction);
  const setDirection = useSheetPrefs((s) => s.setDirection);
  /**
   * Display prefs, the SAME store the PDF reader reads (`useReaderPrefs`) — warm paper, the mini
   * page preview and the iOS status bar are properties of how this player likes to read, not of
   * which kind of file is open, so a scan and a score must not disagree about them.
   */
  const warmColors = useReaderPrefs((s) => s.warmColors);
  const miniPreview = useReaderPrefs((s) => s.miniPreview);
  const hideStatusBar = useReaderPrefs((s) => s.hideStatusBar);
  const setWarmColors = useReaderPrefs((s) => s.setWarmColors);
  const setMiniPreview = useReaderPrefs((s) => s.setMiniPreview);
  const setHideStatusBar = useReaderPrefs((s) => s.setHideStatusBar);
  const pageAnim = useReaderPrefs((s) => s.pageAnim);
  const setPageAnim = useReaderPrefs((s) => s.setPageAnim);

  // Hide the native iOS status bar while reading, if the player asked for it — `PdfReader`'s
  // effect verbatim, including the cleanup that shows it again whether the toggle went off or the
  // reader unmounted, so a full-bleed page never leaks out of the reader.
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

  // --- landscape mode (the Newzik fork: two-page spread vs half-page width-fill) --------
  const landscapeSpread = useSheetPrefs((s) => s.landscapeSpread);
  const setLandscapeSpread = useSheetPrefs((s) => s.setLandscapeSpread);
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

  // --- save-from-the-reader (preview only — see `onSave`) -------------------------------
  const [saveBusy, setSaveBusy] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  // The save-time page-turn step, when the save happened on the detail page. Dispatched to whichever
  // reader is mounted — hardcoding `scoreRef` silently did nothing for a piece that opens per-page.
  useEffect(() => {
    if (reviewPageTurnsOnOpen) (perPage ? perPageRef.current : scoreRef.current)?.openPageTurns();
    // Mount-time intent only — a later prop flip has no one to show it to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- playback transport --------------------------------------------------------------
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  const [playing, setPlaying] = useState(false);
  const playingRef = useRef(false);
  playingRef.current = playing;
  // The score's instrument parts, and which of them to sound (empty = all).
  const [scoreParts, setScoreParts] = useState<ScorePart[]>([]);
  const [chosenParts, setChosenParts] = useState<number[]>([]);
  const partNames = partLabels(scoreParts);
  // Elapsed seconds on the PERFORMANCE clock (ListenButton's onTime) — monotonic through repeats.
  const [playSec, setPlaySec] = useState(0);
  const [scrub, setScrub] = useState<number | null>(null); // seconds; non-null while dragging
  const scrubbingRef = useRef(false);
  /**
   * State mirror of `scrubbingRef`, because the auto-hide pin must engage when the finger LANDS
   * on the scrubber. `scrub` goes non-null only on the first value CHANGE, so pinning on it alone
   * let the 3s timer expire under a finger that was still aiming — the banner faded mid-grab and
   * the rest of the drag drove an invisible slider (iOS keeps delivering the touch to the element
   * it started on). A ref can't re-run the effect; this can. Cleared where the ref is cleared.
   */
  const [scrubbing, setScrubbing] = useState(false);
  /**
   * The score cursor's beat, handed to `ScoreView` as `cursorBeat`. Driven by playback (`onBeat`,
   * ~30×/s — a position in the music, not a note index) while sounding, by dragging the line on
   * the score (`onSeekBeat`) while stopped, and by a finger on the transport's scrubber
   * (`dragScrub`, which reads that clock back onto the page). Never set to null — the line stays
   * put as a place-marker when playback stops, which is also the handle you grab to seek.
   */
  const [beat, setBeat] = useState<number>(0);

  // --- annotation ----------------------------------------------------------------------
  /**
   * Marking mode. The ✎ in the top bar toggles it (exactly `PdfReader`'s pencil button). While
   * on, the bottom banner stands down — `ScoreView` renders the shared `StampPalette`, and the
   * two must not fight for the bottom edge — and the chrome is PINNED open (see the auto-hide
   * effect): with a writer armed the marks layer swallows every tap, so a hidden top bar could
   * never be summoned back and ✕/✎ would be unreachable. The palette gate is which callbacks we
   * pass: `ScoreView` shows its palette only when the stamp/color callbacks are present, so
   * passing them only while marking is what toggles it — while `onToolChange` is ALWAYS passed,
   * so a Pencil landing on the sheet can arm the writer and enter this mode on its own.
   */
  const [annotating, setAnnotating] = useState(false);
  const [tool, setTool] = useState<AnnotTool>("select");
  const [stampSymbol, setStampSymbol] = useState<StampSymbol>(DEFAULT_STAMP);
  const [inkColor, setInkColor] = useState<string>(PEN_COLOR);
  // The rest of the palette, for `PdfReader` parity — the same four `useState`s that reader
  // keeps: pen style (ballpoint/fountain), the tape strip's colour and straightness, and the
  // width slider (a multiplier over each tool's default).
  const [penStyle, setPenStyle] = useState<PenStyle>("ball");
  const [tapeColor, setTapeColor] = useState<string>(TAPE_COLOR);
  const [tapeStraight, setTapeStraight] = useState(false);
  const [inkWidthScale, setInkWidthScale] = useState(1);
  /** What the eraser takes — the whole stroke, or only what it is dragged over. */
  const [eraserMode, setEraserMode] = useState<EraserMode>("stroke");
  /**
   * A text note being typed: WHERE it goes (the anchor the tap produced) and the words so far. Two
   * pieces of state rather than a mark in the document, because a note with no words is not a mark —
   * cancelling must leave nothing behind, and the undo history must see one entry, not a placeholder
   * plus an edit. `PdfReader`'s flow exactly, so the two readers type notes the same way.
   */
  const [pendingText, setPendingText] = useState<Anchor | null>(null);
  const [textDraft, setTextDraft] = useState("");
  /**
   * Where the composer sits, and the scroll pin that keeps this FIXED overlay where it belongs.
   * Both are `PdfReader`'s, for the failure `keyboardInset.ts` documents: a focused input near the
   * bottom makes WKWebView scroll its own view to reveal it, which carries the whole fixed reader
   * up and shows the app through underneath. Docking the composer under the TOP BAR — which is
   * where `TEXT_PANEL_TOP_PX` puts it, before the field is ever focused — leaves WebKit nothing to
   * reveal; the measurement only re-seats it on a screen too short to hold it clear, and the pin
   * undoes a document scroll if one happens.
   */
  /**
   * Performance recordings — the SAME store and panel the PDF reader uses, keyed by this piece's
   * stable `scoreId`, so a take recorded against a score sits beside the ones recorded against a
   * scan. Opening the store here (idempotent) lets the top bar show a take count without mounting
   * the panel.
   */
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [textTop, setTextTop] = useState(TEXT_PANEL_TOP_PX);
  const pinUntilRef = useRef(0);
  const pinToRef = useRef(0);
  /**
   * Undo a keyboard-avoidance scroll the instant it lands. Registered for the reader's whole life
   * and gated on a deadline ref rather than added/removed around the draft: the keyboard's DISMISS
   * animation runs for ~1/4 second after the panel unmounts, and a shift landing in that window
   * would have no listener left to undo it — the reported symptom at the END of the interaction
   * instead of the start. A lifetime listener also cannot be double-registered by a fast reopen.
   */
  useEffect(() => {
    pinToRef.current = window.scrollY;
    const pin = (): void => {
      if (performance.now() > pinUntilRef.current) return;
      if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
    };
    window.addEventListener("scroll", pin, { passive: true });
    return () => {
      window.removeEventListener("scroll", pin);
      // Closing the READER while the field is up tears this down before iOS finishes dismissing
      // the keyboard; one last correction here closes that window.
      if (pinUntilRef.current > 0 && window.scrollY !== pinToRef.current) {
        window.scrollTo(0, pinToRef.current);
      }
    };
  }, []);

  /** Re-seat the composer if a keyboard reaches even the top of the screen — scoped to the draft,
   *  so nothing ticks through a whole reading session for a number no one reads. */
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
      pinUntilRef.current = performance.now() + KEYBOARD_DISMISS_MS; // keep pinning through dismissal
      if (window.scrollY !== pinToRef.current) window.scrollTo(0, pinToRef.current);
      setTextTop(TEXT_PANEL_TOP_PX);
    };
  }, [pendingText]);

  const commitText = (): void => {
    const anchor = pendingText;
    const body = textDraft.trim();
    setPendingText(null);
    setTextDraft("");
    // An empty note is a cancel, not an invisible mark parked on the page.
    if (!anchor || !body) return;
    // A pixel anchor PINS the layout, so it must record WHICH layout — the same write `onAdd` makes
    // for ink (`readerMode.ts`: "change either write and this exception starts re-placing
    // drawings"). Text bypasses `onAdd` because the tap itself made no mark, so it repeats it here;
    // without this a piece whose FIRST mark is a typed note reopens on the other reader.
    if (anchor.kind === "pixel") saveReaderMode(scoreId, perPage ? "perPage" : "single");
    applyMarks((d) =>
      addMark(d, {
        kind: "text",
        id: newMarkId(),
        text: body,
        size: TEXT_SIZE_FRACTION,
        anchor,
        layer: "student",
        at: Date.now(),
      }),
    );
  };
  /** Marks the current layout could not place. Surfaced, never silently dropped. */
  const [skipped, setSkipped] = useState(0);

  const annotHistory = useAnnot((s) => s.history);
  const annotScoreId = useAnnot((s) => s.scoreId);
  const annotLoading = useAnnot((s) => s.loading);
  const annotSaveFailed = useAnnot((s) => s.saveFailed);
  const applyMarks = useAnnot((s) => s.apply);
  // Is the global, single-document marks store actually holding THIS score right now? `open()` is
  // async (flush → placeholder → read), and writing onto the wrong document during that window
  // destroys the real one — so every read/write is gated on this.
  const annotReady = annotScoreId === scoreId && !annotLoading;
  const marks = annotReady ? annotHistory.present.marks : [];

  useEffect(() => {
    setSkipped(0);
    void useAnnot.getState().open(scoreId);
  }, [scoreId]);

  // Leaving must not lose the last stroke: `useAnnot` debounces writes, so flush on unmount.
  useEffect(() => () => void useAnnot.getState().flush(), []);

  // --- engraving size (true re-flow — see frozenLayout.ENGRAVING_SIZES) -----------------
  /**
   * The size this score renders at. Resolution: the size THIS score was last read at
   * (`scoreSize.ts`) → else the user's default (`useSheetPrefs.engravingSize`). Seeded once at
   * mount — `scoreId` is fixed for the life of this reader. Changing it REMOUNTS `ScoreView`
   * (`key={size}`), so the whole parse→render→paginate pipeline reruns at the new page width;
   * there is no hot-swap of a live layout.
   */
  const [size, setSize] = useState<EngravingSizeKey>(
    () => loadScoreSize(scoreId) ?? useSheetPrefs.getState().engravingSize,
  );
  /** Has the player chosen a note size for THIS score — now, or on a previous open?
   *  While they have not, a drill engraves at its own width (see `drillUnits`). */
  const [sizePicked, setSizePicked] = useState(() => loadScoreSize(scoreId) != null);
  /** The page width actually engraved at. */
  const units = !sizePicked && drillUnits != null ? drillUnits : unitsForSize(size);
  const setEngravingSize = useSheetPrefs((s) => s.setEngravingSize);
  /**
   * The reader's reported note-size state. `auto` is on when the user has custom page turns, so the
   * note size is DERIVED to fit their fullest page (`ScoreView.deriveUnits`) rather than set by the
   * preset — the size button then reads "Fit", and a tap to rescale WARNS first (rescaling discards
   * their turns) before moving to the next preset. Null until the first render settles.
   */
  const [derived, setDerived] = useState<DerivedSizeInfo | null>(null);
  const isAutoSize = !!derived?.auto;
  /**
   * Pixel-anchored ink is exact against ONE frozen layout, so its existence locks the size.
   * (Note/region marks follow their measure through a re-flow and lock nothing — the same rule
   * the page-turn editor applies.) The lock is no longer a wall: a tap on the locked button
   * runs the UNLOCK CEREMONY below — warn, best-effort migrate the pixel marks onto the
   * music, then change the size anyway.
   */
  const sizeLocked = marks.some((m) => m.anchor.kind === "pixel");
  /**
   * The second half of the reader resolution: ink is only knowable once the marks doc has loaded.
   * A piece carrying pixel ink with NO recorded choice was necessarily drawn on the single
   * engraving (the ink predates this setting), so it belongs there whatever its page turns say —
   * without this it would open per-page and show every drawing shifted. Runs at most ONCE per open
   * and never contradicts a stored choice or a toggle the user has since made (both write storage,
   * which `resolveReaderMode` puts first).
   */
  const readerResolvedRef = useRef(false);
  useEffect(() => {
    if (readerResolvedRef.current || !annotReady) return;
    readerResolvedRef.current = true;
    const stored = loadReaderMode(scoreId);
    const mode = resolveReaderMode({
      stored,
      hasCustomTurns: !isEmptyOverrides(loadOverrides(musicXmlUrl)),
      hasPixelInk: sizeLocked,
    });
    setPerPage(mode === "perPage");
    // RECORD the legacy-ink conclusion, once. Only this branch is persisted: without it the
    // initializer (which cannot yet know about ink) mounts per-page optimistically and this effect
    // tears it down again on EVERY open of such a piece — a whole engraving built and thrown away,
    // on a device already nursed past jetsam. Writing it makes that a one-time migration. Pieces
    // with no pixel ink are deliberately NOT stamped, so they keep following the custom-turns
    // default if their page turns change later.
    if (!stored && sizeLocked) saveReaderMode(scoreId, mode);
  }, [annotReady, sizeLocked, musicXmlUrl]);
  /**
   * A draft belongs to the layout it was tapped on. A note's anchor is a fraction of THAT page box,
   * so if the engraving changes underneath — a note-size preset, or a switch between the two
   * readers, either of which remounts the reader with different pages — committing would place the
   * words somewhere the player never pointed. Drop the draft instead: nothing is lost but a few
   * unsent characters, and the alternative is a mark that lands wrong with no way to tell.
   */
  useEffect(() => {
    setPendingText(null);
    setTextDraft("");
  }, [size, perPage]);

  /**
   * Re-engrave the piece at a note-size preset — a true re-flow, so it remounts the reader.
   *
   * Was a top-bar button that CYCLED S→M→L→XL with the current size as its only label; it is now
   * the menu's segmented row, where the four presets are visible and reachable in one tap. The
   * guards below are unchanged, because they are about the ink and the page turns, not about how
   * the size is picked.
   */
  const applySize = (next: EngravingSizeKey) => {
    // Until the marks doc has loaded we cannot know whether the score is locked — don't guess.
    if (!annotReady) return;
    // Tapping the size it is already engraved at means nothing — EXCEPT while the size is fitted
    // to custom page turns ("Fit"), where it means "let the preset drive the turns again".
    if (next === size && !(isAutoSize && !perPage)) return;
    if (sizeLocked) {
      /**
       * The unlock ceremony. Pixel ink is exact only against the layout it was drawn on, so
       * before the re-flow every pixel mark is re-anchored to its nearest measure (a `region`
       * mark — survives re-layout approximately, `annot/markMigrate.ts`). The warning is the
       * honest version of that trade: the markings move WITH the music, but a region anchor
       * is approximate, so they may shift slightly. Declining leaves everything untouched.
       */
      if (!window.confirm(copy().sizeChangeMovesMarks)) {
        return;
      }
      // The migration needs the layout the marks were drawn on — the CURRENT snapshot and geometry,
      // which live inside whichever reader is mounted (the per-page one merges its slices into the
      // same shape). Not there yet (still parsing/laying out) means migrating blind, which would
      // misplace every mark — keep the old lock instead.
      const ctx = (perPage ? perPageRef.current : scoreRef.current)?.getMigrationContext();
      if (!ctx) {
        window.alert(copy().sizeLockedByMarks);
        return;
      }
      // One `apply` = one history step, so a single undo restores the pixel originals (which
      // also re-locks the size — pixel marks exist again). `replaceMarks` bumps `rev` like
      // every other mutation, so the debounced saver persists the migrated document.
      let result: MigrateResult | null = null;
      applyMarks((d) => {
        result = migratePixelMarks(d.marks, ctx.snapshot, ctx.geometry);
        // A mark the music could not claim is ERASED, not merely absent. Left as a gap, the
        // union in `markMerge` reads it as "the other device has a mark I lack" and hands it
        // back — pixel-anchored, on a score that no longer has a pixel layout — so it is
        // removed through `removeMarks` first, against the document that still holds it, for
        // the tombstone. Both steps land in the one `apply`, so undo still restores the
        // pixel originals in a single step.
        return replaceMarks(removeMarks(d, result.droppedIds), result.marks);
      });
      // A mark no measure could claim (ink drawn out in a margin) has no music-relative home
      // and was removed — say so, the never-silent rule every skip in this feature follows.
      const dropped = (result as MigrateResult | null)?.dropped ?? 0;
      if (dropped > 0) {
        window.alert(copy().marksDropped(dropped));
      }
      // With no pixel marks left, the page-turn editor's ink lock releases too — by design:
      // the next stroke drawn re-freezes the NEW layout the same way the first one froze this.
    } else if (!perPage && isAutoSize) {
      // AUTO: the note size is fitted to the page turns THE USER SET. Rescaling recomputes turns
      // from scratch at the new size, so it will discard theirs — Ken's required heads-up. Confirm
      // → clear their overrides and fall through to the next preset (which reflows to that size's
      // own computed turns, off "auto"). Decline → nothing changes. (Not reachable while pixel ink
      // locks the turns; the branch above owns that case.)
      if (!window.confirm(copy().sizeChangeResetsPageTurns)) {
        return;
      }
      scoreRef.current?.clearBreakOverrides();
    }
    saveScoreSize(scoreId, next); // this score keeps its size…
    setEngravingSize(next); // …and the choice becomes the default for unsized scores
    setSize(next);
    setSizePicked(true); // …and it supersedes a drill's own width from here on

  };
  /**
   * Once per open, the consent that makes the lock fair: entering marking mode on a piece with
   * no pixel ink yet is the moment the CURRENT size becomes permanent, and the user must know
   * before the first stroke, not after. A ref latch — one confirm covers the whole open (never
   * per stroke); declining leaves the latch unset so a later attempt asks again.
   */
  const sizeLockConfirmedRef = useRef(false);
  const confirmSizeLock = (): boolean => {
    if (sizeLockConfirmedRef.current) return true;
    if (!saved) return true; // previews mount no annotation layer — nothing to lock
    if (sizeLocked) return true; // already locked — there is nothing new to consent to
    // Truthful about the ceremony: the size is no longer unchangeable — changing it later
    // migrates the ink onto the music, which is approximate. The consent names that cost.
    // BOTH readers now run that migration (the per-page one merges its slices into the same
    // snapshot shape), so there is one promise again rather than a per-reader variant.
    const ok = window.confirm(copy().lockSizeToAnnotate(size));
    if (ok) sizeLockConfirmedRef.current = true;
    return ok;
  };

  const enterAnnotating = () => {
    if (!confirmSizeLock()) return;
    // Restore the user's remembered "Draw with finger" preference — `PdfReader`'s `setTools(true)`,
    // and iPadOS's "if the tool picker is visible, respect the pencil interaction setting". Without
    // it `penMode` stayed wherever the raster reader last left it (false on a fresh launch), so
    // opening the tools on a Pencil device made the FINGER the writer: a resting palm drew on the
    // score, and the finger lost its pan/turn. From here it is the ✐ toggle's alone.
    syncPenModeForOpen();
    setAnnotating(true);
    // Marking needs the top bar (✎/✕), and it is pinned while the mode is on — so a performance
    // mode still running would be a setting with nothing left to do but confuse the next tap.
    setPerformanceMode(false);
    setChrome(true);
    setTool((t) => (t === "select" ? WRITER_DEFAULT_TOOL : t));
  };
  const exitAnnotating = () => {
    setAnnotating(false);
    setTool("select");
    // A live draft must not outlive the mode that created it: the composer would sit over a reader
    // with no text tool armed, and committing would add a mark the user had left marking mode to
    // stop making.
    setPendingText(null);
    setTextDraft("");
  };

  /**
   * The filmstrip's activity tick — `PdfReader`'s `stripTick`, kept for the same reason: browsing
   * the strip changes no other state, so without it the auto-hide timer keeps counting from when
   * the chrome appeared and fades the banner mid-scroll. rAF-coalesced; a strip scroll fires per
   * frame and each bump re-renders the banner.
   */
  const [stripTick, setStripTick] = useState(0);
  const stripTickRafRef = useRef(0);
  const onStripScroll = () => {
    if (stripTickRafRef.current) return;
    stripTickRafRef.current = requestAnimationFrame(() => {
      stripTickRafRef.current = 0;
      setStripTick((t) => t + 1);
    });
  };
  useEffect(() => () => cancelAnimationFrame(stripTickRafRef.current), []);

  /**
   * Auto-hide, from the PDF reader: 3s after the chrome comes up it fades — unless PINNED
   * (marking mode, or a finger on the scrubber, either of which would strand the user
   * mid-interaction) — and every banner activity RE-ARMS the timer: play/pause, a page turn,
   * strip browsing (`stripTick`), part picking (`chosenParts`). Anything the user is actively
   * touching must not fade under their finger.
   */
  useEffect(() => {
    if (!chrome) return;
    // Pinned open by anything the user is mid-way through: marking, scrubbing, saving — and now a
    // panel they opened (recordings) or a note they are typing, either of which would otherwise
    // fade out from under them three seconds in.
    if (annotating || scrubbing || scrub != null || saveBusy) return;
    // The settings menu hangs off the top bar, so fading the bar would take the menu with it
    // mid-choice — `PdfReader` pins for the same reason.
    if (recordingsOpen || pendingText || settingsOpen) return;
    const t = window.setTimeout(() => setChrome(false), CHROME_AUTOHIDE_MS);
    return () => window.clearTimeout(t);
  }, [
    chrome,
    annotating,
    scrubbing,
    scrub,
    saveBusy,
    recordingsOpen,
    pendingText,
    settingsOpen,
    playing,
    pageInfo,
    stripTick,
    chosenParts,
  ]);

  /** Fade-and-disarm, the PDF reader's `hide()` — the bars stay mounted so layout never jumps. */
  const hide = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

  /** The page the bar prints and the bookmark store speaks: ONE-BASED. (Internally this reader
   *  counts from zero — `pageInfo.current`.) */
  const pageNum = pageInfo.current + 1;
  /**
   * What the bar prints as "where I am". With the spread on, a screen is an open BOOK and both of
   * its leaves are being read, so it names the pair — "2–3 / 12" — rather than the left leaf the
   * report is filed under (the same reason the filmstrip rings both tiles, see `sharesSpread`).
   * The right leaf is asked for from the row, not assumed: a lone final page has none.
   */
  const spreadLeft = pageInfo.spread ? leftPageOfRow(rowOfPage(pageInfo.current)) : pageInfo.current;
  const screenLabel = pageRangeLabel(
    spreadLeft + 1,
    Math.min(pageInfo.count, spreadLeft + (pageInfo.spread ? 2 : 1)),
  );
  /**
   * Jump to a 1-based page — a bookmark hop or a filmstrip tap. Stops playback first: the cursor's
   * auto-follow would yank the jump straight back, so without this the tap looks like it did
   * nothing. Whichever reader is mounted takes it. `warp` (the filmstrip) teleports instead of
   * gliding — the strip is a scrubber, whatever the page-turn animation is set to.
   */
  const goToPage = (n: number, warp = false): void => {
    if (playingRef.current) listenRef.current?.stop();
    (perPage ? perPageRef.current : scoreRef.current)?.scrollToPage(n - 1, warp);
  };

  /**
   * A Bluetooth page-turner pedal — the scan reader's, on an engraved score.
   *
   * The step is a SCREEN: with the book open two-up, forward means the next spread, so it moves by
   * the row rather than by the leaf (`spreadLeft` is already the row's left page). `pageInfo.current`
   * only settles at the end of a turn, so a second press inside `PEDAL_CHAIN_MS` chains off the page
   * the first one asked for — otherwise two quick presses would advance one page. Out of range does
   * nothing rather than clamping, so a foot left on the pedal cannot sit re-scrolling the last page.
   */
  const pedalChainRef = useRef({ page: -1, at: 0 });
  const pedalTurn = (dir: -1 | 1): void => {
    const step = pageInfo.spread ? PAGES_PER_ROW : 1;
    const now = performance.now();
    const chain = pedalChainRef.current;
    const from =
      chain.page >= 0 && now - chain.at < PEDAL_CHAIN_MS ? chain.page : spreadLeft;
    const to = from + dir * step;
    if (to < 0 || to >= pageInfo.count) {
      pedalChainRef.current = { page: from, at: now };
      return;
    }
    pedalChainRef.current = { page: to, at: now };
    goToPage(to + 1);
  };
  usePagePedal({ enabled: pageInfo.count > 0, onTurn: pedalTurn });

  // --- filmstrip thumbnails ------------------------------------------------------------
  /**
   * One `<img>` per engraved page, from the page's own SVG serialized to a blob URL.
   *
   * This is far cheaper than the PDF reader's canvas pipeline and needs none of its concurrency
   * caps: the engraving is already vector DOM, serialization is a string copy, and the browser
   * rasterizes each `<img>` at its 65px display size — not at page size. Verified self-contained:
   * OSMD draws every glyph as a `<path>` (no external refs, no fonts for the notation); only text
   * labels fall back to a default font in the thumbnail, which at this size is unreadable anyway.
   * Rebuilt on `onRendered` — the only moments the frozen engraving's pixels can change — and
   * never on zoom or scroll.
   */
  const [thumbs, setThumbs] = useState<(string | null)[]>([]);
  const thumbsRef = useRef<string[]>([]);
  const [renderTick, setRenderTick] = useState(0);

  /**
   * A take remembers the PAGE it was played from, and that number only means anything against the
   * pagination it was captured on. This reader re-flows — a size preset, a page-turn edit, a switch
   * between the readers — so when the layout identity changes, forget those pages rather than let a
   * chip labelled `p.5` scroll the player to different music. The takes and their audio are
   * untouched; only the now-meaningless jump target goes. (Same standard this file already applies
   * to a text draft and to pixel ink.)
   *
   * The key folds in the page TURNS as well as the size/reader, because an edit can move a break
   * without changing how many pages there are — and it deliberately leaves the page COUNT out (see
   * `layoutKey`): the count is reported more than once while one open settles, so keying on it
   * wiped every take's page on every open. The first settle only records the key — merely opening
   * a piece must never wipe anything.
   */
  const layoutKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pageInfo.count) return; // not laid out yet
    const key = layoutKey(size, perPage, serializeOverrides(loadOverrides(musicXmlUrl)));
    if (layoutKeyRef.current && layoutKeyRef.current !== key) useRecordings.getState().clearPages();
    layoutKeyRef.current = key;
  }, [size, perPage, pageInfo.count, musicXmlUrl, renderTick]);

  useEffect(() => {
    if (renderTick === 0) return; // nothing engraved yet
    const fill = fillRef.current;
    if (!fill) return;
    // ONE page per frame, capped: serializing a dense page is ~hundreds of KB of string work,
    // and doing a whole score in one callback is a visible stall right when the sheet appears.
    // Tiles fill in progressively, numbered placeholders first — PdfReader's exact behavior.
    const svgs = Array.from(fill.querySelectorAll(".score-host svg")).slice(0, MAX_THUMB_PAGES);
    const ser = new XMLSerializer();
    const urls: (string | null)[] = [];
    const replaced = thumbsRef.current;
    let raf = 0;
    let committed = false;
    const step = () => {
      if (urls.length >= svgs.length) {
        committed = true;
        thumbsRef.current = urls.filter((u): u is string => u != null);
        setThumbs(urls);
        // Revoke the REPLACED thumbs only after the new ones have committed and painted:
        // WKWebView blanks an <img> whose blob URL is revoked while it is still attached
        // (the same detach-before-revoke rule the PDF reader's page images follow).
        window.setTimeout(() => replaced.forEach((u) => URL.revokeObjectURL(u)), 1000);
        return;
      }
      try {
        const el = svgs[urls.length];
        urls.push(
          URL.createObjectURL(new Blob([ser.serializeToString(el)], { type: "image/svg+xml" })),
        );
      } catch {
        urls.push(null); // an unserializable page keeps its numbered tile; the rest still work
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(raf);
      // A superseded pass (another render landed mid-serialize) must not leak what it made.
      // A COMPLETED pass's URLs are the live thumbs — those are revoked by the next pass's
      // `replaced` handoff, or by the unmount cleanup below.
      if (!committed) urls.forEach((u) => u && URL.revokeObjectURL(u));
    };
  }, [renderTick]);
  useEffect(
    () => () => {
      thumbsRef.current.forEach((u) => URL.revokeObjectURL(u));
    },
    [],
  );

  // Keep the current page's tile in view as pages turn (playback auto-follow included).
  // `annotating` is a dep because leaving marking mode REMOUNTS the banner: a fresh strip is
  // parked at scrollLeft 0, and without re-centering here it would stay there however deep in
  // the score the reader is.
  const stripRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!chrome || annotating) return;
    const tile = stripRef.current?.children[pageInfo.current] as HTMLElement | undefined;
    tile?.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" });
  }, [pageInfo, chrome, annotating]);

  /**
   * A line-drag drop reported by `ScoreView` (plain taps toggle chrome instead — `seekOnTap` is
   * off). Move the cursor there; if already sounding, re-seek playback to it (a notation beat —
   * the first pass through that bar), otherwise park the line for the Play button.
   */
  const onSeekBeat = (b: number) => {
    setBeat(b);
    if (playingRef.current) listenRef.current?.playFrom(b);
  };

  const annotation: AnnotationProps = {
    marks,
    tool,
    stampSymbol,
    inkColor,
    layer: "student",
    onAdd: (m) => {
      // A PIXEL mark is exact only against the layout it was drawn on, so the stroke that pins the
      // layout also RECORDS which one it is. Without this, ink drawn in the per-page default (which
      // is reached without writing storage) is indistinguishable on the next open from ink that
      // predates this setting, and `resolveReaderMode`'s legacy exception would re-place it on the
      // single engraving. Only pixel marks: note/region marks follow their measure through any
      // re-layout and pin nothing, so stamping those would freeze a piece out of the default.
      if (m.anchor.kind === "pixel") saveReaderMode(scoreId, perPage ? "perPage" : "single");
      applyMarks((d) => addMark(d, m));
    },
    // The tap only names the spot; the panel below asks for the words (see `commitText`).
    onTextAt: (anchor) => {
      setTextDraft("");
      setPendingText(anchor);
    },
    // `gesture` is the erase DRAG this edit belongs to: passing it through folds a whole
    // sweep of the hand into one undo step instead of one per pointer sample (see
    // `markDoc.apply`). The precision eraser makes that essential — it edits on nearly every
    // sample — but it is the right history for both erasers.
    onErase: (ids, gesture) => applyMarks((d) => removeMarks(d, ids), gesture),
    // A precision erase REPLACES a stroke with what is left of it, in place, so the pieces
    // keep their paint order (tape must still cover what it covered).
    onReplace: (edits, gesture) => applyMarks((d) => spliceMarks(d, edits), gesture),
    eraserMode,
    onSkippedChange: setSkipped,
    // The top bar is pinned visible for all of marking mode — a top-docked palette must clear it.
    paletteTopInset: TOP_BAR_H,
    // The palette's tool switches. It no longer doubles as a Pencil's way IN: a pen landing on the
    // sheet latches presence only (see `ScoreView.notePenSeen`), so in read mode its tap toggles
    // the chrome like a finger's instead of silently entering marking mode. ✎ is the one way in.
    onToolChange: (t) => {
      // The size-lock consent, kept for any caller that arrives outside marking mode — the ✎
      // button asks it in `enterAnnotating`; a palette switch (already annotating) is not a new
      // decision and skips it.
      if (!annotating && !confirmSizeLock()) return;
      setTool(t);
      setAnnotating(true);
      // The same pins `enterAnnotating` applies — a Pencil entry must not differ.
      setPerformanceMode(false);
      setChrome(true);
    },
    // Present only while marking — their presence is what makes `ScoreView` render the palette.
    penStyle,
    tapeColor,
    tapeStraight,
    inkWidthScale,
    ...(annotating
      ? {
          onStampChange: setStampSymbol,
          // The eyedropper samples the SCREEN, warm overlay and all -- see `unwarmPicked`.
          onInkColorChange: (c: string) => setInkColor(warmColors ? unwarmPicked(c) : c),
          onPenStyleChange: setPenStyle,
          onEraserModeChange: setEraserMode,
          onTapeColorChange: setTapeColor,
          onTapeStraightChange: setTapeStraight,
          onInkWidthScaleChange: setInkWidthScale,
          canUndo: annotReady && canUndo(annotHistory),
          canRedo: annotReady && canRedo(annotHistory),
          onUndo: () => annotReady && useAnnot.getState().undo(),
          onRedo: () => annotReady && useAnnot.getState().redo(),
        }
      : {}),
  };

  // --- timeline (for the transport's duration, before you press play) ------------------
  const pieceKey =
    typeof listen.target === "string"
      ? listen.target
      : `${listen.target.source}:${listen.target.id}`;
  // Merge every chosen part exactly as ListenButton will, so the transport shows the length of
  // what the reader actually sounds (not the graded part alone).
  const chosenKey = chosenParts.length ? [...chosenParts].sort((a, b) => a - b).join(",") : "all";
  const localTimeline = listen.timeline;
  useEffect(() => {
    let alive = true;
    // A locally-built timeline is the whole answer — there is nothing to fetch, and
    // asking would 404 against a host that does not exist.
    if (localTimeline) {
      setTimeline(localTimeline);
      setScoreParts([]);
      return;
    }
    void (async () => {
      try {
        const got = await fetchListenTimeline(listen.target, listen.title, chosenParts);
        if (!alive) return;
        setTimeline(got.timeline);
        setScoreParts(got.parts);
      } catch {
        /* no timeline → the transport just can't show a duration */
      }
    })();
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pieceKey, chosenKey, localTimeline]);

  const durationS = timeline ? performanceSeconds(timeline, listen.tempoMap) : 0;
  const currentS = Math.min(scrub ?? playSec, durationS || Infinity);
  /**
   * The scrubber's seconds read on the SCORE — see `scrubCursor.makeScrubBeat`. Rebuilt only when
   * the piece or its tempo changes, never per drag frame.
   */
  const scrubBeatAt = useMemo(
    () => (timeline ? makeScrubBeat(timeline, listen.tempoMap) : null),
    [timeline, listen.tempoMap],
  );

  const togglePlay = () => {
    if (playing) {
      listenRef.current?.stop();
      return;
    }
    // Parked at the end → replay from the top; otherwise resume where the clock stopped. Both are
    // performance-clock seconds, so resuming inside a repeat resumes in the pass you were hearing.
    const atEnd = durationS > 0 && playSec >= durationS - 0.05;
    listenRef.current?.playFromSeconds(atEnd ? 0 : playSec);
  };

  /**
   * A finger moving on the scrubber. The transport reads the CLOCK and the score reads along with
   * it: the cursor line and its bar wash walk to the beat a drop here would start on (and the page
   * follow turns to it), so a player picks their bar by LOOKING at the music instead of releasing
   * blind and listening for where they landed. Playback keeps sounding untouched under the drag —
   * `scrubbingRef` gates its `onBeat` out, so the preview owns the line until the release seeks.
   */
  const dragScrub = (sec: number) => {
    setScrub(sec);
    if (scrubBeatAt) setBeat(scrubBeatAt(sec));
  };

  const commitScrub = () => {
    if (!scrubbingRef.current && scrub == null) return;
    scrubbingRef.current = false;
    setScrubbing(false);
    const b = scrub;
    // Adopt the dropped position BEFORE clearing `scrub`, or the thumb snaps back to the old time.
    if (b != null) setPlaySec(b);
    setScrub(null);
    if (b != null) listenRef.current?.playFromSeconds(b);
  };

  // Safety net: a drag that ends off the thumb may never fire the input's own pointerup —
  // `scrub` would stay pinned and the bar would look frozen. Commit on any global release.
  useEffect(() => {
    if (!scrubbingRef.current) return;
    const done = () => commitScrub();
    window.addEventListener("pointerup", done);
    window.addEventListener("pointercancel", done);
    return () => {
      window.removeEventListener("pointerup", done);
      window.removeEventListener("pointercancel", done);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scrub]);

  // Esc to exit; lock background scroll while the overlay is up.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
    };
  }, [onClose]);

  return createPortal(
    // Announced as a modal dialog. Without this the overlay is a bare <div> in
    // document.body, so the Library grid, the folder tiles and the five bottom-nav
    // tabs underneath stay in the accessibility tree: VoiceOver swipes straight off
    // the last reader control into controls that are covered and invisible.
    <div style={overlayStyle} role="dialog" aria-modal="true" aria-label="Sheet music reader">
      {/* The frozen engraving, pinch-zoom, cursor, page-frame ink and page-break lock are all
          ScoreView's. A tap here toggles the chrome (seekOnTap is off; ScoreView stops the
          propagation of a line-drag's trailing click, and the marks layer swallows everything
          while a writer is armed — so only genuine reading-mode taps arrive). */}
      <div
        ref={fillRef}
        style={scoreFillStyle}
        onClick={(e) => {
          if (annotating) return;
          // Double-tap arbitration, the PDF reader's: a second tap inside the window is a
          // ZOOM (about the tapped passage), and the deferred chrome toggle is cancelled —
          // so a double-tap never flickers the bars.
          if (tapTimerRef.current) {
            window.clearTimeout(tapTimerRef.current);
            tapTimerRef.current = 0;
            (perPage ? perPageRef.current : scoreRef.current)?.toggleZoomAt(e.clientX, e.clientY);
            return;
          }
          tapTimerRef.current = window.setTimeout(() => {
            tapTimerRef.current = 0;
            // Performance mode's whole point: a tap on the music does NOT bring the bars back
            // (the floating ✕ is the way out). The double-tap zoom above still works.
            if (!performanceModeRef.current) setChrome((c) => !c);
          }, DOUBLE_TAP_MS);
        }}
      >
        {perPage ? (
          // The per-page reader — mounted INSTEAD of ScoreView. Takes the SAME `annotation` object
          // (ink/stamps/eraser anchored PER PAGE at each page's own note size) and the SAME cursor
          // props — a computed line over the merged snapshot (it has no live OSMD engraving) that
          // follows playback and can be DRAGGED to seek, the immersive reader's gesture. `seekOnTap`
          // is false in both: a tap belongs to the shell's chrome toggle. Keyed on size so a preset
          // change remounts it. Reuses onPageInfo/onRendered for counter + filmstrip.
          <PerPageScoreView
            key={`pp-${size}-${units}`}
            ref={perPageRef}
            musicXmlUrl={musicXmlUrl}
            engravingUnits={units}
            cursorBeat={beat}
            onSeekBeat={onSeekBeat}
            seekOnTap={false}
            spreadInLandscape={landscapeSpread}
            onPageInfo={setPageInfo}
            onRendered={() => setRenderTick((t) => t + 1)}
            // A preview mounts no annotation layer (same as ScoreView) — see the `saved` prop.
            annotation={saved ? annotation : undefined}
          />
        ) : (
          <ScoreView
            // Key = size: a size change REMOUNTS the reader so the full parse→render→paginate
            // pipeline reruns against the new page width — never a hot-swap of a live layout.
            key={`${size}-${units}`}
            ref={scoreRef}
            musicXmlUrl={musicXmlUrl}
            engravingUnits={units}
            cursorBeat={beat}
            onSeekBeat={onSeekBeat}
            seekOnTap={false}
            // A preview mounts no annotation layer at all — see the `saved` prop.
            annotation={saved ? annotation : undefined}
            immersive
            spreadInLandscape={landscapeSpread}
            onPageInfo={setPageInfo}
            onRendered={() => setRenderTick((t) => t + 1)}
            onDerivedSize={setDerived}
          />
        )}
      </div>

      {/* Warm-paper tint over the pages, under the chrome — `PdfReader`'s amber multiply layer,
          which warms the white ground while the black notation stays black. */}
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

      {/* Headless playback engine. OUTSIDE the banner so hiding chrome or entering marking mode
          can never unmount it mid-song. NOT passed a `timeline` prop: ListenButton's effect
          depends on it and its cleanup STOPS playback, so handing it one mid-song would cut the
          audio; it fetches its own from `target`. */}
      <div style={{ display: "none" }}>
        <ListenButton
          ref={listenRef}
          timeline={listen.timeline}
          target={listen.target}
          title={listen.title}
          tempoMap={listen.tempoMap}
          parts={chosenParts}
          onParts={setScoreParts}
          // The score cursor follows the NOTES (a beat — jumps back on a repeat); the transport
          // follows the CLOCK (seconds — never does). The null onBeat fires on stop is ignored so
          // the line stays put as a place-marker.
          onBeat={(b) => {
            if (b != null && !scrubbingRef.current) setBeat(b);
          }}
          onTime={(sec) => {
            if (!scrubbingRef.current) setPlaySec(sec);
          }}
          onPlayingChange={(p) => {
            setPlaying(p);
            // Stopping is when you reach for the controls — unless the player asked for the bars
            // to stay away for the whole piece (performance mode).
            if (!p && !performanceModeRef.current) setChrome(true);
          }}
          onTimeline={setTimeline}
        />
      </div>

      {/* The on-glass gesture readout is GONE (Ken's sign-off on the device-debug arc, plus its
          "gate failed" heuristic could not tell a broken flick from the legitimate zoomed
          free-scroll regime and misfired there). The debugging CHANNEL survives: both readers
          still publish every touchstart's gate to `window.__readerDbg` — read it from Safari's
          Web Inspector when the next gesture bug needs it. */}

      {/* Typing a text note. A PANEL, not an input floating at the tap point — `PdfReader`'s
          reasoning verbatim: the spot the player tapped can sit under the keyboard, and an input
          that scrolls itself out of view is unusable exactly when it matters. Stops its own clicks
          so typing never toggles the chrome underneath. */}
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
              if (e.key === "Escape") {
                // The reader closes on Escape from a `window` listener. Stop this one there:
                // cancelling a note must not also throw the player out of the piece.
                e.stopPropagation();
                setPendingText(null);
              }
            }}
          />
          <button style={barBtnStyle(false)} onClick={commitText} aria-label="Add text">
            <CheckIcon />
          </button>
          <button
            style={barBtnStyle(false)}
            onClick={() => setPendingText(null)}
            aria-label="Cancel text"
          >
            <CloseIcon />
          </button>
        </div>
      )}

      {/* The takes recorded against this piece — the PDF reader's panel, unchanged. `page` tags a
          new take with what was on screen, and jumping back scrolls whichever reader is mounted. */}
      {recordingsOpen && (
        <RecordingsPanel
          scoreId={scoreId}
          // ONE-BASED, matching the panel's contract (it prints `p.N` and treats 0 as "no page", so
          // a take on the first page would lose its jump chip) — which is `pageNum`, the same
          // number the bar prints and the bookmarks are keyed by.
          page={pageNum}
          onJumpToPage={goToPage}
          onClose={() => setRecordingsOpen(false)}
        />
      )}

      {/* ---- top bar ----------------------------------------------------------------
              `PdfReader`'s, and now the same SHAPE as well as the same styling: leaving, where
              you are, marking your place, writing, recording, and settings. What used to live
              here as a row of bare glyphs — a letter that cycled note sizes, ⧉, ▤, ⤵, ⤓ — is
              behind ⚙ below, where each one can say what it does. ---- */}
      <div style={hide(topBarStyle)} onClick={(e) => e.stopPropagation()}>
        <button aria-label="Close" title="Close" style={barBtnStyle(false)} onClick={onClose}>
          <CloseIcon />
        </button>

        <div style={topBarTitleStyle}>
          <span style={topBarNameStyle}>{listen.title}</span>
          {pageInfo.count > 1 && (
            <span style={topBarPageStyle}>
              {screenLabel} / {pageInfo.count}
            </span>
          )}
        </div>

        {/* The preview's one CTA: save from right here, without leaving the reader. The
            parent flipping `saved` dismisses it and brings ✎ / Play along in live. */}
        {!saved && onSave && (
          <button
            aria-label="Save to library"
            style={saveBtnStyle}
            disabled={saveBusy}
            onClick={() => {
              setSaveFailed(false);
              setSaveBusy(true);
              void onSave()
                .then((ok) => {
                  setSaveFailed(!ok);
                  // The save-time step: show the fresh piece's default page turns for a
                  // one-glance accept (closing the panel is the accept). Whichever reader is
                  // mounted — `scoreRef` is null when the piece opened per-page.
                  if (ok) (perPage ? perPageRef.current : scoreRef.current)?.openPageTurns();
                })
                .finally(() => setSaveBusy(false));
            }}
          >
            {saveBusy ? (
              "Saving…"
            ) : saveFailed ? (
              "Retry save"
            ) : (
              <>
                <PlusIcon size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />
                Save to library
              </>
            )}
          </button>
        )}

        {/* Jump to the previous/next bookmarked page. Rendered only once something is bookmarked,
            so the bar stays quiet for the common case of a piece with no marks in it yet. */}
        {bookmarks.length > 0 && (
          <>
            <button
              aria-label="Previous bookmark"
              title="Previous bookmark"
              style={barBtnStyle(false)}
              disabled={nextBookmark(bookmarks, pageNum, -1) === null}
              onClick={() => {
                const to = nextBookmark(bookmarks, pageNum, -1);
                if (to !== null) goToPage(to);
              }}
            >
              <ChevronLeftIcon />
            </button>
            <button
              aria-label="Next bookmark"
              title="Next bookmark"
              style={barBtnStyle(false)}
              disabled={nextBookmark(bookmarks, pageNum, 1) === null}
              onClick={() => {
                const to = nextBookmark(bookmarks, pageNum, 1);
                if (to !== null) goToPage(to);
              }}
            >
              <ChevronRightIcon />
            </button>
          </>
        )}

        {/* Mark your place. A score re-flows, so a bookmarked page is only as stable as the
            layout — which is exactly why the reader already forgets a take's page when the
            pagination changes; a bookmark is one tap to recreate and worth the same trade. */}
        <button
          aria-label={bookmarks.includes(pageNum) ? "Remove bookmark" : "Bookmark this page"}
          title={bookmarks.includes(pageNum) ? "Remove bookmark" : "Bookmark this page"}
          aria-pressed={bookmarks.includes(pageNum)}
          style={barBtnStyle(bookmarks.includes(pageNum))}
          onClick={() => toggleBookmark(pageNum)}
        >
          <StarIcon filled={bookmarks.includes(pageNum)} />
        </button>

        {saved && (
          <button
            aria-label={annotating ? "Finish marking up" : "Mark up"}
            title={annotating ? "Finish marking up" : "Mark up"}
            aria-pressed={annotating}
            style={barBtnStyle(annotating)}
            onClick={() => (annotating ? exitAnnotating() : enterAnnotating())}
          >
            <PencilIcon />
          </button>
        )}

        {/* Tune and click WITHOUT leaving the page — the scan reader's pair, on a score. Each
            opens a small window that floats over the sheet and drags anywhere it isn't in the
            way. Unlike ✎ / 🎙 these are NOT gated on `saved`: a preview you are deciding about
            is exactly when you want to play a line of it, and neither tool touches the piece.
            See `reader/sheetTools.tsx`. */}
        <SheetToolButtons
          tools={sheetTools}
          btnStyle={barBtnStyle}
          onOpen={() => setRecordingsOpen(false)}
        />

        {/* Record or play a performance against this sheet — the PDF reader's 🎙, on a score.
            A preview owns no takes (nothing to record against until the piece is yours). Shares
            the top-right with settings, so opening one closes the other. */}
        {saved && (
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
            {recordingCount > 0 && (
              // px: a count inside an icon slot, kept in line with the glyph beside it.
              <span style={{ fontSize: 11, marginLeft: 1 }}>{recordingCount}</span>
            )}
          </button>
        )}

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

      {/* Settings. A small MENU under the bar rather than a route — the PDF reader's two pages
          (a main list, and a Display sub-panel for how the sheet is drawn), because these are
          things you change BECAUSE of the page in front of you. The rows that are NOT in the scan
          reader's menu are exactly what an engraved score can do that a picture cannot: re-engrave
          at another note size, re-slice its own pages, hand back its MusicXML. Correspondingly it
          has no Crop or Organize pages — a score has no pixels to crop and no leaves to shuffle. */}
      {settingsOpen && chrome && settingsView === "main" && (
        <div style={menuPanelStyle} onClick={(e) => e.stopPropagation()}>
          {/* Page-turn axis — device-global and shared with the PDF reader and Settings
              (`useSheetPrefs`); both score readers already lay their pages out along it. */}
          <MenuSegmented
            label="Page turn"
            value={direction}
            options={
              [
                // The names match the PDF reader's wording for the same choice —
                // these two are icon-only, so without them they announce as bare
                // "button" and nothing says which axis is which.
                ["vertical", <ArrowsVerticalIcon key="v" size={18} />, "Turn pages up and down"],
                ["horizontal", <ArrowsHorizontalIcon key="h" size={18} />, "Turn pages left and right"],
              ] as const
            }
            onChange={setDirection}
          />

          <div style={menuDividerStyle} />

          {/* Note size — a TRUE re-flow: the reader remounts and re-paginates at the new page
              width. The old bar button showed one letter and cycled S→M→L→XL, so the presets were
              neither visible nor directly reachable; here they are both. The guards are unchanged
              (pixel ink is exact only against the layout it was drawn on, so a change runs the
              unlock ceremony — warn, migrate the marks onto the music, then re-flow). */}
          <MenuSegmented<EngravingSizeKey | "fit">
            label="Note size"
            hint={
              isAutoSize && !perPage
                ? "fitted to your page turns"
                : sizeLocked
                  ? "changing it moves your markings"
                  : undefined
            }
            // While the size is FITTED to page turns the user set, no preset is what you are
            // looking at — so none is lit. Tapping one hands the size back to the presets.
            value={isAutoSize && !perPage ? "fit" : size}
            options={ENGRAVING_SIZES.map((s) => [s.key, s.key] as const)}
            // Only the four presets are rendered, so the value can only ever be one of them.
            onChange={(v) => applySize(v as EngravingSizeKey)}
            stacked
            disabled={!annotReady}
          />

          {/* Per-page sizing: each page engraved at its OWN note size, so every page fills itself.
              Held until the marks doc has loaded — before it lands `marks` is empty, so `sizeLocked`
              reads FALSE on a piece that does carry ink, and a tap in that window would switch the
              layout its drawings are pinned to AND record that choice for good. */}
          <MenuToggle
            label="Fill every page"
            hint={
              sizeLocked
                ? "your drawings are pinned to this layout"
                : "size each page to its own music"
            }
            on={perPage}
            disabled={sizeLocked || !annotReady}
            onChange={(next) => {
              // Record it against the PIECE: the next open must land in the same layout, or ink
              // drawn here would come back shifted. This also pins the choice ahead of the
              // custom-turns default for good (`resolveReaderMode` reads storage first).
              saveReaderMode(scoreId, next ? "perPage" : "single");
              setPerPage(next);
            }}
          />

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

          {/* Where the pages break. The scan reader's structural editors (Crop, Organize) have no
              meaning here; this is the score's — and it re-slices the pages live in either reader. */}
          {saved && (
            <button
              style={menuActionRowStyle}
              onClick={() => {
                setSettingsOpen(false);
                (perPage ? perPageRef.current : scoreRef.current)?.openPageTurns();
              }}
            >
              <span style={menuActionLabelStyle}>Page turns…</span>
              <span style={menuChevronStyle}>
                <ChevronRightIcon size={18} />
              </span>
            </button>
          )}

          {/* The score's answer to "Export PDF": the piece's own MusicXML, back out. */}
          <a
            style={{ ...menuActionRowStyle, textDecoration: "none" }}
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
            download
            onClick={() => setSettingsOpen(false)}
          >
            <span style={menuActionLabelStyle}>Download MusicXML</span>
            <span style={menuChevronStyle}>
              <ArrowUpRightIcon size={18} />
            </span>
          </a>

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

          {/* The Newzik fork, and this reader's counterpart to the scan reader's "Two-page
              spread": a sideways screen either opens the book (two printed-size pages) or keeps
              filling its width, showing the top half of one page. It only bites in landscape —
              said out loud rather than hiding the row, so the setting is still findable while the
              iPad is upright (hiding it is what made the old ⧉ glyph appear from nowhere). */}
          <MenuSegmented
            label="Sideways view"
            hint={landscape ? undefined : "when you turn the device"}
            value={landscapeSpread ? ("spread" as const) : ("half" as const)}
            options={
              [
                ["spread", "Two pages"],
                ["half", "Half page"],
              ] as const
            }
            onChange={(v) => setLandscapeSpread(v === "spread")}
          />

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

          {/* The same three turns the scan reader offers, off the same device-local setting — how a
              player likes their pages to turn is a property of the player, not of whether the sheet
              they opened happens to be a photograph or an engraving. */}
          <MenuSegmented
            label="Page-turn animation"
            value={pageAnim}
            stacked
            options={
              [
                ["slide", "Slide"],
                ["book", "Book"],
                ["instant", "Instant"],
              ] as const
            }
            onChange={setPageAnim}
          />
        </div>
      )}

      {/* Marks the current layout could not place — never silent (a missing bowing is
          indistinguishable from one the app lost). */}
      {skipped > 0 && (
        <div style={skippedNoticeStyle}>
          {skipped === 1
            ? "1 mark could not be placed on this layout"
            : tf("{n} marks could not be placed on this layout", { n: skipped })}
        </div>
      )}

      {/* Marks that could not be stored anywhere. Not dismissible on purpose: the condition (a
          full disk) does not clear itself and every later edit is unsaved too. */}
      {saved && annotSaveFailed && (
        <div style={saveFailedStyle}>
          Your marks aren’t being saved — this device is out of storage.
        </div>
      )}

      {/* ---- bottom banner — transport + parts + filmstrip. Stands down while marking:
              the StampPalette owns the bottom edge in that mode. ---- */}
      {!annotating && (
        <div style={hide(bottomStyle)} onClick={(e) => e.stopPropagation()}>
          <div style={transportRow}>
            <button
              className="tonal"
              style={playBtnStyle}
              onClick={togglePlay}
              aria-label={playing ? "Pause" : "Play"}
            >
              {playing ? <PauseIcon /> : <PlayIcon />}
            </button>
            <span className="mono" style={timeTextStyle}>
              {fmtTime(currentS)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(durationS, 0.01)}
              step={0.01}
              value={currentS}
              disabled={durationS <= 0}
              aria-label="Seek"
              onPointerDown={(e) => {
                scrubbingRef.current = true;
                setScrubbing(true); // pins the auto-hide from the GRAB, not the first move
                e.stopPropagation();
              }}
              onChange={(e) => dragScrub(Number(e.currentTarget.value))}
              onPointerUp={commitScrub}
              onPointerCancel={commitScrub}
              onKeyUp={commitScrub}
              style={{ flex: 1, minWidth: 90, accentColor: "#2563eb" }}
            />
            <span className="mono" style={timeTextStyle}>
              {fmtTime(durationS)}
            </span>
            {saved && (
              <button className="primary" style={playAlongStyle} onClick={onPlayAlong}>
                <PlayIcon /> Play along
              </button>
            )}
          </div>

          {/* Which instruments to hear. A grand staff arrives as two parts; a duet as soloist +
              accompaniment. By default sound them ALL; tap to isolate — tapping the last one off
              falls back to "all", so the reader is never left silently playing nothing. */}
          {scoreParts.length > 1 && (
            <div style={partsRow}>
              <button
                className={chosenParts.length === 0 ? "tonal" : "text-btn"}
                style={partChipStyle}
                aria-pressed={chosenParts.length === 0}
                onClick={() => setChosenParts([])}
              >
                All parts
              </button>
              {scoreParts.map((p, i) => {
                const on = chosenParts.includes(p.index);
                return (
                  <button
                    key={p.index}
                    className={on ? "tonal" : "text-btn"}
                    style={partChipStyle}
                    aria-pressed={on}
                    onClick={() =>
                      setChosenParts((prev) =>
                        prev.includes(p.index)
                          ? prev.filter((x) => x !== p.index)
                          : [...prev, p.index],
                      )
                    }
                  >
                    {partNames[i]}
                  </button>
                );
              })}
            </div>
          )}

          {/* The filmstrip — PdfReader's tap-to-jump, over the engraved pages. A tile whose
              thumbnail has not landed (or never will — past MAX_THUMB_PAGES) shows its page
              number instead; it jumps all the same. Off when the player has turned the mini
              preview off in ⚙ (the same pref, and the same derived rule, as the scan reader). */}
          {pageInfo.count > 1 && miniPreview && (
            <div ref={stripRef} style={stripStyle} onScroll={onStripScroll}>
              {Array.from({ length: pageInfo.count }, (_, i) => {
                // The whole SCREEN is current, not just one page: sideways with the spread on, a
                // screen is an open book and BOTH its leaves are what you are looking at — the scan
                // reader's rule, which this strip used to miss because it compared page indices
                // against a `current` that is only ever the row's left leaf.
                const onScreen = sharesSpread(i, pageInfo.current, pageInfo.spread);
                return (
                  <button
                    key={i}
                    type="button"
                    aria-label={tf("Go to page {n}", { n: i + 1 })}
                    aria-current={onScreen}
                    style={thumbTileStyle(onScreen)}
                    // `goToPage` stops playback first: a jump mid-playback would be yanked straight
                    // back by the cursor follow, so the tap would look like it did nothing.
                    onClick={() => goToPage(i + 1, true)}
                  >
                    {thumbs[i] ? (
                      <img src={thumbs[i]} alt="" style={thumbImgStyle} draggable={false} />
                    ) : (
                      <span style={thumbNumStyle}>{i + 1}</span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* The floating tuner / metronome. LAST, and deliberately NOT wrapped in `hide()`: a tool
          you opened is not chrome, so tapping the page to read it full-bleed must not take the
          click away mid-passage. Each window's own ✕ is the way out. */}
      <SheetToolWindows tools={sheetTools} />
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  // The PDF reader's reader grey, verbatim — pages of engraved music must end against the same
  // backdrop pages of a scan do, or the card edge below has nothing to read against.
  background: "#525659",
  overflow: "hidden",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  // Keep the notation clear of the notch/status bar (top) and home indicator (bottom); the
  // chrome sits over this padding, not over the music.
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  paddingLeft: "env(safe-area-inset-left, 0px)",
  paddingRight: "env(safe-area-inset-right, 0px)",
};

/**
 * The text-note composer. Docked under the TOP BAR rather than at the tap point, so the on-screen
 * keyboard never covers what is being typed — `PdfReader`'s panel, restyled with this shell's
 * chrome tokens.
 */
const textPanelStyle = (top: number): CSSProperties => ({
  position: "absolute",
  left: "50%",
  transform: "translateX(-50%)",
  // The far end of the screen from the keyboard, and already in place when the field autofocuses:
  // see `keyboardInset.ts`. With nothing to reveal, WebKit never scrolls this fixed reader up.
  top: `calc(env(safe-area-inset-top, 0px) + ${top}px)`,
  zIndex: 1004,
  display: "flex",
  alignItems: "center",
  gap: 8,
  padding: "8px 10px",
  borderRadius: 14,
  background: "rgba(0,0,0,.88)",
  width: "min(460px, 94vw)",
});

const textInputStyle: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  height: 44,
  padding: "0 10px",
  borderRadius: 8,
  border: "1px solid rgba(255,255,255,.3)",
  background: "rgba(255,255,255,.08)",
  color: "#fff",
  fontSize: 16, // 16px keeps iOS from zooming the page on focus
};

/** Fills the shell so the immersive `ScoreView` inside takes the whole height. */
const scoreFillStyle: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};

// ---- chrome styles, PdfReader's verbatim where the two readers share a part ----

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
  // Fully loaded — bookmark jumps, save CTA, write, tuner, metronome, record, settings — the bar
  // wants more width than a phone has. The title shrinks to an ellipsis first (`minWidth: 0`),
  // and past that the bar scrolls rather than pushing ⚙ off the edge. PdfReader's.
  overflowX: "auto",
  overflowY: "hidden",
  scrollbarWidth: "none",
};

/** Title block takes the slack so the buttons pin to the two ends. */
const topBarTitleStyle: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  lineHeight: 1.2,
};

/** The piece's catalog title — plain text (unlike a PDF import, there is nothing to rename). */
const topBarNameStyle: CSSProperties = {
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  color: "#fff",
  fontSize: "0.875rem",
};

const topBarPageStyle: CSSProperties = {
  color: "rgba(255,255,255,.7)",
  fontSize: "0.75rem",
};

/** The save CTA in the top bar — a labeled white pill, the one control in the bar that
 *  asks for attention (everything else is a quiet glyph). */
const saveBtnStyle: CSSProperties = {
  height: TOUCH_TARGET_PX,
  padding: "0 14px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "#fff",
  color: "#111",
  fontSize: "0.875rem",
  fontWeight: 700,
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
  whiteSpace: "nowrap",
};

/** All bar buttons; `on` = pressed/active (white fill, dark glyph). PdfReader's. */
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

/** Floating exit button for performance mode — always visible, even with the chrome hidden.
 *  `PdfReader`'s, so the way out of the mode is in the same place in both readers. */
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
 * The warm-paper tint, `PdfReader`'s verbatim: an amber layer in `multiply` blend, so white paper
 * is multiplied toward cream while black notation stays black (×amber = black). Above the
 * engraving and below the chrome, and transparent to pointers so it never eats a tap.
 */
const warmOverlayStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1001,
  pointerEvents: "none",
  background: WARM_TINT,
  mixBlendMode: "multiply",
};

const bottomStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1002,
  display: "flex",
  flexDirection: "column",
  gap: 8,
  padding: "10px 12px calc(env(safe-area-inset-bottom, 0px) + 8px)",
  background: "rgba(0,0,0,.62)",
  transition: "opacity .2s",
};

const transportRow: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 10,
  width: "100%",
  color: "#fff",
};
const playBtnStyle: CSSProperties = {
  minWidth: 44,
  fontSize: "1.05rem",
  lineHeight: 1,
};
const timeTextStyle: CSSProperties = {
  fontSize: "0.78rem",
  opacity: 0.85,
  minWidth: 38,
  textAlign: "center",
};
const playAlongStyle: CSSProperties = {
  flex: "0 0 auto",
  whiteSpace: "nowrap",
};
// Part chips: one line, scrolled sideways rather than wrapped — an orchestral score has far too
// many parts to stack, and the banner must not grow taller than the music.
const partsRow: CSSProperties = {
  display: "flex",
  gap: 6,
  alignItems: "center",
  overflowX: "auto",
  WebkitOverflowScrolling: "touch",
  paddingBottom: 2,
  maxWidth: "100%",
};
const partChipStyle: CSSProperties = {
  flex: "0 0 auto",
  fontSize: "0.78rem",
  padding: "4px 10px",
  whiteSpace: "nowrap",
};

/** The strip scrolls on its own axis so a diagonal drag doesn't fight the tiles. PdfReader's. */
const stripStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: THUMB_TILE_GAP,
  height: THUMB_TILE_H + 8,
  width: "100%",
  overflowX: "auto",
  overflowY: "hidden",
  touchAction: "pan-x",
  WebkitOverflowScrolling: "touch",
  overscrollBehavior: "contain",
};

/** One tile; the current page gets the ring (never a fill over the music). PdfReader's. */
const thumbTileStyle = (current: boolean): CSSProperties => ({
  position: "relative",
  flex: "0 0 auto",
  // The frozen page is always A4 portrait, so every tile shares one exact aspect.
  width: Math.round(THUMB_TILE_H / FROZEN_PAGE_ASPECT),
  height: THUMB_TILE_H,
  padding: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 2,
  border: current ? "2px solid #4c9aff" : "1px solid rgba(255,255,255,.25)",
  background: "#fff",
  cursor: "pointer",
  overflow: "hidden",
});

const thumbImgStyle: CSSProperties = {
  width: "100%",
  height: "100%",
  objectFit: "contain",
  display: "block",
  pointerEvents: "none", // the tile is a jump target; no long-press "save image"
};

/** The page number a tile shows until (or instead of) its thumbnail. PdfReader's placeholder. */
const thumbNumStyle: CSSProperties = { color: "#888", fontSize: "0.75rem" };

const skippedNoticeStyle: CSSProperties = {
  position: "absolute",
  left: 12,
  right: 12,
  top: "calc(env(safe-area-inset-top, 0px) + 72px)",
  zIndex: 1002,
  margin: "0 auto",
  maxWidth: 420,
  padding: "8px 12px",
  borderRadius: 10,
  background: "rgba(180, 83, 9, 0.95)",
  color: "#fff",
  fontSize: "0.8rem",
  textAlign: "center",
  pointerEvents: "none",
};

const saveFailedStyle: CSSProperties = {
  position: "absolute",
  left: 12,
  right: 12,
  top: "calc(env(safe-area-inset-top, 0px) + 110px)",
  zIndex: 1003,
  // A passive notice — it must never eat a tap. It shares this z-index with the recordings panel
  // and renders later, so without this it hit-tests FIRST and swallows presses on the strip of
  // panel it happens to cross (`skippedNoticeStyle` below is transparent to pointers for the same
  // reason).
  pointerEvents: "none",
  margin: "0 auto",
  maxWidth: 420,
  padding: "8px 12px",
  borderRadius: 10,
  background: "rgba(185, 28, 28, 0.96)",
  color: "#fff",
  fontSize: "0.8rem",
  textAlign: "center",
};
