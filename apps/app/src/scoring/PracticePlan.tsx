import type { ReportAnalysis } from "../api/client.ts";

export type WeakMeasure = NonNullable<ReportAnalysis["weakest_measures"]>[number];

interface PracticePlanProps {
  analysis: ReportAnalysis;
  /** Launch a slowed-down live drill on this measure (absent → plan is read-only). */
  onDrill?: (m: WeakMeasure) => void;
  /** Disable the drill buttons (e.g. while a timeline is being fetched). */
  busy?: boolean;
}

/**
 * The coaching step after a graded take: turn `analysis.weakest_measures` into
 * a concrete practice plan — each weak bar gets a one-tap "Practice now" that
 * launches a live play-along drill on just that measure at a slower tempo.
 * This is the "coach, don't just score" pillar: a number tells you how you did,
 * a plan tells you what to do next. Renders nothing when every bar scored well.
 */
export function PracticePlan({ analysis, onDrill, busy }: PracticePlanProps) {
  const weak = analysis.weakest_measures ?? [];
  if (weak.length === 0) return null;

  return (
    <div className="practice-plan">
      <h4>Practice plan</h4>
      <p className="hint" style={{ margin: "2px 0 8px" }}>
        Your weakest bars by intonation, worst first. Drill each at 75% tempo until it goes
        green, then step the tempo back up.
      </p>
      <ul className="plan-list">
        {weak.map((m) => (
          <li key={m.measure} className="plan-item">
            <span className="plan-measure">Measure {m.measure}</span>
            <span className="hint" style={{ margin: 0, flex: 1 }}>
              {Math.round(m.score)}/100
            </span>
            {onDrill && m.beat_start != null && m.beat_end != null && (
              <button className="tonal" onClick={() => onDrill(m)} disabled={busy}>
                Practice now
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
