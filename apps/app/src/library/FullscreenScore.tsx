import { useEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { ScoreView, type AnnotationProps } from "../omr/ScoreView.tsx";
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
import { WRITER_DEFAULT_TOOL, type AnnotTool } from "./layout/penRouting.ts";
import { addMark, canRedo, canUndo, removeMarks, useAnnot } from "./annot/markDoc.ts";
import { PEN_COLOR } from "./annot/exportPdf.ts";
import type { StampSymbol } from "./annot/types.ts";

/**
 * Full-screen, page-flipping sheet-music reader for a library piece.
 *
 * WHAT THIS IS NOW (and why it is so much smaller than it was). The reader used to own its own
 * OpenSheetMusicDisplay engine, its own paginated render, its own pinch/pan/seek gesture layer
 * and its own marks overlay — a second, parallel implementation of everything `ScoreView`
 * already does. The two drifted, and freehand ink could not be page-anchored on this surface
 * because it reflowed on every note-size change and rotation.
 *
 * So this reader now RENDERS THROUGH `ScoreView` — the one frozen engraving, pinch-zoomed by a
 * viewport transform, with page-frame ink and the page-break lock all built in and already
 * proven on device. What is left here is exactly the part `ScoreView` does not do: the immersive
 * full-screen shell, and the playback TRANSPORT (Listen engine + scrubber + part picker + the
 * play-along / download / mark-up actions). Playback drives `ScoreView`'s cursor by beat and
 * `ScoreView` follows it; tapping or dragging on the score seeks back through `onSeekBeat`.
 *
 * BEATS vs SECONDS, the one subtlety worth stating: the score cursor tracks NOTES (a beat, which
 * jumps back on a repeat) while the transport tracks the PERFORMANCE CLOCK (elapsed seconds,
 * repeats expanded, monotonic). They are deliberately two different quantities from two different
 * ListenButton callbacks (`onBeat` vs `onTime`) — see the callbacks below.
 */

/**
 * The stamp a fresh reader offers — a bow direction, matching `PdfReader` and `ScoreView` so the
 * surfaces open the same way. Bowings are what a string player marks first; a fingering is chosen
 * per passage.
 */
const DEFAULT_STAMP: StampSymbol = "bowDown";

/**
 * Above the annotation tool bar (`StampPalette` docks at z 1002 and can be dragged to any edge). On
 * a phone that bar is wider than the screen, so at an equal z-index it paints over the top-right
 * corner and the later sibling wins — the ways out of marking mode have to outrank it.
 */
const ABOVE_PALETTE_Z = 1004;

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
  onPlayAlong,
  onClose,
}: {
  musicXmlUrl: string;
  /** What the in-reader Listen button should play. */
  listen: { target: AnalyzeTarget; title: string; tempoMap?: [number, number][] };
  downloadUrl: string;
  /** Leave the reader for the live play-along screen. */
  onPlayAlong: () => void;
  onClose: () => void;
}) {
  const listenRef = useRef<ListenHandle>(null);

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
   * The score cursor's beat, handed to `ScoreView` as `cursorBeat`. Driven by playback (`onBeat`)
   * while sounding, and by a tap/line-drag on the score (`onSeekBeat`) while stopped. Never set
   * to null — the line stays put as a place-marker when playback stops, which is also the handle
   * you grab to seek.
   */
  const [beat, setBeat] = useState<number>(0);

  // --- annotation ----------------------------------------------------------------------
  /**
   * Marking mode. Off, the palette is hidden and the tool is `select`, so `ScoreView` draws saved
   * marks read-only and the transport owns the bottom edge; on, `ScoreView` renders the shared
   * `StampPalette` and the transport stands down (the two never fight for the same pixels). The
   * gate is which annotation callbacks we pass: the palette shows only when `onStampChange` /
   * `onInkColorChange` are present, so passing them only while marking is what toggles it — while
   * `onToolChange` is ALWAYS passed, so a Pencil landing on the sheet can arm the writer and enter
   * this mode on its own (see the annotation object below).
   */
  const [annotating, setAnnotating] = useState(false);
  const [tool, setTool] = useState<AnnotTool>("select");
  const [stampSymbol, setStampSymbol] = useState<StampSymbol>(DEFAULT_STAMP);
  const [inkColor, setInkColor] = useState<string>(PEN_COLOR);
  /** Marks the current layout could not place. Surfaced, never silently dropped. */
  const [skipped, setSkipped] = useState(0);

  const scoreId = markScoreId(listen.target);
  const annotHistory = useAnnot((s) => s.history);
  const annotScoreId = useAnnot((s) => s.scoreId);
  const annotLoading = useAnnot((s) => s.loading);
  const annotSaveFailed = useAnnot((s) => s.saveFailed);
  const applyMarks = useAnnot((s) => s.apply);
  // Is the global, single-document marks store actually holding THIS score right now? `open()` is
  // async (flush → placeholder → read), and writing onto the wrong document during that window
  // destroys the real one — so every read/write is gated on this, exactly as the old reader did.
  const annotReady = annotScoreId === scoreId && !annotLoading;
  const marks = annotReady ? annotHistory.present.marks : [];

  useEffect(() => {
    setSkipped(0);
    void useAnnot.getState().open(scoreId);
  }, [scoreId]);

  // Leaving must not lose the last stroke: `useAnnot` debounces writes, so flush on unmount.
  useEffect(() => () => void useAnnot.getState().flush(), []);

  const enterAnnotating = () => {
    setAnnotating(true);
    setTool((t) => (t === "select" ? WRITER_DEFAULT_TOOL : t));
  };
  const exitAnnotating = () => {
    setAnnotating(false);
    setTool("select");
  };

  /**
   * A tap on a bar, or a drop of the dragged playback line, reported by `ScoreView`. Move the
   * cursor there; if we're already sounding, re-seek playback to it (a notation beat — the first
   * pass through that bar), otherwise just park the line and let the Play button start from it.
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
    onAdd: (m) => applyMarks((d) => addMark(d, m)),
    onErase: (ids) => applyMarks((d) => removeMarks(d, ids)),
    onSkippedChange: setSkipped,
    // Always present: lets a Pencil landing on the sheet arm the writer and enter marking mode.
    onToolChange: (t) => {
      setTool(t);
      setAnnotating(true);
    },
    // Present only while marking — their presence is what makes `ScoreView` render the palette.
    ...(annotating
      ? {
          onStampChange: setStampSymbol,
          onInkColorChange: setInkColor,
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
          ScoreView's. The shell only fills it and wraps it with the transport below. */}
      <div style={scoreFillStyle}>
        <ScoreView
          musicXmlUrl={musicXmlUrl}
          cursorBeat={beat}
          onSeekBeat={onSeekBeat}
          annotation={annotation}
          immersive
        />
      </div>

      <button aria-label="Exit full screen" style={closeStyle} onClick={onClose}>
        ✕
      </button>

      {/* The way out of marking mode — beside ✕, never inside the palette (whose trailing end is
          clipped by the reader's overflow on a phone). Above the palette so it stays reachable. */}
      {annotating && (
        <button aria-label="Finish marking up" style={doneMarkingStyle} onClick={exitAnnotating}>
          Done
        </button>
      )}

      {/* Marks the current layout could not place — never silent (a missing bowing is
          indistinguishable from one the app lost). Hidden while marking (the palette is up). */}
      {skipped > 0 && !annotating && (
        <div style={skippedNoticeStyle}>
          {skipped} mark{skipped === 1 ? "" : "s"} could not be placed on this layout
        </div>
      )}

      {/* Marks that could not be stored anywhere. Not dismissible on purpose: the condition (a
          full disk) does not clear itself and every later edit is unsaved too. */}
      {annotSaveFailed && (
        <div style={saveFailedStyle}>Your marks aren’t being saved — this device is out of storage.</div>
      )}

      {/* The transport stands down while marking — the palette takes this edge. */}
      <div style={annotating ? { ...barStyle, display: "none" } : barStyle}>
        {/* Headless playback engine — the transport below drives it through listenRef. NOT passed
            a `timeline` prop: ListenButton's effect depends on it and its cleanup STOPS playback,
            so handing it one mid-song would cut the audio. It fetches its own from `target`. */}
        <div style={{ display: "none" }}>
          <ListenButton
            ref={listenRef}
            target={listen.target}
            title={listen.title}
            tempoMap={listen.tempoMap}
            parts={chosenParts}
            onParts={setScoreParts}
            // The score cursor follows the NOTES (a beat — jumps back on a repeat); the transport
            // follows the CLOCK (seconds — never does). Ignore the null onBeat fires on stop so the
            // line stays put as a place-marker.
            onBeat={(b) => {
              if (b != null && !scrubbingRef.current) setBeat(b);
            }}
            onTime={(sec) => {
              if (!scrubbingRef.current) setPlaySec(sec);
            }}
            onPlayingChange={setPlaying}
            onTimeline={setTimeline}
          />
        </div>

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

        <div style={actionRow}>
          <button className="primary" style={actionItemStyle} onClick={onPlayAlong}>
            <PlayIcon /> Play along
          </button>
          <button className="text-btn" style={actionItemStyle} onClick={enterAnnotating}>
            ✎ Mark up
          </button>
          <a
            className="text-btn"
            style={downloadStyle}
            href={downloadUrl}
            target="_blank"
            rel="noreferrer"
            download
          >
            Download
          </a>
        </div>
      </div>
    </div>,
    document.body,
  );
}

