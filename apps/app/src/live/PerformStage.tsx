import {
  Suspense,
  lazy,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { unitsForSize } from "../library/layout/frozenLayout.ts";
import { loadScoreSize } from "../library/layout/scoreSize.ts";
import { isEmptyOverrides, loadOverrides } from "../library/layout/breakOverrides.ts";
import { loadReaderMode } from "../library/layout/readerMode.ts";
import { useAnnot } from "../library/annot/markDoc.ts";
import { PEN_COLOR, type Mark, type StampSymbol } from "../library/annot/types.ts";
import { useSheetPrefs } from "../state/useSheetPrefs.ts";
import { useReaderPrefs, WARM_TINT } from "../state/useReaderPrefs.ts";
import { PlayIcon } from "../ui/icons.tsx";
import { LiveMetronome, NoteStrip, centreActiveChip } from "./liveChrome.tsx";
import { useChromeOverlap } from "./stageInsets.ts";
import { stageReaderMode } from "./stageReader.ts";
import { idleMicNotice, stageDialogAttrs } from "./stageState.ts";
import type { UseLiveScore } from "./useLiveScore.ts";
import type { AnnotationProps } from "../omr/ScoreView.tsx";
import { useBackButton } from "../ui/hardwareBack.ts";

// OSMD notation, lazy (shared chunk with the library/OMR viewers).
const ScoreView = lazy(() => import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })));
// The library's OTHER reader — every user page engraved at its own note size. Mounted instead of
// `ScoreView` for a piece that is READ that way; see `stageReader.ts`.
const PerPageScoreView = lazy(() =>
  import("../library/PerPageScoreView.tsx").then((m) => ({ default: m.PerPageScoreView })),
);

/**
 * The screen you actually record against: the LIBRARY READER, with the count-in and the
 * metronome on top of it.
 *
 * WHAT WAS WRONG. Playing live used to squash the sheet into a panel on the setup screen and then,
 * on Play, blow that same inline engraving up to fill a fixed overlay (`.live-stage` + ScoreView's
 * `autoFit`). That fit the DRAWN CONTENT to the box, which is a different thing from a page of
 * music: a piece came out as a continuous ribbon scrolled under the cursor, with no page, no
 * margins and no turns — "it doesn't show the music as people would intend". Meanwhile the library
 * already had a reader that gets this right, and players had already learned it.
 *
 * SO THIS IS THAT READER. `ScoreView` in `immersive` mode — the same component `FullscreenScore`
 * mounts, at the same engraving size the player reads this very piece at in the library
 * (`loadScoreSize` → their default), with the same two-page landscape spread, the same page cards
 * and the same page turns. What is added is only what a live run needs and a reader does not: a
 * count-in numeral over the page, the metronome under it, the note strip, a transport that stops
 * the take — and, since the setup screen that used to precede a run is gone, the run's own
 * conditions beside it (`StageControls`: tempo, section, metronome, guide, expressive). What is
 * deliberately NOT taken from the reader is the warm-paper tint — see the white-paper note at the
 * render site.
 *
 * THE SAME PAGE, NOT JUST THE SAME COMPONENT. A piece is not only its notes: it is the note size
 * this player reads it at, the page turns they moved, whether their pages sit two-up — and the
 * bowings, fingerings and circled accidentals they WROTE ON IT, which exist precisely to be read
 * while playing. Every one of those is stored per piece and the readers apply them on open, so the
 * stage applies them too: the marks document (read-only — see the annotation block), and the
 * reader-mode choice that decides whether this piece is one frozen engraving or a page-per-size
 * layout (`stageReader.ts`). That last one is not cosmetic: page-frame ink is a fraction of the
 * PAGE BOX, so mounting the other layout would put the player's own markings in the wrong place.
 *
 * ALWAYS THE PAGE FIT — never `autoFit`. A generated drill that only half-fills a page wants
 * BIGGER NOTES, and the way to get them is a narrower page (`engravingUnits`), not a bigger
 * transform: scaling cannot re-break a line, so a blown-up scale runs off the side of the glass
 * while its page stays A4 and taller than the screen. Re-engraving narrower makes OSMD wrap to the
 * next line by itself, and the contained page fit then guarantees the whole thing is on screen.
 * (`autoFit` is also the one mode `ScoreView` reasons about as mutually exclusive with `immersive`
 * — it lays pages in a sideways row for horizontal turns and disables the turn gate.)
 *
 * MOUNTED EARLY, SHOWN LATE. The overlay exists from the moment the screen has a sheet, and `open`
 * only flips its VISIBILITY. That is deliberate: a fresh engraving costs a real layout pass, and
 * mounting it when the player presses Play would spend that pass during the count-in — on a long
 * movement the music would start before its own sheet arrived. Hidden, it still has a full-screen
 * box (visibility, not display), so it lays out at exactly the size it will be shown at and is
 * ready on the beat. It cannot be touched or read while hidden (`pointer-events`, `aria-hidden`).
 *
 * THE CURSOR IS THE CALLER'S. `cursorBeat` is a beat on the FULL score — the caller maps a
 * bar-range slice back onto the whole piece before handing it over, exactly as it already does for
 * the inline sheet. This surface only draws it.
 */

