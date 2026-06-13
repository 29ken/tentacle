import { useEffect, useRef, type ReactNode } from "react";
import { useLiveCents } from "./liveCents.ts";
import type { LiveGrade, UseLiveScore } from "./useLiveScore.ts";

/** The one element that updates per pitch reading (~47×/sec). Isolated in its
 *  own component + store subscription so those updates re-render ONLY this. */
function LiveCentsReadout() {
  const cents = useLiveCents();
  return (
    <span className="tuner-cents mono">
      {cents === null ? "listening…" : `${cents > 0 ? "+" : ""}${cents.toFixed(0)}¢`}
    </span>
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
}

/**
 * Presentational shell for the live play-along scorer, shared by the Play tab
 * (scale drills) and the Score tab (real pieces). It renders the count-in, the
 * current note + live cents, a horizontally-scrolling note strip that colours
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
}: LivePlayViewProps) {
  const stripRef = useRef<HTMLDivElement>(null);

  // Keep the active note scrolled into view as the piece plays.
  useEffect(() => {
    const el = stripRef.current?.querySelector<HTMLElement>('[data-active="true"]');
    el?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [live.index]);

  // Non-rest slots only, but remember each one's real timeline index for coloring/active.
  const playable = live.notes
    .map((n, i) => ({ n, i }))
    .filter(({ n }) => !n.isRest);
  const graded = live.notes.filter((n) => n.cents !== null);
  const greens = live.notes.filter((n) => n.grade === "green").length;

  return (
    <div className={wrapperClass}>
      <div className="row">
        <strong>{title ?? "Play along (live)"}</strong>
        {headerRight}
      </div>

      {controls}

      {live.phase === "countin" && (
        <div className="tuner-note">
          <span className="tuner-name">{live.countdown}</span>
          <span className="tuner-cents mono">get ready — play on the downbeat</span>
        </div>
      )}

      {live.phase === "playing" && (
        <div className="tuner-note">
          <span className="tuner-name">{live.notes[live.index]?.note ?? ""}</span>
          <LiveCentsReadout />
        </div>
      )}

      {(live.phase === "playing" || live.phase === "done") && (
        <div className="play-strip" ref={stripRef}>
          {playable.map(({ n, i }) => {
            const isActive = i === live.index && live.phase === "playing";
            return (
              <span key={i} className={chipClass(n.grade, isActive)} data-active={isActive}>
                {n.note}
              </span>
            );
          })}
        </div>
      )}

      {live.phase === "done" && (
        <div className="score-summary">
          <span className="big-score">{live.overall}</span>
          <span className="hint">
            / 100 &nbsp;·&nbsp; {greens}/{graded.length} green
            {live.tone && (
              <>
                {" "}
                &nbsp;·&nbsp; vibrato ±{(live.tone.vibratoCents / 2).toFixed(0)}¢ &nbsp;·&nbsp;
                steadiness ±{live.tone.steadinessCents.toFixed(0)}¢
              </>
            )}
          </span>
        </div>
      )}

      {live.error && <p className="status-bad mono">{live.error}</p>}

      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}
