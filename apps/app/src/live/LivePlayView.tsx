import { useEffect, useRef, type ReactNode } from "react";
import { comboState, isCleanRun, ON_FIRE_AT } from "./combo.ts";
import { TIMING_OFF_MS, type RhythmSummary } from "./liveMetrics.ts";
import { isDownbeat } from "./metronome.ts";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import type { LiveGrade, UseLiveScore } from "./useLiveScore.ts";

/**
 * On-screen metronome shown while playing — one dot per beat in the bar, the
 * current beat lit and pulsing, the downbeat accented. Driven off `live.beat`
 * (the click index the scorer flips with the audible click), so it stays in
 * step with the count whatever the time signature.
 */
function LiveMetronome({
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
    pieceBeat < 0
      ? ((beat % bar) + bar) % bar
      : ((((pieceBeat - pickupBeats) % bar) + bar) % bar);
  const onDownbeat = isDownbeat(beat, countInBeats, bar, pickupBeats);
  return (
    <div className="live-metronome" aria-hidden="true">
      {/* key={beat} remounts the pulse each beat so its flash animation restarts. */}
      <span
        key={beat}
        className={["metronome-pulse", onDownbeat ? "accent" : ""].join(" ")}
      />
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

function chipClass(grade: LiveGrade, active: boolean): string {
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

/** "3 notes behind the beat (~180 ms)" — the right-pitch-wrong-time readout.
 *  A measured tempo drift adds ", rushing" / ", dragging": the player pulled
 *  progressively ahead of (or fell behind) the click over the take. */
function rhythmLabel(r: RhythmSummary): string {
  const what =
    r.lateCount && r.earlyCount
      ? "off the beat"
      : r.lateCount
        ? "behind the beat"
        : "ahead of the beat";
  const drift =
    r.trendMsPerBeat == null ? "" : r.trendMsPerBeat < 0 ? ", rushing" : ", dragging";
  return `${r.offCount} note${r.offCount === 1 ? "" : "s"} ${what} (~${r.medianAbsMs} ms)${drift}`;
}

interface LivePlayViewProps {
  live: UseLiveScore;
  /** Source-specific controls (drill picker / piece banner + the start/stop button). */
  controls: ReactNode;
  /** Optional header content on the right (e.g. an A4 selector). */
  headerRight?: ReactNode;
  title?: string;
  hint?: ReactNode;
  /** Outer wrapper class. "panel" (default) when standalone; "" when embedded. */
  wrapperClass?: string;
  /**
   * Take over the whole screen while a run is under way (count-in + playing):
   * the notation fills the top and the metronome marking sits right under it,
   * so the sheet + count appear hands-free without scrolling past the setup
   * controls. Used by the piece play-along (which has notation); the bare
   * scale-drill surface leaves it off. Collapses back to the inline view when
   * the run ends so the score + report read in normal flow.
   */
  stageOnPlay?: boolean;
}

/**
 * Presentational shell for the live play-along scorer, shared by the Play tab
 * (scale drills) and the Score tab (real pieces). It renders the count-in, an
 * on-screen metronome, a horizontally-scrolling note strip that colours
 * green/yellow/red in real time (SmartMusic/MakeMusic style) and follows along,
 * and the final score. All scoring lives in `useLiveScore`.
 */
export function LivePlayView({
  live,
  controls,
  headerRight,
  title,
  hint,
  wrapperClass = "panel",
  stageOnPlay = false,
}: LivePlayViewProps) {
  const stripRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  // While a run is under way, the player takes over the screen (see `.live-stage`
  // in styles.css) so the sheet music + metronome are right there. The notation
  // already follows the cursor (placeCursorAtBeat scrolls block:"nearest"), so
  // no extra scrolling is needed.
  const onStage = stageOnPlay && (live.phase === "countin" || live.phase === "playing");

  // When the run ends the stage collapses back to the inline view; bring the
  // score into view so the result isn't left below an unscrolled page.
  useEffect(() => {
    if (!stageOnPlay || live.phase !== "done") return;
    wrapRef.current
      ?.querySelector(".score-summary")
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [stageOnPlay, live.phase]);

  // Keep the active note centred as the piece plays — but scroll ONLY the note
  // strip, never the page. `scrollIntoView` walks every scrollable ancestor
  // (incl. the document), so firing it each beat kept yanking the whole view
  // back and pinned the player so they couldn't scroll up to the notation.
  useEffect(() => {
    const strip = stripRef.current;
    const el = strip?.querySelector<HTMLElement>('[data-active="true"]');
    if (!strip || !el) return;
    const stripRect = strip.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const delta =
      elRect.left + elRect.width / 2 - (stripRect.left + stripRect.width / 2);
    strip.scrollTo({ left: strip.scrollLeft + delta, behavior: "smooth" });
  }, [live.index]);

  // Non-rest slots only, but remember each one's real timeline index for coloring/active.
  const playable = live.notes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => !n.isRest);
  const graded = live.notes.filter((n) => n.cents !== null);
  const greens = live.notes.filter((n) => n.grade === "green").length;
  const combo = comboState(live.notes);
  // "Flawless" needs the beat too — all-green pitch with dragged/rushed notes isn't it.
  const cleanRun = live.phase === "done" && isCleanRun(live.notes) && !live.rhythm;

  return (
    <div ref={wrapRef} className={[wrapperClass, onStage ? "live-stage" : ""].join(" ").trim()}>
      <div className="row live-head">
        <strong>{title ?? "Play along (live)"}</strong>
        {headerRight}
      </div>

      {controls}

      {live.phase === "countin" && (
        <div className="tuner-note">
          <span className="tuner-name">{live.countdown}</span>
          <span className="tuner-cents mono">
            {live.pickupBeats > 0
              ? "get ready — come in on the pickup"
              : "get ready — play on the downbeat"}
          </span>
        </div>
      )}

      {live.phase === "playing" && (
        <LiveMetronome
          beat={live.beat}
          countInBeats={live.countInBeats}
          beatsPerMeasure={live.beatsPerMeasure}
          pickupBeats={live.pickupBeats}
        />
      )}

      {live.phase === "playing" && combo.current >= 2 && (
        <div
          className={["live-combo", combo.onFire ? "combo-fire" : ""].join(" ")}
          aria-live="polite"
          key={combo.onFire ? "fire" : "combo"}
        >
          <span className="combo-flame" aria-hidden="true">
            {combo.onFire ? "🔥" : "✨"}
          </span>
          <span className="combo-count">{combo.current}</span>
          <span className="combo-label">
            {combo.onFire ? "on fire!" : "in a row"}
          </span>
        </div>
      )}

      {(live.phase === "playing" || live.phase === "done") && (
        <div className="play-strip" ref={stripRef}>
          {playable.map(({ n, i }) => {
            const isActive = i === live.index && live.phase === "playing";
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
                        title={`${k === 0 ? "low" : "high"}: ${
                          v.cents != null ? `${v.cents > 0 ? "+" : ""}${Math.round(v.cents)}¢` : "—"
                        }`}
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
      )}

      {cleanRun && (
        <div className="all-green-burst" aria-live="polite">
          <span className="confetti" aria-hidden="true">
            {Array.from({ length: 9 }, (_, i) => (
              <i key={i} style={{ "--ci": i } as React.CSSProperties} />
            ))}
          </span>
          <strong>All green!</strong>
          <span>Every note in tune — a flawless take.</span>
        </div>
      )}

      {live.phase === "done" && (
        <div
          className="score-summary"
          role="status"
          aria-live="polite"
          aria-label={`Score ${live.overall} out of 100. ${greens} of ${graded.length} notes in tune${live.rhythm ? `, ${rhythmLabel(live.rhythm)}` : ""}${live.partial ? ", stopped early" : ""}.`}
        >
          <span className="big-score" aria-hidden="true">{live.overall}</span>
          <span className="hint" aria-hidden="true">
            / 100 &nbsp;·&nbsp; {greens}/{graded.length} green
            {live.rhythm && <> &nbsp;·&nbsp; {rhythmLabel(live.rhythm)}</>}
            {live.partial && <> &nbsp;·&nbsp; stopped early</>}
            {combo.best >= ON_FIRE_AT && !cleanRun && (
              <> &nbsp;·&nbsp; best streak {combo.best} 🔥</>
            )}
            {live.tone && (
              <>
                {" "}
                &nbsp;·&nbsp; vibrato ±{(live.tone.vibratoCents / 2).toFixed(0)}¢ &nbsp;·&nbsp;
                steadiness ±{live.tone.steadinessCents.toFixed(0)}¢
              </>
            )}
            {/* Detector-tuning export: the take's raw frame log as a JSON
                bundle, replayable offline via eval/rhythm — see its README. */}
            {" "}
            &nbsp;·&nbsp;
            <button
              type="button"
              className="linklike"
              style={{ font: "inherit", color: "inherit", textDecoration: "underline", background: "none", border: 0, padding: 0 }}
              onClick={() => {
                const json = live.rhythmBundle();
                if (!json) return;
                // HHMMSS suffix: scripted experiment takes of the same piece
                // (see eval/rhythm/README.md) must not overwrite each other.
                const t = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
                void shareOrSaveFile(
                  new File([json], `rhythm_${fileStem(title, "take")}_${t}.json`, {
                    type: "application/json",
                  }),
                );
              }}
            >
              rhythm data
            </button>
          </span>
        </div>
      )}

      {live.error && <p className="status-bad mono">{live.error}</p>}

      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