/** Auto-hide for the chrome, matching the library readers — one habit across all three. */
const CHROME_AUTOHIDE_MS = 3000;

/** A stable empty list, so "the marks have not loaded" never re-renders the reader every pass. */
const NO_MARKS: readonly Mark[] = [];
/** The marks layer is read-only here — nothing on this surface can add or erase a mark. */
const NOOP = (): void => {};
/**
 * `AnnotationProps` requires a tool's current settings even when no tool can be used. With
 * `tool: "select"` nothing draws, so these are inert — they exist only to satisfy the shape the
 * readers share with the library, where a palette drives them.
 */
const READONLY_STAMP: StampSymbol = "bowDown";

export interface PerformStageProps {
  live: UseLiveScore;
  /** The sheet: a URL (a library/built-in piece) or raw MusicXML (an upload, a generated scale). */
  musicXmlUrl?: string;
  musicXml?: string;
  /** Where the playback line sits, in quarter-note beats from the top of the FULL score. */
  cursorBeat: number | null;
  title: string;
  /** A second line under the title — e.g. "bars 3–8 · 92 bpm". */
  subtitle?: string;
  /**
   * The piece's stable identity, when it has one. Used only to open at the size this score is
   * read at in the library (`loadScoreSize`); a generated scale has none and takes the user's
   * default size like any unread piece.
   */
  scoreId?: string;
  /**
   * Override the engraving size (page width in units — FEWER units = BIGGER notes, so fewer bars
   * per line and more lines). Omit for a real piece: it opens at the size the player reads that
   * piece at in the library.
   *
   * This is how a GENERATED DRILL gets big notes. It is deliberately a re-ENGRAVE and not a
   * zoom, because the two do different things: scaling a layout up cannot re-break a line, so a
   * blown-up scale runs off the side of the glass, while a narrower page makes OSMD wrap to the
   * next line on its own — which is the behaviour a player expects and asks for by name.
   */
  engravingUnits?: number;
  /** Is the stage on screen? (the player opened it, or a run is under way — see the caller). */
  open: boolean;
  /** Leave the stage. Never offered while a run is sounding — Reset/Stop end the take first. */
  onClose: () => void;
  /** Begin a graded run from inside the reader. Omitted (or `canPlay` false) hides the button. */
  onPlay?: () => void;
  canPlay?: boolean;
  /**
   * The OTHER way to be graded on this piece: hand the engine a finished recording instead of
   * playing to a count-in. It sits immediately left of Play live because the two are the same
   * question — "grade me on this" — asked of a take that hasn't happened yet vs one that has.
   *
   * It lives here because the page that used to ask it is gone: opening a library piece now
   * lands on the sheet, so the stage bar is where both answers are. Omitted (a generated drill,
   * a scale) hides it — there is no piece to upload a take of.
   */
  onScoreRecording?: () => void;
  /** Anything else the caller wants in the banner while idle (a part picker, a tempo read-out). */
  idleExtra?: ReactNode;
  /**
   * The run's own controls, docked beside Play live while idle — tempo, section, metronome,
   * melody guide, expressive (see `StageControls`). They belong on the sheet because that is
   * what they are about; the caller still owns their state.
   */
  controls?: ReactNode;
  /**
   * Measure picking: a tap on the music reports the beat it landed on instead of toggling the
   * chrome, so the section control can be answered by pointing at the notation. The chrome also
   * stops auto-hiding while this is on — the prompt is in it.
   */
  picking?: boolean;
  onPickBeat?: (beat: number) => void;
  /**
   * Something in the bar is open (a control's panel) and must not be taken away by the reader's
   * 3s auto-hide — the panel lives INSIDE the bar, so fading the bar would fade the thing the
   * player is using. A tap on the page then means "dismiss it" (`onDismiss`), the way a tap
   * outside closes any menu, rather than the usual chrome toggle.
   */
  pinChrome?: boolean;
  onDismiss?: () => void;
  /**
   * The stretch the player has picked, as a written-beat window — bracketed on the music in yellow
   * (`SectionBracket`), so "bars 5–8" is something you SEE on the page rather than a label to hold
   * in your head. Passed to whichever reader is mounted; null draws nothing. `pending` marks the
   * half-made pick (start tapped, end not), which draws the opening handle alone.
   */
  sectionBeats?: { from: number; to: number; pending?: boolean } | null;
}

