import { useEffect, useRef, useState, type CSSProperties } from "react";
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
import {
  makePerfClock,
  performanceBeats,
  resolveTempoMap,
  type PlayTimeline,
} from "../live/timeline.ts";
import { PauseIcon, PlayIcon } from "../ui/icons.tsx";
import { type AnalyzeTarget, type ScorePart } from "../api/client.ts";
import { markScoreId } from "./layout/readerGeometry.ts";
import {
  FROZEN_PAGE_ASPECT,
  nextEngravingSize,
  unitsForSize,
  type EngravingSizeKey,
} from "./layout/frozenLayout.ts";
import { loadScoreSize, saveScoreSize } from "./layout/scoreSize.ts";
import { isEmptyOverrides, loadOverrides, serializeOverrides } from "./layout/breakOverrides.ts";
import { loadReaderMode, resolveReaderMode, saveReaderMode } from "./layout/readerMode.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { WRITER_DEFAULT_TOOL, type AnnotTool } from "./layout/penRouting.ts";
import { TOUCH_TARGET_PX, type PenStyle } from "./annot/StampPalette.tsx";
import { addMark, canRedo, canUndo, removeMarks, replaceMarks, useAnnot } from "./annot/markDoc.ts";
import { migratePixelMarks, type MigrateResult } from "./annot/markMigrate.ts";
import { PEN_COLOR, TAPE_COLOR, TEXT_SIZE_FRACTION } from "./annot/exportPdf.ts";
import { appliedKeyboardInset, KEYBOARD_DISMISS_MS } from "./keyboardInset.ts";
import { RecordingsPanel } from "./RecordingsPanel.tsx";
import { useRecordings } from "./recordings.ts";
import type { Anchor, StampSymbol } from "./annot/types.ts";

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
 * actions), same bottom banner anchored to the bottom edge with a tap-to-jump filmstrip, same
 * tap-anywhere-to-toggle with the same 3s auto-hide and the same 200ms opacity fade — so the two
 * kinds of sheet music in the library read as ONE reader with one habit set. What is different
 * is exactly what a score can do that a picture cannot: the bottom banner carries a playback
 * transport (play/pause + scrubber on the performance clock, a part picker for multi-part
 * scores, and Play along into live grading).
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

/** How long a failed-turn readout stays up. Long enough to read and report, short enough that one
 *  bad swipe does not leave a badge on the sheet for the rest of the session. */
