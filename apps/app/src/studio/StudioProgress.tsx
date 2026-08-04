import type { CSSProperties, ReactNode } from "react";
import { ClockIcon, PlayIcon, TrophyIcon } from "../ui/icons.tsx";
import { hoursLabel, weekScore } from "./studioStats.ts";
import type { PracticeRun } from "../state/history.ts";

/**
 * "Your progress" — the studio's rear-view mirror, under the plan.
 *
 * The ring is the average grade of the week's recorded runs. It is called Avg
 * score rather than anything grander because that is exactly what it measures:
 * we have no way to observe focus, so we don't claim to. With nothing recorded
 * this week the ring is empty and says so instead of showing a confident 0%.
 *
 * The three figures beside it are boxed rather than listed — each is a separate
 * fact about the week, and a box says that more plainly than a row in a list.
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

        <div className="studio-stat-grid">
          <StatBox icon={<ClockIcon />} value={hoursLabel(weekMs)} unit="hrs" label="This week" />
          <StatBox icon={<PlayIcon />} value={String(takes)} label="Graded takes" />
          <StatBox icon={<TrophyIcon />} value={String(achievements)} label="Achievements" />
        </div>
      </div>
    </section>
  );
}

function StatBox({
  icon,
  value,
  unit,
  label,
}: {
  icon: ReactNode;
  value: string;
  unit?: string;
  label: string;
}) {
  return (
    <div className="studio-stat-box">
      <span className="studio-stat-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="studio-stat-value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
      <span className="studio-stat-label">{label}</span>
    </div>
  );
}