export function PerformStage({
  live,
  musicXmlUrl,
  musicXml,
  cursorBeat,
  title,
  subtitle,
  scoreId,
  engravingUnits,
  open,
  onClose,
  onPlay,
  canPlay = true,
  onScoreRecording,
  idleExtra,
  controls,
  picking = false,
  onPickBeat,
  pinChrome = false,
  onDismiss,
  sectionBeats,
}: PerformStageProps) {
  const running = live.phase === "countin" || live.phase === "playing";

  // --- how this player reads (the library reader's prefs, verbatim) ---------------------
  // The size is resolved once, at mount: an engraving size change is a different engraving, not a
  // different view of one (see ScoreView's `engravingUnits`), and a run must never re-lay-out the
  // sheet under the player mid-take.
  const defaultSize = useSheetPrefs((s) => s.engravingSize);
  const landscapeSpread = useSheetPrefs((s) => s.landscapeSpread);
  const hideStatusBar = useReaderPrefs((s) => s.hideStatusBar);
  // Read live (not frozen at mount like the size): the tint is a pure overlay, so it can follow the
  // pref the instant it changes without re-laying-out a single bar.
  const warmColors = useReaderPrefs((s) => s.warmColors);
  const [units] = useState(
    () => engravingUnits ?? unitsForSize((scoreId ? loadScoreSize(scoreId) : null) ?? defaultSize),
  );

  /**
   * THE PLAYER'S OWN MARKS, on the page they play from.
   *
   * The bowings, fingerings and circled accidentals a player writes on a piece are the whole
   * reason they wrote them — they are read WHILE PLAYING. A stage that dropped them handed the
   * player a different sheet from the one they practised on at exactly the moment it mattered.
   * So the stage opens the same marks document the readers do (one global store, keyed by the
   * same `scoreId`) and hands it to whichever reader is mounted.
   *
   * READ-ONLY, deliberately: `tool: "select"` is the readers' reading mode — `MarkOverlay` hands
   * every pointer straight through to the sheet below, so the tap that flips the chrome and the
   * flick that turns a page behave exactly as they did before there was ink on the page. No
   * palette either (the tool-change/undo callbacks that would summon one are absent), because a
   * take is not the moment to start drawing; marking up stays in the library reader.
   */
  const annotScoreId = useAnnot((s) => s.scoreId);
  const annotLoading = useAnnot((s) => s.loading);
  const annotHistory = useAnnot((s) => s.history);
  const annotReady = Boolean(scoreId) && annotScoreId === scoreId && !annotLoading;
  const marks: readonly Mark[] = annotReady ? annotHistory.present.marks : NO_MARKS;
  useEffect(() => {
    if (!scoreId) return;
    // Cheap and idempotent — `open` returns immediately when this doc is already the open one,
    // which is the common case (the library reader that launched this run opened it already).
    void useAnnot.getState().open(scoreId);
  }, [scoreId]);

  const annotation: AnnotationProps | undefined = useMemo(
    () =>
      scoreId
        ? {
            marks,
            tool: "select",
            stampSymbol: READONLY_STAMP,
            inkColor: PEN_COLOR,
            layer: "student",
            onAdd: NOOP,
            onErase: NOOP,
          }
        : undefined,
    [scoreId, marks],
  );

  /**
   * Which of the library's two readers this piece is read in — the stage mounts the SAME one, so
   * the bars sit where the player last saw them and page-frame ink lands where it was drawn
   * (`stageReader.ts` owns the rule).
   *
   * Resolved twice, exactly as `FullscreenScore` does it: once at mount from what is known
   * synchronously, and once when the marks land — the legacy-ink case is only knowable then. The
   * correction is skipped while a run is under way; re-laying-out the sheet under a player
   * mid-take is the one thing this surface must never do.
   *
   * `readerFacts` is what the rule is fed: the same two stores the library readers read on open —
   * the piece's recorded reader choice and its page-turn edits.
   */
  const readerFacts = useMemo(
    () => ({
      musicXmlUrl,
      musicXml,
      stored: scoreId ? loadReaderMode(scoreId) : null,
      hasCustomTurns: musicXmlUrl ? !isEmptyOverrides(loadOverrides(musicXmlUrl)) : false,
    }),
    [musicXmlUrl, musicXml, scoreId],
  );
  const [perPage, setPerPage] = useState(
    // `hasPixelInk` is not knowable yet — the effect below corrects that one case.
    () => stageReaderMode({ ...readerFacts, hasPixelInk: false }) === "perPage",
  );
  const readerResolvedRef = useRef(false);
  const overlayRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (readerResolvedRef.current || !annotReady || running) return;
    readerResolvedRef.current = true;
    setPerPage(
      stageReaderMode({
        ...readerFacts,
        hasPixelInk: marks.some((m) => m.anchor.kind === "pixel"),
      }) === "perPage",
    );
  }, [annotReady, running, marks, readerFacts]);

  const [pageInfo, setPageInfo] = useState({ count: 0, current: 0 });
  const [chrome, setChrome] = useState(true);
  const stripRef = useRef<HTMLDivElement>(null);

  // The bottom banner is docked OVER the page, and the reader fits a whole page to the box it is
  // given — so without this the last system of that page is behind the metronome and the note
  // strip, which is exactly the music you are playing. Reserve the band's measured height inside
  // the sheet's box and the page fits above it instead. See `stageInsets`.
  const sheetRef = useRef<HTMLDivElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const bottomInset = useChromeOverlap(sheetRef, bottomRef);

  // Keep the active chip centred as the run advances (the strip scrolls, never the page).
  useEffect(() => {
    centreActiveChip(stripRef.current);
  }, [live.index]);

  /**
   * The bars fade out of the way while you READ — the library readers' 3s auto-hide, so the same
   * habit works on all three surfaces.
   *
   * They never fade during a RUN. The banner is the metronome and the count is the thing being
   * watched; hiding it three seconds into a take would take away the one read-out the player is
   * relying on. A tap still hides it by hand for anyone who wants nothing but paper.
   *
   * Nor while a measure is being PICKED, or while a control's panel is open (`pinChrome`): the
   * bar is then holding something the player is in the middle of using — the prompt that says
   * what the next tap will do, or the panel itself — and it lives in the bar, so fading the bar
   * takes it with it.
   */
  useEffect(() => {
    if (!open || !chrome || running || picking || pinChrome) return;
    const t = window.setTimeout(() => setChrome(false), CHROME_AUTOHIDE_MS);
    return () => window.clearTimeout(t);
  }, [open, chrome, running, picking, pinChrome]);

  // A run beginning or ending brings the bars back: the metronome on the way in, and on the way
  // out the transport, which must never be left hidden behind a tap nobody knows to make. Opening
  // a panel (or asking for a measure) does the same — what it puts up lives in that bar.
  useEffect(() => {
    setChrome(true);
  }, [running, picking, pinChrome]);

  // Full-bleed pages: hide the iOS clock/battery while the stage is up, if that is how this
  // player reads. Restored on the way out — the same mount/unmount pattern both readers use.
  useEffect(() => {
    if (!open || !hideStatusBar) return;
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
  }, [open, hideStatusBar]);

  // Lock the page behind the overlay, and let Escape leave — but only when nothing is sounding:
  // Escape must not silently abandon a take that is being graded. And expose it as a real modal:
  // move focus into the overlay on open, take the app root out of the tree (`inert`) so a screen
  // reader / keyboard can't wander onto controls it can't see behind the sheet, and restore focus
  // on close.
  // Android Back means what Escape means: close the stage, but never under a
  // running take — then it does nothing, and the stage's aria-modal keeps the
  // shell from answering the press underneath (ui/hardwareBack). That flag is
  // only set while the stage is showing (`stageDialogAttrs`): mounted-but-hidden,
  // it must not hold the press, or Back dies on the whole screen beneath.
  useBackButton(open && !running ? onClose : null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !running) onClose();
    };
    window.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const prevFocus = document.activeElement as HTMLElement | null;
    const appRoot = document.getElementById("root");
    appRoot?.setAttribute("inert", "");
    overlayRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      appRoot?.removeAttribute("inert");
      prevFocus?.focus?.();
    };
  }, [open, running, onClose]);

  const graded = live.notes.filter((n) => n.cents !== null).length;
  const greens = live.notes.filter((n) => n.grade === "green").length;
  const micNotice = idleMicNotice(live);

  return createPortal(
    <div
      ref={overlayRef}
      style={overlayStyle(open)}
      {...stageDialogAttrs(open)}
      aria-label={title}
      tabIndex={-1}
    >
      {/* The sheet. A tap flips the chrome, the library readers' habit — seeking is not offered
          here at all (no `onSeekBeat`): during a take the line is the scorer's, not a handle.
          The one exception is measure picking, where the tap IS the answer to the question in the
          bar — so it must not also flip the bar away. */}
      <div
        ref={sheetRef}
        // `paddingBottom`, not a smaller box: the sheet still spans the overlay (so its own bottom
        // edge — what the inset is measured against — never moves), and the reader re-fits the page
        // into the shorter room by itself.
        style={{ ...scoreFillStyle, paddingBottom: bottomInset }}
        onClick={() => {
          if (picking) return; // the reader is taking this tap as the answer
          if (pinChrome) return onDismiss?.(); // a panel is open — tapping away closes it
          setChrome((c) => !c);
        }}
      >
        <Suspense
          fallback={
            <div className="omr-status" style={loadingStyle}>
              <span className="spinner" /> Loading notation…
            </div>
          }
        >
          {perPage && musicXmlUrl && !musicXml ? (
            // The per-page reader — mounted INSTEAD of `ScoreView` for a piece that is READ that
            // way (hand-edited page turns, each page at its own note size). Same annotation object,
            // same cursor, same spread: whichever reader is up, the page is the one the player
            // knows. `seekOnTap` stays off — during a take the line is the scorer's, not a handle.
            <PerPageScoreView
              musicXmlUrl={musicXmlUrl}
              engravingUnits={units}
              cursorBeat={cursorBeat}
              // Taps are the shell's (chrome) — except while a measure is being picked, when the
              // reader's own hit-testing is exactly what turns a tap into a bar number.
              seekOnTap={picking}
              onSeekBeat={picking ? onPickBeat : undefined}
              sectionBeats={sectionBeats}
              spreadInLandscape={landscapeSpread}
              onPageInfo={setPageInfo}
              annotation={annotation}
            />
          ) : (
            <ScoreView
              musicXmlUrl={musicXml ? undefined : musicXmlUrl}
              musicXml={musicXml}
              engravingUnits={units}
              cursorBeat={cursorBeat}
              seekOnTap={picking}
              onSeekBeat={picking ? onPickBeat : undefined}
              sectionBeats={sectionBeats}
              immersive
              spreadInLandscape={landscapeSpread}
              onPageInfo={setPageInfo}
              annotation={annotation}
            />
          )}
        </Suspense>
      </div>

      {/* Warm paper, if that is how this player reads — `PdfReader`'s amber multiply layer, over
          the pages and under the chrome, so the white ground warms while the black notation stays
          black.

          THIS REVERSES AN EARLIER CALL. The stage used to be white on purpose: the tint is a
          READING comfort, and playing was argued to be a different job — noteheads and accidentals
          read at speed from playing distance. Ken's ruling after living with it is the opposite and
          simpler one: pressing Play from the reader should hand you THE SAME PAGE you were just
          reading. The marks already came across; the paper coming across too is the same principle,
          and a player who has chosen warm paper has chosen it for the music, not for one surface. */}
      {warmColors && <div style={warmOverlayStyle} aria-hidden />}

      {/* The count-in, over the page. Big enough to read from playing position, and placed on the
          music rather than under it because it is the one thing you are looking at in those four
          beats. It is also what covers the first engraving on a piece opened straight into a run. */}
      {live.phase === "countin" && (
        <div style={countInStyle} aria-live="polite">
          <span style={countInNumStyle}>{live.countdown}</span>
          <span style={countInHintStyle}>
            {live.pickupBeats > 0
              ? "get ready — come in on the pickup"
              : "get ready — play on the downbeat"}
          </span>
        </div>
      )}

      {/* ---- top bar: leave, what this is, where you are ---- */}
      <div style={hide(topBarStyle, chrome)}>
        <button
          style={barBtnStyle}
          onClick={(e) => {
            e.stopPropagation();
            // A run must never be left sounding behind a closed overlay, so leaving mid-take
            // abandons it — deliberately the SAME thing "Reset" beside it does, rather than a
            // third meaning for a third control. Keeping a half-played take is what "Stop &
            // analyze" is for, and it is right there in the banner.
            if (running) live.stop();
            onClose();
          }}
          aria-label={running ? "Discard this take and close the sheet" : "Close the sheet"}
        >
          ✕
        </button>
        <span style={topBarTitleStyle}>
          <span style={titleTextStyle}>{title}</span>
          <span style={subTextStyle}>
            {subtitle}
            {subtitle && pageInfo.count > 1 ? " · " : ""}
            {pageInfo.count > 1 ? `page ${pageInfo.current + 1} of ${pageInfo.count}` : ""}
          </span>
        </span>
        {/* Balances the ✕ so the title sits centred, exactly as the library readers' bars do. */}
        <span style={{ width: 44, flex: "0 0 auto" }} aria-hidden />
      </div>

      {/* ---- bottom banner: the metronome, the run's colours, the transport ---- */}
      <div ref={bottomRef} style={hide(bottomStyle, chrome)} onClick={(e) => e.stopPropagation()}>
        {live.phase === "playing" && (
          <LiveMetronome
            beat={live.beat}
            countInBeats={live.countInBeats}
            beatsPerMeasure={live.beatsPerMeasure}
            pickupBeats={live.pickupBeats}
          />
        )}

        {running && (
          <NoteStrip
            notes={live.notes}
            index={live.index}
            playing={live.phase === "playing"}
            scrollRef={stripRef}
            style={stripStyle}
          />
        )}

        {/* A run that never started, because the mic would not open. The stage is opaque and
            the setup page that used to say so is behind it — from here Play just did nothing.
            `role="alert"` so a screen reader hears it without hunting for it. The raw reason
            (NotAllowedError, a device error) follows the plain phrase for whoever has to help. */}
        {micNotice && (
          <p className="status-bad" style={micNoticeStyle} role="alert">
            {micNotice}
            <span className="mono" style={micReasonStyle}>
              {live.error}
            </span>
          </p>
        )}

        <div style={transportRow}>
          {running ? (
            <>
              <span className="mono" style={runStatStyle}>
                {graded > 0 ? `${greens}/${graded} green` : "listening…"}
              </span>
              {/* Reset abandons the take; Stop & analyze scores just the notes played so far
                  (only once notes are sounding, not during the count-in). */}
              <button className="tonal" onClick={live.stop}>
                Reset
              </button>
              {live.phase === "playing" && (
                <button className="primary" onClick={live.finishHere}>
                  Stop &amp; analyze
                </button>
              )}
            </>
          ) : (
            <>
              {/* Idle: what this run WILL be — the read-out and the conditions that set it —
                  then the one button that starts it. The conditions wrap onto their own lines on
                  a narrow screen rather than squeezing Play live off the end. */}
              <div style={idleLeftStyle}>
                <span style={idleStatStyle}>{idleExtra}</span>
                {controls}
              </div>
              {/* Upload-and-grade, then play-and-be-graded — the quieter answer first, so the
                  primary button keeps the end of the bar it has always held. */}
              {onScoreRecording && (
                <button className="tonal" onClick={onScoreRecording}>
                  Score a recording
                </button>
              )}
              {onPlay && (
                <button className="primary" disabled={!canPlay} onClick={onPlay}>
                  <PlayIcon /> Play live
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** Fade a bar out with the chrome — the library readers' helper verbatim, so all three hide
 *  identically (opacity, not `display`, so the 200ms transition has something to animate). */
function hide(base: CSSProperties, chrome: boolean): CSSProperties {
  return chrome ? base : { ...base, opacity: 0, pointerEvents: "none" };
}

/**
 * Hidden means INVISIBLE AND INERT, never un-laid-out: the whole point of the early mount is that
 * the engraving inside has a real full-screen box to lay out against before it is ever shown.
 *
 * The stage owns 1000–1003 (this backdrop, then its own chrome). Anything that must be ANSWERED
 * over the music — the tune check that Play live can open — belongs above that, on the app's
 * "over a reader" tier (1100); below it, the prompt opens behind the sheet and the press that
 * summoned it looks like a dead button.
 */
const overlayStyle = (open: boolean): CSSProperties => ({
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  // The library readers' reader grey — pages of engraved music end against the same backdrop here
  // as they do there, or the page card below has nothing to read against.
  background: "#525659",
  overflow: "hidden",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  visibility: open ? "visible" : "hidden",
  pointerEvents: open ? "auto" : "none",
  // Keep the notation clear of the notch/status bar (top) and home indicator (bottom); the chrome
  // sits over this padding, not over the music.
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  paddingLeft: "env(safe-area-inset-left, 0px)",
  paddingRight: "env(safe-area-inset-right, 0px)",
});

const scoreFillStyle: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};

const loadingStyle: CSSProperties = {
  margin: "auto",
  color: "#fff",
};

/**
 * The warm-paper tint: `FullscreenScore`/`PdfReader`'s layer verbatim, including its z-index, so
 * the three surfaces warm identically. `multiply` is what keeps the notation black — it darkens
 * the white ground toward cream and leaves ink alone — and 1001 puts it over the pages but under
 * the chrome (1002) and the count-in (1003), which stay their own colours.
 */
const warmOverlayStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1001,
  pointerEvents: "none",
  background: WARM_TINT,
  mixBlendMode: "multiply",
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
};

const topBarTitleStyle: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  lineHeight: 1.2,
  color: "#fff",
};

const titleTextStyle: CSSProperties = {
  maxWidth: "100%",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
  fontWeight: 600,
  fontSize: "0.9rem",
};

const subTextStyle: CSSProperties = {
  fontSize: "0.72rem",
  opacity: 0.75,
};

// A 44px tap target holding a single ✕ glyph. The glyph's font-size is its
// width, so it stays px while the title and subtitle beside it follow the
// text-size setting in rem — a bigger glyph would not make the button any
// easier to hit, only crowd the circle.
const barBtnStyle: CSSProperties = {
  minWidth: 44,
  height: 44,
  padding: "0 8px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "transparent",
  color: "#fff",
  fontSize: 18,
  lineHeight: 1,
  cursor: "pointer",
  flex: "0 0 auto",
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
  justifyContent: "flex-end",
  gap: 8,
  flexWrap: "wrap",
  width: "100%",
  color: "#fff",
};

const runStatStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  fontSize: "0.78rem",
  opacity: 0.85,
};

/** The idle half of the transport: the read-out plus the run's conditions, wrapping as needed. */
const idleLeftStyle: CSSProperties = {
  flex: "1 1 auto",
  minWidth: 0,
  display: "flex",
  alignItems: "center",
  gap: 8,
  flexWrap: "wrap",
};

/**
 * The idle read-out keeps its own width and lets the chips wrap under it — allowed to SHRINK it
 * was squeezed to nothing on a phone, which is the one width where "how long is this and how fast
 * am I about to play it" is hardest to find anywhere else.
 */
const idleStatStyle: CSSProperties = {
  flex: "0 0 auto",
  whiteSpace: "nowrap",
  fontSize: "0.78rem",
  opacity: 0.85,
};

/** The failed-mic line: it reads over the dark banner and never fights the transport for room. */
const micNoticeStyle: CSSProperties = {
  margin: 0,
  fontSize: "0.85rem",
  display: "flex",
  flexWrap: "wrap",
  columnGap: 8,
  alignItems: "baseline",
};

const micReasonStyle: CSSProperties = {
  fontSize: "0.72rem",
  opacity: 0.75,
};

/** One line, and never more than a third of the screen — the music is the point. */
const stripStyle: CSSProperties = {
  marginTop: 0,
  maxHeight: "22vh",
};

/**
 * The count-in numeral. Centred on the page rather than docked, because for those four beats it
 * is the only thing being read — and it is what stands in front of a sheet still engraving on a
 * piece opened straight into a run.
 */
const countInStyle: CSSProperties = {
  position: "absolute",
  inset: 0,
  zIndex: 1003,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 8,
  pointerEvents: "none",
  color: "#fff",
  textShadow: "0 2px 18px rgba(0,0,0,.75)",
};

const countInNumStyle: CSSProperties = {
  fontSize: "clamp(4rem, 26vmin, 12rem)",
  fontWeight: 700,
  lineHeight: 1,
  fontVariantNumeric: "tabular-nums",
};

const countInHintStyle: CSSProperties = {
  fontSize: "0.95rem",
  opacity: 0.9,
};