const overlayStyle: CSSProperties = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  background: "#fff",
  overflow: "hidden",
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  // Keep the notation clear of the notch/status bar (top) and home indicator (bottom); the chrome
  // sits over this padding, not over the music.
  paddingTop: "calc(env(safe-area-inset-top, 0px) + 16px)",
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 16px)",
  paddingLeft: "env(safe-area-inset-left, 0px)",
  paddingRight: "env(safe-area-inset-right, 0px)",
};

/** Fills the shell so the immersive `ScoreView` inside takes the whole height. */
const scoreFillStyle: CSSProperties = {
  flex: "1 1 auto",
  minHeight: 0,
  display: "flex",
  flexDirection: "column",
};

const roundBtn: CSSProperties = {
  position: "absolute",
  zIndex: 1002,
  minWidth: 44,
  height: 44,
  padding: "0 12px",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  borderRadius: 999,
  border: "none",
  background: "rgba(0,0,0,.6)",
  color: "#fff",
  fontSize: 16,
  lineHeight: 1,
  cursor: "pointer",
};

const closeStyle: CSSProperties = {
  ...roundBtn,
  zIndex: ABOVE_PALETTE_Z, // stays reachable over a top-docked palette
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  right: "calc(env(safe-area-inset-right, 0px) + 10px)",
  fontSize: 20,
};

