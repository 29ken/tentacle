import { useEffect, useRef, type ReactNode } from "react";
import { comboState, isCleanRun, ON_FIRE_AT } from "./combo.ts";
import { FlameIcon, SparklesIcon } from "../ui/icons.tsx";
import { type Improvement } from "../scoring/improvement.ts";
import { ImprovementLine } from "../scoring/ImprovementLine.tsx";
import { type RhythmSummary } from "./liveMetrics.ts";
import { LiveMetronome, NoteStrip, centreActiveChip } from "./liveChrome.tsx";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";
import { useSkillLevel } from "../state/useSkillLevel.ts";
import type { UseLiveScore } from "./useLiveScore.ts";
import { useTf } from "../i18n.ts";

/** "3 notes behind the beat (~180 ms)" — the right-pitch-wrong-time readout.
 *  A measured tempo drift adds ", rushing" / ", dragging": the player pulled
 *  progressively ahead of (or fell behind) the click over the take. Under
 *  Beginner strictness the "(~180 ms)" figure is dropped — which notes and
 *  which direction is the useful part; milliseconds are engineer talk. */
function rhythmLabel(r: RhythmSummary, plainWords: boolean): string {
  const what =
    r.lateCount && r.earlyCount
      ? "off the beat"
      : r.lateCount
        ? "behind the beat"
        : "ahead of the beat";
  const drift =
    r.trendMsPerBeat == null ? "" : r.trendMsPerBeat < 0 ? ", rushing" : ", dragging";
  const ms = plainWords ? "" : ` (~${r.medianAbsMs} ms)`;
  return `${r.offCount} note${r.offCount === 1 ? "" : "s"} ${what}${ms}${drift}`;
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
   * Bring the result into view when a run finishes.
   *
   * For the surfaces that play on the full-screen sheet (`PerformStage`): the take is graded
   * behind an overlay that then closes, so the score would otherwise land somewhere below an
   * unscrolled page. The bare scale-drill surface, which never leaves the page, leaves it off.
   *
   * (This replaces `stageOnPlay`. That prop applied `.live-stage` — the fixed overlay that
   * stacked a content-fitted engraving over the metronome — which is exactly the presentation
   * `PerformStage` exists to retire: a real page of music instead of a ribbon of notation.)
   */
  scrollToScoreOnDone?: boolean;
  /**
   * How this take compares with their last go at the same piece.
   *
   * Computed by the caller (which is what knows the history key) and passed in,
   * so this view stays a dumb renderer. The score docks every shaky note on both
   * pitch and completeness, so for a beginner the absolute number barely moves for
   * months — this line is the part of the result that reflects what they did today.
   */
  improvement?: Improvement | null;
  /**
   * The server deep report's score, once it has graded this same take.
   *
   * Both engines score the take out of 100, but only one of them can be THE
   * score — so when the deep number arrives it takes the headline (it is
   * rendered with the rest of the report, above) and the on-device number
   * demotes itself to a "quick score N, refined to M" line. Null/absent while
   * the live number is still the score of record.
   */
  supersededBy?: number | null;
  /** A deep report can be fetched for this take, so the live number is a QUICK
   *  score that may still move — labelled as such up front. */
  refinable?: boolean;
}

/**
 * Presentational shell for the live play-along scorer, shared by the Play tab
 * (scale drills) and the Score tab (real pieces). It renders the count-in, an
 * on-screen metronome, a horizontally-scrolling note strip that colours
 * green/yellow/red in real time (SmartMusic/MakeMusic style) and follows along,
 * and the final score. All scoring lives in `useLiveScore`.
 *
 * Where there is notation, the RUN itself now happens on `PerformStage` — the library reader,
 * full screen, with the count-in and metronome over the page — and this view is what the player
 * comes back to for the setup and the report.
 */
