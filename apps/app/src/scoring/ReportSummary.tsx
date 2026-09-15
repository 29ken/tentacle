import type { PerformanceReport, ReportAnalysis } from "../api/client.ts";
import { practiceSummary } from "./summary.ts";
import { crossingHints, crossingTrouble } from "./bowing.ts";
import { useSkillLevel } from "../state/useSkillLevel.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { useTf } from "../i18n.ts";

function tendencyLabel(cents: number | null): string {
  if (cents == null) return "—";
  if (Math.abs(cents) < 3) return "centered";
  return `${cents > 0 ? "+" : ""}${cents.toFixed(0)}¢ ${cents > 0 ? "sharp" : "flat"}`;
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="metric">
      <span className="label">{label}</span>
      <span className="value">{value}</span>
    </div>
  );
}

/**
 * The qualitative analysis above the per-note list: overall + component scores,
 * intonation tendency, tone/vibrato/dynamics metrics, weakest notes, and the
 * plain-language practice recommendations. Renders nothing if not enriched.
 */
export function ReportSummary({ report }: { report: PerformanceReport }) {
  const tf = useTf();
  const a: ReportAnalysis | null | undefined = report.analysis;
  // Beginner strictness doubles as a reading-level signal: the same player who
  // needs ±20/40¢ bands needs "a little sharp", not "9¢".
  const plainWords = useSkillLevel((s) => s.level) === "beginner";
  const summary = practiceSummary(report, { plainWords });
  // Which string a note sits on depends on the instrument's tuning. Read against
  // violin opens, a cello/bass take loses every note below G3 (they're under the
  // lowest "string") and puts the rest on the wrong ones — so the crossing count
  // and the misses-after-a-crossing hint were fiction for anyone but a violinist.
  const instrument = useInstrument((s) => s.instrument);
  const bowing = crossingHints(
    report.notes,
    instrument.strings.map((st) => st.midi),
  );

  return (
    <>
      {report.warnings && report.warnings.length > 0 && (
        <div className="report-warnings">
          {report.warnings.map((w, i) => (
            <p key={i} className="status-bad" style={{ margin: "4px 0" }}>
              {w}
            </p>
          ))}
        </div>
      )}
      <div className="report-analysis">
        <h4>Performance</h4>
        {summary && (
          <p className="hint" style={{ margin: "2px 0 8px", fontStyle: "italic" }}>
            {summary}
          </p>
        )}
        <div className="metrics-grid">
          <Metric label="Overall" value={`${report.overall_score}`} />
          <Metric label="Intonation" value={`${report.pitch_score}`} />
          <Metric label="Rhythm" value={report.rhythm_score == null ? "—" : `${report.rhythm_score}`} />
          {a && <Metric label="Tendency" value={tendencyLabel(a.pitch_tendency_cents)} />}
          {a && a.steadiness_cents != null && (
            <Metric label="Steadiness" value={`±${a.steadiness_cents.toFixed(0)}¢`} />
          )}
          {a && a.vibrato_rate_hz != null && (
            <Metric
              label="Vibrato"
              value={`${a.vibrato_rate_hz.toFixed(1)} Hz${a.vibrato_extent_cents != null ? ` · ±${(a.vibrato_extent_cents / 2).toFixed(0)}¢` : ""}`}
            />
          )}
          {a && a.dynamic_range_db != null && (
            <Metric label="Dynamics" value={`${a.dynamic_range_db.toFixed(0)} dB range`} />
          )}
          {a && <Metric label="Engine" value={a.detector_engine.toUpperCase()} />}
        </div>

        {a && a.recommendations.length > 0 && (
          <>
            <strong style={{ fontSize: "0.85rem" }}>What to practise</strong>
            <ul className="recs">
              {a.recommendations.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          </>
        )}

        {a && a.weakest_notes.length > 0 && (
          <div className="weak-notes">
            Weakest notes:{" "}
            {a.weakest_notes
              .map(
                (w) =>
                  `${w.pitch_name}${w.cents_off != null ? ` (${w.cents_off > 0 ? "+" : ""}${w.cents_off}¢)` : ""}`,
              )
              .join(", ")}
          </div>
        )}

        {bowing && bowing.crossings > 0 && (
          <div className="weak-notes">
            {/* One phrase: a plural "s" spliced on as its own text node is untranslatable. */}
            {bowing.crossings === 1
              ? "Bowing: 1 string crossing"
              : tf("Bowing: {n} string crossings", { n: bowing.crossings })}
            {bowing.hops > 0 && <> · {bowing.hops} skip a string</>}
            {crossingTrouble(bowing) && (
              <>
                {" "}
                · {bowing.missesAfterCrossing} of {bowing.totalMisses} misses land right after a
                crossing
                {bowing.troubleMeasures.length > 0 && <> (m{bowing.troubleMeasures.join(", m")})</>}
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