/** Immediately left of ✕ — same corner, wide enough to read as a word. */
const doneMarkingStyle: CSSProperties = {
  ...roundBtn,
  zIndex: ABOVE_PALETTE_Z,
  top: "calc(env(safe-area-inset-top, 0px) + 10px)",
  right: "calc(env(safe-area-inset-right, 0px) + 58px)",
  width: "auto",
  minWidth: 64,
  padding: "0 14px",
  fontSize: 14,
  fontWeight: 700,
};

const skippedNoticeStyle: CSSProperties = {
  position: "absolute",
  left: 12,
  right: 12,
  top: "calc(env(safe-area-inset-top, 0px) + 64px)",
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
  top: "calc(env(safe-area-inset-top, 0px) + 102px)",
  zIndex: 1003,
  margin: "0 auto",
  maxWidth: 420,
  padding: "8px 12px",
  borderRadius: 10,
  background: "rgba(185, 28, 28, 0.96)",
  color: "#fff",
  fontSize: "0.8rem",
  textAlign: "center",
};

const barStyle: CSSProperties = {
  position: "absolute",
  left: 0,
  right: 0,
  bottom: 0,
  zIndex: 1001,
  display: "flex",
  flexDirection: "column",
  gap: 10,
  alignItems: "center",
  justifyContent: "center",
  padding: 12,
  paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 12px)",
  background: "rgba(0,0,0,.6)",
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
// Part chips: one line, scrolled sideways rather than wrapped — an orchestral score has far too
// many parts to stack, and the bar must not grow taller than the music.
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
const actionRow: CSSProperties = {
  display: "flex",
  gap: 8,
  alignItems: "stretch",
  justifyContent: "center",
  width: "100%",
  maxWidth: 420,
};
const actionItemStyle: CSSProperties = { flex: 1 };
const downloadStyle: CSSProperties = {
  ...actionItemStyle,
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 44,
  color: "#fff",
};