export function LivePlayView({
  live,
  controls,
  headerRight,
  title,
  hint,
  wrapperClass = "panel",
  scrollToScoreOnDone = false,
  supersededBy = null,
  refinable = false,
  improvement = null,
}: LivePlayViewProps) {
  const tf = useTf();
  const stripRef = useRef<HTMLDivElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scrollToScoreOnDone || live.phase !== "done") return;
    wrapRef.current
      ?.querySelector(".score-summary")
      ?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [scrollToScoreOnDone, live.phase]);

  // Keep the active note centred as the piece plays — the strip scrolls, never the page
  // (see `centreActiveChip`).
  useEffect(() => {
    centreActiveChip(stripRef.current);
  }, [live.index]);

  const graded = live.notes.filter((n) => n.cents !== null);
  const greens = live.notes.filter((n) => n.grade === "green").length;
  // Beginner strictness doubles as a reading-level signal — no "(~180 ms)".
  const plainWords = useSkillLevel((s) => s.level) === "beginner";
  const combo = comboState(live.notes);
  // "Flawless" needs the beat too — all-green pitch with dragged/rushed notes isn't it.
  const cleanRun = live.phase === "done" && isCleanRun(live.notes) && !live.rhythm;

  return (
    <div ref={wrapRef} className={wrapperClass}>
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
            {combo.onFire ? <FlameIcon size={20} filled /> : <SparklesIcon size={20} />}
          </span>
          <span className="combo-count">{combo.current}</span>
          <span className="combo-label">
            {combo.onFire ? "on fire!" : "in a row"}
          </span>
        </div>
      )}

      {(live.phase === "playing" || live.phase === "done") && (
        <NoteStrip
          notes={live.notes}
          index={live.index}
          playing={live.phase === "playing"}
          scrollRef={stripRef}
        />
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
          aria-label={[
            supersededBy == null
              ? tf("Score {score} out of 100", { score: live.overall ?? "—" })
              : tf("Quick score {score}, refined to {refined} out of 100 by the full report above", {
                  score: live.overall ?? "—",
                  refined: supersededBy,
                }),
            improvement ? improvement.label : "",
            tf("{n} of {total} notes in tune", { n: greens, total: graded.length }) +
              (live.rhythm ? `, ${rhythmLabel(live.rhythm, plainWords)}` : "") +
              (live.partial ? `, ${tf("stopped early", {})}` : ""),
          ]
            .filter(Boolean)
            .join(". ") + "."}
        >
          {/* Once the full report has graded this take there is exactly ONE score
              on the screen, and it is that one: the quick number stops being a
              headline and shrinks into the line below, next to the rest of the
              take's detail (greens, streak, tone) which the deep report doesn't
              carry. Two big numbers of equal weight would leave the player to
              arbitrate between two engines — and deleting the first outright
              would read as the app quietly taking a score away. */}
          {supersededBy == null && (
            <span className="big-score" aria-hidden="true">{live.overall}</span>
          )}
          {/* The line a beginner can actually act on. The score docks every shaky
              note on both pitch and completeness — their weakest axes — so the
              absolute number sits in the 30s for months while they genuinely
              improve. Against their own last go it says something true at every level. */}
          <ImprovementLine value={improvement} />
          <span className="hint" aria-hidden="true">
            {supersededBy == null ? (
              // A take that can still be sent for a full report is showing a
              // PROVISIONAL number — say so now, so the better one lands as a
              // refinement rather than as a contradiction.
              <>/ 100{refinable && <> &nbsp;·&nbsp; quick score</>}</>
            ) : (
              <>
                quick score {live.overall} &nbsp;·&nbsp; refined to {supersededBy} by the full
                report above
              </>
            )}
            {/* The three parts the one number fuses. A take can be 88 on
                rhythm and 44 on pitch, and the fused 52 says neither — which
                for a beginner is the difference between "I'm bad at this" and
                "my timing is fine, it's my fingers". */}
            {live.parts && (
              <>
                &nbsp;·&nbsp; pitch {Math.round(live.parts.pitch)}
                {live.parts.rhythm != null && <> &nbsp;·&nbsp; rhythm {Math.round(live.parts.rhythm)}</>}
                {live.parts.completeness < 1 && (
                  <> &nbsp;·&nbsp; played {Math.round(live.parts.completeness * 100)}% of the notes</>
                )}
              </>
            )}
            &nbsp;·&nbsp; {greens}/{graded.length} green
            {live.rhythm && <> &nbsp;·&nbsp; {rhythmLabel(live.rhythm, plainWords)}</>}
            {live.partial && <> &nbsp;·&nbsp; stopped early</>}
            {combo.best >= ON_FIRE_AT && !cleanRun && (
              <>
                {" "}
                &nbsp;·&nbsp; best streak {combo.best}{" "}
                <FlameIcon size={14} filled style={{ verticalAlign: "-2px" }} />
              </>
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