const DBG_VISIBLE_MS = 8000;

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
  downloadUrl,
  saved = true,
  onSave,
  reviewPageTurnsOnOpen = false,
  onPlayAlong,
  onClose,
}: {
  musicXmlUrl: string;
  /** What the in-reader Listen button should play. */
  listen: { target: AnalyzeTarget; title: string; tempoMap?: [number, number][] };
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
  useEffect(() => {
    openRecordings(scoreId);
  }, [scoreId, openRecordings]);

  const [perPage, setPerPage] = useState(
    () =>
      resolveReaderMode({
        stored: loadReaderMode(scoreId),
        hasCustomTurns: !isEmptyOverrides(loadOverrides(musicXmlUrl)),
        hasPixelInk: false, // not knowable yet — the effect below corrects this one case
      }) === "perPage",
  );
  const perPageRef = useRef<PerPageScoreHandle>(null);

  /**
   * The gesture readout, shown ONLY WHEN A PAGE TURN FAILS.
   *
   * Both readers publish the turn gate they computed at touchstart (`gate` from the single
   * engraving, `ppgate` from the per-page one), each carrying `paged` and `half`. If BOTH are
   * false the finger did not own the turn and the sheet free-scrolled instead — which is exactly
   * the open regression ("after a page-turn change it becomes a free scroll, not a flick").
   *
   * It used to sit on the glass permanently, which is a poor trade on a reader used at a music
   * stand: it is noise every other second of the day and only interesting for that one failure.
   * Surfacing it on the failure instead means the numbers that explain the bug appear at the
   * moment it happens, and nothing is on screen the rest of the time. Cleared after a while so a
   * single bad swipe does not leave a permanent badge.
   */
  const [dbgText, setDbgText] = useState("");
  useEffect(() => {
    const gateFailed = (g: unknown): boolean => {
      const o = g as { paged?: unknown; half?: unknown } | undefined;
      return !!o && o.paged === false && o.half === false;
    };
    let clearAt = 0;
    const id = window.setInterval(() => {
      const w = window as unknown as { __readerDbg?: Record<string, unknown> };
      const d = w.__readerDbg;
      if (d && (gateFailed(d.gate) || gateFailed(d.ppgate))) {
        setDbgText(JSON.stringify(d));
        clearAt = performance.now() + DBG_VISIBLE_MS;
      } else if (clearAt && performance.now() > clearAt) {
        clearAt = 0;
        setDbgText("");
      }
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  // --- chrome (the PDF reader's state machine) -----------------------------------------
  const [chrome, setChrome] = useState(true);
  /** Pending single-tap chrome toggle, cancellable by a second tap (= double-tap zoom). */
  const tapTimerRef = useRef(0);
  useEffect(() => () => window.clearTimeout(tapTimerRef.current), []);
  const [pageInfo, setPageInfo] = useState({ count: 0, current: 0 });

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
   * ~30×/s — a position in the music, not a note index) while sounding, and by dragging the line
   * on the score (`onSeekBeat`) while stopped. Never set to null — the line stays put as a
   * place-marker when playback stops, which is also the handle you grab to seek.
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
  /**
   * A text note being typed: WHERE it goes (the anchor the tap produced) and the words so far. Two
   * pieces of state rather than a mark in the document, because a note with no words is not a mark —
   * cancelling must leave nothing behind, and the undo history must see one entry, not a placeholder
   * plus an edit. `PdfReader`'s flow exactly, so the two readers type notes the same way.
   */
  const [pendingText, setPendingText] = useState<Anchor | null>(null);
  const [textDraft, setTextDraft] = useState("");
  /**
   * How much of the reader the keyboard covers, and the scroll pin that keeps this FIXED overlay
   * where it belongs. Both halves are `PdfReader`'s, for the failure `keyboardInset.ts` documents:
   * a focused input near the bottom makes WKWebView scroll its own view to reveal it, which carries
   * the whole fixed reader up and shows the Library through underneath. Lifting the panel clear
   * leaves WebKit nothing to reveal; the pin undoes any shift it performs anyway.
   */
  /**
   * Performance recordings — the SAME store and panel the PDF reader uses, keyed by this piece's
   * stable `scoreId`, so a take recorded against a score sits beside the ones recorded against a
   * scan. Opening the store here (idempotent) lets the top bar show a take count without mounting
   * the panel.
   */
  const [recordingsOpen, setRecordingsOpen] = useState(false);
  const [kbInset, setKbInset] = useState(0);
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

  /** Lift the composer clear of the keyboard while a draft is open — scoped to the draft, so
   *  nothing ticks through a whole reading session for a number no one reads. */
  useEffect(() => {
    if (!pendingText) {
      setKbInset(0);
      return;
    }
    const vv = window.visualViewport ?? null;
    const measure = (): void => setKbInset(appliedKeyboardInset(vv, window.innerHeight));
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
      setKbInset(0);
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

  const cycleSize = () => {
    // Until the marks doc has loaded we cannot know whether the score is locked — don't guess.
    if (!annotReady) return;
    if (sizeLocked) {
      /**
       * The unlock ceremony. Pixel ink is exact only against the layout it was drawn on, so
       * before the re-flow every pixel mark is re-anchored to its nearest measure (a `region`
       * mark — survives re-layout approximately, `annot/markMigrate.ts`). The warning is the
       * honest version of that trade: the markings move WITH the music, but a region anchor
       * is approximate, so they may shift slightly. Declining leaves everything untouched.
       */
      if (
        !window.confirm(
          "Changing size will move your markings with the music — they may shift slightly. Continue?",
        )
      ) {
        return;
      }
      // The migration needs the layout the marks were drawn on — the CURRENT snapshot and geometry,
      // which live inside whichever reader is mounted (the per-page one merges its slices into the
      // same shape). Not there yet (still parsing/laying out) means migrating blind, which would
      // misplace every mark — keep the old lock instead.
      const ctx = (perPage ? perPageRef.current : scoreRef.current)?.getMigrationContext();
      if (!ctx) {
        window.alert("Size is locked because you've marked up this piece.");
        return;
      }
      // One `apply` = one history step, so a single undo restores the pixel originals (which
      // also re-locks the size — pixel marks exist again). `replaceMarks` bumps `rev` like
      // every other mutation, so the debounced saver persists the migrated document.
      let result: MigrateResult | null = null;
      applyMarks((d) => {
        result = migratePixelMarks(d.marks, ctx.snapshot, ctx.geometry);
        return replaceMarks(d, result.marks);
      });
      // A mark no measure could claim (ink drawn out in a margin) has no music-relative home
      // and was removed — say so, the never-silent rule every skip in this feature follows.
      const dropped = (result as MigrateResult | null)?.dropped ?? 0;
      if (dropped > 0) {
        window.alert(
          `${dropped} marking${dropped === 1 ? "" : "s"} couldn't be matched to the music and ${dropped === 1 ? "was" : "were"} removed.`,
        );
      }
      // With no pixel marks left, the page-turn editor's ink lock releases too — by design:
      // the next stroke drawn re-freezes the NEW layout the same way the first one froze this.
    } else if (!perPage && isAutoSize) {
      // AUTO: the note size is fitted to the page turns THE USER SET. Rescaling recomputes turns
      // from scratch at the new size, so it will discard theirs — Ken's required heads-up. Confirm
      // → clear their overrides and fall through to the next preset (which reflows to that size's
      // own computed turns, off "auto"). Decline → nothing changes. (Not reachable while pixel ink
      // locks the turns; the branch above owns that case.)
      if (!window.confirm("Changing the note size will reset the page turns you set. Continue?")) {
        return;
      }
      scoreRef.current?.clearBreakOverrides();
    }
    const next = nextEngravingSize(size);
    saveScoreSize(scoreId, next); // this score keeps its size…
    setEngravingSize(next); // …and the choice becomes the default for unsized scores
    setSize(next);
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
    const ok = window.confirm(
      `Marking up locks this piece at size ${size} — changing the note size later will move your markings with the music, and they may shift slightly. Continue?`,
    );
    if (ok) sizeLockConfirmedRef.current = true;
    return ok;
  };

  const enterAnnotating = () => {
    if (!confirmSizeLock()) return;
    setAnnotating(true);
    setChrome(true); // marking needs the top bar (✎/✕); it is pinned while the mode is on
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
    if (recordingsOpen || pendingText) return;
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
    playing,
    pageInfo,
    stripTick,
    chosenParts,
  ]);

  /** Fade-and-disarm, the PDF reader's `hide()` — the bars stay mounted so layout never jumps. */
  const hide = (base: CSSProperties): CSSProperties =>
    chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };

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
   * The key folds in the page TURNS as well as the size/reader/count, because an edit can move a
   * break without changing how many pages there are. The first settle only records the key — merely
   * opening a piece must never wipe anything.
   */
  const layoutKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!pageInfo.count) return; // not laid out yet
    const turns = serializeOverrides(loadOverrides(musicXmlUrl));
    const key = `${size}:${perPage ? "pp" : "one"}:${pageInfo.count}:${turns}`;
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
    onErase: (ids) => applyMarks((d) => removeMarks(d, ids)),
    onSkippedChange: setSkipped,
    // The top bar is pinned visible for all of marking mode — a top-docked palette must clear it.
    paletteTopInset: TOP_BAR_H,
    // Always present: lets a Pencil landing on the sheet arm the writer and enter marking mode.
    onToolChange: (t) => {
      // The same size-lock consent the ✎ button asks — a Pencil entry must not skip it. Only
      // on ENTRY: tool switches from the palette (already annotating) are not a new decision.
      if (!annotating && !confirmSizeLock()) return;
      setTool(t);
      setAnnotating(true);
      setChrome(true); // the same pin `enterAnnotating` applies — a Pencil entry must not differ
    },
    // Present only while marking — their presence is what makes `ScoreView` render the palette.
    penStyle,
    tapeColor,
    tapeStraight,
    inkWidthScale,
    ...(annotating
      ? {
          onStampChange: setStampSymbol,
          onInkColorChange: setInkColor,
          onPenStyleChange: setPenStyle,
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
  useEffect(() => {
    let alive = true;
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
  }, [pieceKey, chosenKey]);

  const durationS = timeline ? performanceSeconds(timeline, listen.tempoMap) : 0;
  const currentS = Math.min(scrub ?? playSec, durationS || Infinity);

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
    <div style={overlayStyle}>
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
            setChrome((c) => !c);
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
            key={`pp-${size}`}
            ref={perPageRef}
            musicXmlUrl={musicXmlUrl}
            engravingUnits={unitsForSize(size)}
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
            key={size}
            ref={scoreRef}
            musicXmlUrl={musicXmlUrl}
            engravingUnits={unitsForSize(size)}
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

      {/* Headless playback engine. OUTSIDE the banner so hiding chrome or entering marking mode
          can never unmount it mid-song. NOT passed a `timeline` prop: ListenButton's effect
          depends on it and its cleanup STOPS playback, so handing it one mid-song would cut the
          audio; it fetches its own from `target`. */}
      <div style={{ display: "none" }}>
        <ListenButton
          ref={listenRef}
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
            if (!p) setChrome(true); // stopping is when you reach for the controls
          }}
          onTimeline={setTimeline}
        />
      </div>

      {/* The failed-turn readout. Mounted only while `dbgText` is set — i.e. only in the seconds
          after a swipe that should have turned the page and free-scrolled instead. The rest of the
          time the sheet carries nothing. */}
      {dbgText && (
      <div
        style={{
          position: "absolute",
          left: 8,
          top: "calc(env(safe-area-inset-top, 0px) + 74px)",
          maxWidth: "90vw",
          zIndex: 2000,
          pointerEvents: "none",
          background: "rgba(0,0,0,.75)",
          color: "#0f0",
          font: "10px/1.4 monospace",
          padding: "4px 6px",
          borderRadius: 6,
          wordBreak: "break-all",
        }}
      >
        {`turn fell back to free scroll — size=${size}/${unitsForSize(size)}u${sizeLocked ? " LOCKED" : ""}`}
        {derived?.auto
          ? ` FIT eu=${Math.round(derived.units)} M=${derived.densest} C=${Math.round(derived.capacity)} `
          : " "}
        {dbgText}
      </div>
      )}

      {/* Typing a text note. A PANEL, not an input floating at the tap point — `PdfReader`'s
          reasoning verbatim: the spot the player tapped can sit under the keyboard, and an input
          that scrolls itself out of view is unusable exactly when it matters. Stops its own clicks
          so typing never toggles the chrome underneath. */}
      {pendingText && (
        <div style={textPanelStyle(kbInset)} onClick={(e) => e.stopPropagation()}>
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
            ✓
          </button>
          <button
            style={barBtnStyle(false)}
            onClick={() => setPendingText(null)}
            aria-label="Cancel text"
          >
            ✕
          </button>
        </div>
      )}

      {/* The takes recorded against this piece — the PDF reader's panel, unchanged. `page` tags a
          new take with what was on screen, and jumping back scrolls whichever reader is mounted. */}
      {recordingsOpen && (
        <RecordingsPanel
          scoreId={scoreId}
          // ONE-BASED, matching the panel's contract (it prints `p.N` and treats 0 as "no page", so
          // a take on the first page would lose its jump chip). This reader counts pages from 0
          // internally — hence the +1 here and the -1 on the way back.
          page={pageInfo.current + 1}
          onJumpToPage={(n) =>
            (perPage ? perPageRef.current : scoreRef.current)?.scrollToPage(n - 1)
          }
          onClose={() => setRecordingsOpen(false)}
        />
      )}

      {/* ---- top bar — PdfReader's, with the score's own actions ---- */}
      <div style={hide(topBarStyle)} onClick={(e) => e.stopPropagation()}>
        <button aria-label="Close" style={barBtnStyle(false)} onClick={onClose}>
          ✕
        </button>
        <div style={topBarTitleStyle}>
          <span style={topBarNameStyle}>{listen.title}</span>
          {pageInfo.count > 1 && (
            <span style={topBarPageStyle}>
              {pageInfo.current + 1} / {pageInfo.count}
            </span>
          )}
        </div>
        {/* Engraving size — cycles S→M→L→XL→S, a true re-flow via remount. Dimmed once pixel
            ink exists: pixel-exact markings survive only the layout they were drawn on, so a
            tap then runs the unlock ceremony (warn → migrate the marks onto the music →
            change anyway) instead of cycling silently. Not aria-disabled: the button still
            does something — the dim is a "this will ask first" cue, not a dead control. */}
        {/* "Fit" while the size is auto-derived from custom page turns — a tap then clears them
            (size drives turns again) rather than cycling. Otherwise the preset letter, cycling
            S→M→L→XL. Dimmed once pixel ink locks the layout (a tap runs the unlock ceremony). */}
        <button
          aria-label={isAutoSize ? "Note size (fitted to your page turns)" : "Note size"}
          title={
            isAutoSize
              ? "Size is fitted to your page turns — tap to let size set the turns again"
              : "Note size"
          }
          style={{
            ...barBtnStyle(false),
            fontWeight: 700,
            ...(sizeLocked ? { opacity: 0.5 } : {}),
          }}
          onClick={cycleSize}
        >
          {isAutoSize && !perPage ? "Fit" : size}
        </button>
        {/* Landscape view toggle — the Newzik fork: two-page spread ⇄ half-page width-fill.
            Only shown when it means anything (the device is sideways). */}
        {landscape && (
          <button
            aria-label={
              landscapeSpread ? "Switch to half-page view" : "Switch to two-page spread"
            }
            aria-pressed={landscapeSpread}
            title={landscapeSpread ? "Two-page spread" : "Half page"}
            style={barBtnStyle(landscapeSpread)}
            onClick={() => setLandscapeSpread(!landscapeSpread)}
          >
            ⧉
          </button>
        )}
        {/* Per-page sizing: override the default this piece opened with (custom page turns → on).
            A quiet pressed-state glyph now, not the loud amber beta pill — both readers carry the
            same features, and the marks store is shared by scoreId, so switching keeps marking mode
            and the strokes are the same in either. Pixel ink is the one thing that is layout-exact,
            so it is disabled once any exists rather than silently re-placing the drawings. */}
        <button
          aria-label="Size every page to fill itself"
          aria-pressed={perPage}
          title={
            sizeLocked
              ? "Your drawings are pinned to this layout — erase them to change it"
              : perPage
                ? "Every page sized to fill itself"
                : "Size every page to fill itself"
          }
          style={{
            ...barBtnStyle(perPage),
            fontSize: 15,
            opacity: sizeLocked || !annotReady ? 0.35 : 1,
          }}
          // Also held until the marks doc has loaded — `cycleSize` below refuses to guess for the
          // same reason. Before it lands `marks` is empty, so `sizeLocked` reads FALSE on a piece
          // that does carry ink: a tap in that window would switch the layout its drawings are
          // pinned to AND record that choice, which outranks the ink correction for good.
          disabled={sizeLocked || !annotReady}
          onClick={() =>
            setPerPage((v) => {
              const next = !v;
              // Record it against the PIECE: the next open must land in the same layout, or ink
              // drawn here would come back shifted. This also pins the choice ahead of the
              // custom-turns default for good (`resolveReaderMode` reads storage first).
              saveReaderMode(scoreId, next ? "perPage" : "single");
              return next;
            })
          }
        >
          ▤
        </button>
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
            {saveBusy ? "Saving…" : saveFailed ? "Retry save" : "＋ Save to library"}
          </button>
        )}
        <a
          aria-label="Download"
          title="Download MusicXML"
          style={{ ...barBtnStyle(false), textDecoration: "none" }}
          href={downloadUrl}
          target="_blank"
          rel="noreferrer"
          download
        >
          ⤓
        </a>
        {/* Page turns and mark-up now work in BOTH readers — whichever is mounted gets the tap. In
            the per-page reader a turn edit re-slices its pages live, and ✎ marks up with per-page
            ink (locked to the layout it was drawn on, exactly as the immersive reader). */}
        {saved && (
          <button
            aria-label="Page turns"
            title="Page turns"
            style={barBtnStyle(false)}
            onClick={() => (perPage ? perPageRef.current : scoreRef.current)?.openPageTurns()}
          >
            ⤵
          </button>
        )}
        {/* Record or play a performance against this sheet — the PDF reader's 🎙, on a score.
            A preview owns no takes (nothing to record against until the piece is yours). */}
        {saved && (
          <button
            aria-label="Recordings"
            title="Recordings"
            aria-pressed={recordingsOpen}
            style={barBtnStyle(recordingsOpen)}
            onClick={() => setRecordingsOpen((v) => !v)}
          >
            🎙
            {recordingCount > 0 && (
              <span style={{ fontSize: 11, marginLeft: 1 }}>{recordingCount}</span>
            )}
          </button>
        )}
        {saved && (
          <button
            aria-label={annotating ? "Finish marking up" : "Mark up"}
            aria-pressed={annotating}
            style={barBtnStyle(annotating)}
            onClick={() => (annotating ? exitAnnotating() : enterAnnotating())}
          >
            ✎
          </button>
        )}
      </div>

      {/* Marks the current layout could not place — never silent (a missing bowing is
          indistinguishable from one the app lost). */}
      {skipped > 0 && (
        <div style={skippedNoticeStyle}>
          {skipped} mark{skipped === 1 ? "" : "s"} could not be placed on this layout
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
              onChange={(e) => setScrub(Number(e.currentTarget.value))}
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
              number instead; it jumps all the same. */}
          {pageInfo.count > 1 && (
            <div ref={stripRef} style={stripStyle} onScroll={onStripScroll}>
              {Array.from({ length: pageInfo.count }, (_, i) => (
                <button
                  key={i}
                  type="button"
                  aria-label={`Go to page ${i + 1}`}
                  aria-current={i === pageInfo.current}
                  style={thumbTileStyle(i === pageInfo.current)}
                  onClick={() => {
                    // A jump mid-playback would be yanked straight back by the cursor follow —
                    // stopping first makes the tap mean what it says. Same as grabbing the line.
                    if (playingRef.current) listenRef.current?.stop();
                    (perPage ? perPageRef.current : scoreRef.current)?.scrollToPage(i);
                  }}
                >
                  {thumbs[i] ? (
                    <img src={thumbs[i]} alt="" style={thumbImgStyle} draggable={false} />
                  ) : (
                    <span style={thumbNumStyle}>{i + 1}</span>
                  )}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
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
 * The text-note composer. Docked ABOVE the bottom edge (clear of the home indicator) rather than at
 * the tap point, so the on-screen keyboard never covers what is being typed — `PdfReader`'s panel,
 * restyled with this shell's chrome tokens.
 */
const textPanelStyle = (kbInset: number): CSSProperties => ({
  position: "absolute",
  left: "50%",
  transform: "translateX(-50%)",
  // + the keyboard's own height: see `keyboardInset.ts`. Lifting the panel clear leaves WebKit
  // nothing to reveal, which is what stops it scrolling this fixed reader up.
  bottom: `calc(env(safe-area-inset-bottom, 0px) + 96px + ${kbInset}px)`,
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
  fontSize: 14,
};

const topBarPageStyle: CSSProperties = {
  color: "rgba(255,255,255,.7)",
  fontSize: 12,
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
  fontSize: 14,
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
  fontSize: 18,
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
});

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
const thumbNumStyle: CSSProperties = { color: "#888", fontSize: 12 };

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
