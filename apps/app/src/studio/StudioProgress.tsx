import type { CSSProperties, ReactNode } from "react";
import { ClockIcon, PlayIcon, TrophyIcon } from "../ui/icons.tsx";
import { hoursLabel, scoreTrend, weekScore } from "./studioStats.ts";
import type { PracticeRun } from "../state/history.ts";

/**
 * "Your progress" — the studio's rear-view mirror, under the plan.
 *
 * The ring is the average grade of the week's recorded runs. It is called Avg
 * score rather than anything grander because that is exactly what it measures:
 * we have no way to observe focus, so we don't claim to. With nothing recorded
 * this week the ring is empty and says so instead of showing a confident 0%.
 */
export function StudioProgress({
  runs,
  weekMs,
  achievements,
}: {
  runs: PracticeRun[];
  weekMs: number;
  achievements: number;
}) {
  const { avg, takes } = weekScore(runs);
  const trend = scoreTrend(runs);
  const pct = avg == null ? 0 : Math.round(avg);

  return (
    <section className="studio-progress">
      <h2 className="studio-sec">Your progress</h2>
      <div className="studio-progress-body">
        <div className="studio-ring-wrap">
          <span
            className="studio-ring"
            style={{ "--p": pct } as CSSProperties}
            role="img"
            aria-label={avg == null ? "No graded runs this week" : `Average score ${pct} percent`}
          >
            <span className="studio-ring-in">
              <span className="studio-ring-value">{avg == null ? "—" : pct}</span>
              <span className="studio-ring-unit">{avg == null ? "" : "%"}</span>
            </span>
          </span>
          <span className="studio-ring-label">Avg score</span>
        </div>

        <ul className="studio-stat-list">
          <StatRow icon={<ClockIcon />} value={`${hoursLabel(weekMs)} hrs`} label="This week" />
          <StatRow icon={<PlayIcon />} value={String(takes)} label="Graded takes" />
          <StatRow icon={<TrophyIcon />} value={String(achievements)} label="Achievements" />
        </ul>
      </div>

      <Trend points={trend} />
    </section>
  );
}

function StatRow({ icon, value, label }: { icon: ReactNode; value: string; label: string }) {
  return (
    <li className="studio-stat-row">
      <span className="studio-stat-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="studio-stat-text">
        <b>{value}</b>
        <span>{label}</span>
      </span>
    </li>
  );
}

/**
 * Seven days of grade average. A day with no run is a gap, not a zero — the
 * line skips it, so a rest day never reads as a collapse in playing. Drawn only
 * once at least two days have a score; below that there's no trend to show.
 */
function Trend({ points }: { points: (number | null)[] }) {
  const scored = points.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => p.v != null);
  if (scored.length < 2) return null;

  const W = 240;
  const H = 46;
  const PAD = 5;
  const lo = Math.min(...scored.map((p) => p.v));
  const hi = Math.max(...scored.map((p) => p.v));
  const span = hi - lo || 1;
  const x = (i: number) => PAD + (i / (points.length - 1)) * (W - PAD * 2);
  const y = (v: number) => H - PAD - ((v - lo) / span) * (H - PAD * 2);

  const d = scored.map((p, n) => `${n ? "L" : "M"}${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`).join(" ");
  const last = scored[scored.length - 1];

  return (
    <div className="studio-trend">
      <span className="studio-trend-label">Score trend · 7 days</span>
      <svg
        className="studio-spark"
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label="Average score over the last seven days"
      >
        <path
          d={`${d} L${x(last.i).toFixed(1)} ${H - PAD} L${x(scored[0].i).toFixed(1)} ${H - PAD} Z`}
          className="studio-spark-fill"
        />
        <path d={d} className="studio-spark-line" />
        <circle cx={x(last.i).toFixed(1)} cy={y(last.v).toFixed(1)} r="4" className="studio-spark-dot" />
      </svg>
    </div>
  );
}
