import { isDownbeat } from "./metronome.ts";
import { TIMING_OFF_MS } from "./liveMetrics.ts";
import type { LiveGrade, LiveNoteState } from "./useLiveScore.ts";
import { useTf } from "../i18n.ts";

/**
 * The live run's read-outs — the metronome and the note strip — as their own components.
 *
 * WHY THEY LIVE HERE. Both are wanted in two places now: stacked in the inline `LivePlayView`
 * (the setup screen's own view of a run) and overlaid on the sheet in `PerformStage` (the
 * full-screen reader you actually record against). They were written inline in `LivePlayView`,
 * which would have meant either a circular import between the two surfaces or a second copy of
 * the beat arithmetic — and a metronome that disagreed with itself between two views of the same
 * run is exactly the bug worth designing out.
 */

/**
 * On-screen metronome shown while playing — one dot per beat in the bar, the
 * current beat lit and pulsing, the downbeat accented. Driven off `live.beat`
 * (the click index the scorer flips with the audible click), so it stays in
 * step with the count whatever the time signature.
 */
export function LiveMetronome({
  beat,
  countInBeats,
  beatsPerMeasure,
  pickupBeats,
}: {
  beat: number;
  countInBeats: number;
  beatsPerMeasure: number;
  pickupBeats: number;
}) {
  const bar = Math.max(1, beatsPerMeasure);
  const pieceBeat = beat - countInBeats;
  // Position within the current bar (0-based). This metronome only shows once the
  // piece is playing (pieceBeat ≥ 0); the count-in branch is a defensive fallback,
  // offsetting by the pickup so beat one sits on the barline.
  const posInBar =
    pieceBeat < 0 ? ((beat % bar) + bar) % bar : ((((pieceBeat - pickupBeats) % bar) + bar) % bar);
  const onDownbeat = isDownbeat(beat, countInBeats, bar, pickupBeats);
  return (
    <div className="live-metronome" aria-hidden="true">
      {/* key={beat} remounts the pulse each beat so its flash animation restarts. */}
      <span key={beat} className={["metronome-pulse", onDownbeat ? "accent" : ""].join(" ")} />
      <div className="metronome-dots">
        {Array.from({ length: bar }, (_, i) => (
          <span
            key={i}
            className={[
              "metronome-dot",
              i === posInBar ? "on" : "",
              i === posInBar && onDownbeat ? "accent" : "",
            ].join(" ")}
          />
        ))}
      </div>
    </div>
  );
}

export function chipClass(grade: LiveGrade, active: boolean): string {
  if (active) return "chip chip-active";
  if (grade === "green") return "chip grade-green";
  if (grade === "yellow") return "chip grade-yellow";
  if (grade === "red") return "chip grade-red";
  if (grade === "missing") return "chip grade-missing";
  return "chip";
}

/** CSS grade colour var for a per-voice dot (unheard/masked → the "missing" grey). */
function voiceColorVar(grade: LiveGrade): string {
  const g = grade === "green" || grade === "yellow" || grade === "red" ? grade : "missing";
  return `var(--grade-${g})`;
}

/**
 * The horizontally-scrolling note strip: one chip per playable note, coloured green/yellow/red
 * as the run grades it, the current note lit, and the strip scrolled to keep it centred.
 *
 * `scrollRef` is the caller's, because keeping the active chip centred is a scroll of THIS
 * element and the effect that does it lives with whichever surface owns the layout.
 */
export function NoteStrip({
  notes,
  index,
  playing,
  scrollRef,
  style,
}: {
  notes: readonly LiveNoteState[];
  /** Index into `notes` of the note being played right now (-1 = none). */
  index: number;
  /** Is the run sounding? (a finished take lights no chip). */
  playing: boolean;
  scrollRef?: React.RefObject<HTMLDivElement>;
  style?: React.CSSProperties;
}) {
  const tf = useTf();
  // Non-rest slots only, but remember each one's real timeline index for coloring/active.
  const playable = notes.map((n, i) => ({ n, i })).filter(({ n }) => !n.isRest);
  return (
    <div className="play-strip" ref={scrollRef} style={style}>
      {playable.map(({ n, i }) => {
        const isActive = i === index && playing;
        // Right pitch, wrong time: tag the chip late/early instead of letting
        // the off-beat window read as an intonation error.
        const offBeat = n.timingMs != null && Math.abs(n.timingMs) > TIMING_OFF_MS;
        return (
          <span key={i} className={chipClass(n.grade, isActive)} data-active={isActive}>
            {n.note}
            {offBeat && !isActive && (
              <span style={{ fontSize: "0.62em", opacity: 0.8, marginLeft: 3 }}>
                {n.timingMs! > 0 ? "late" : "early"}
              </span>
            )}
            {n.voices && !isActive && (
              // Double stop: a small dot per voice (low→high), each coloured by its
              // own grade — the chip itself already shows the weakest as a summary.
              <span
                style={{ display: "inline-flex", gap: 2, marginLeft: 4, verticalAlign: "middle" }}
              >
                {n.voices.map((v, k) => (
                  <span
                    key={k}
                    title={tf(k === 0 ? "low: {cents}" : "high: {cents}", {
                      cents: v.cents != null ? `${v.cents > 0 ? "+" : ""}${Math.round(v.cents)}¢` : "—",
                    })}
                    style={{
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      background: voiceColorVar(v.grade),
                      display: "inline-block",
                    }}
                  />
                ))}
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

/**
 * Keep the active chip centred in a strip — the effect body, shared by both surfaces.
 *
 * Scrolls ONLY the strip, never the page: `scrollIntoView` walks every scrollable ancestor
 * (incl. the document), so firing it each beat kept yanking the whole view back and pinned the
 * player so they could not scroll up to the notation.
 */
export function centreActiveChip(strip: HTMLDivElement | null): void {
  const el = strip?.querySelector<HTMLElement>('[data-active="true"]');
  if (!strip || !el) return;
  const stripRect = strip.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const delta = elRect.left + elRect.width / 2 - (stripRect.left + stripRect.width / 2);
  strip.scrollTo({ left: strip.scrollLeft + delta, behavior: "smooth" });
}
