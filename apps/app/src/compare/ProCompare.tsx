import { useState } from "react";
import { api, type ComparisonReport } from "../api/client.ts";
import { RecordTakeButton } from "../components/RecordTakeButton.tsx";

/**
 * "Play against a pro" (Phase 5): upload your take and a reference recording and
 * see how closely they match — overall, section by section, and where you ran
 * ahead of or behind the reference. Pure audio-to-audio (chroma + DTW on the
 * server); no score needed, so it works on pieces that aren't transcribed.
 */
export function ProCompare() {
  const [take, setTake] = useState<File | null>(null);
  const [reference, setReference] = useState<File | null>(null);
  const [report, setReport] = useState<ComparisonReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    if (!take || !reference) return;
    setBusy(true);
    setError(null);
    setReport(null);
    try {
      setReport(await api.compare(take, reference));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="panel">
      <div className="row">
        <strong>Play against a pro</strong>
      </div>

      <div className="row" style={{ gap: 16, flexWrap: "wrap", marginTop: 12 }}>
        <label className="check" style={{ flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
          <span className="hint">Your take{take ? ` — ${take.name}` : ""}</span>
          <span className="row" style={{ gap: 8, alignItems: "center" }}>
            <RecordTakeButton label="Record" onTake={setTake} disabled={busy} />
            <input
              type="file"
              accept="audio/*"
              onChange={(e) => setTake(e.target.files?.[0] ?? null)}
            />
          </span>
        </label>
        <label className="check" style={{ flexDirection: "column", alignItems: "flex-start", gap: 4 }}>
          <span className="hint">Reference recording</span>
          <input
            type="file"
            accept="audio/*"
            onChange={(e) => setReference(e.target.files?.[0] ?? null)}
          />
        </label>
        <button className="primary" disabled={!take || !reference || busy} onClick={run}>
          {busy ? "Comparing…" : "Compare"}
        </button>
      </div>

      {error && <p className="status-bad">{error}</p>}

      {report && (
        <div className="report-analysis" style={{ marginTop: 16 }}>
          <h4>Match: {report.overall_score}/100</h4>
          <div className="metrics-grid">
            <div className="metric">
              <span className="label">Your length</span>
              <span className="value">{report.duration_user_s.toFixed(1)}s</span>
            </div>
            <div className="metric">
              <span className="label">Reference</span>
              <span className="value">{report.duration_ref_s.toFixed(1)}s</span>
            </div>
            <div className="metric">
              <span className="label">Tempo</span>
              <span className="value">
                {report.tempo_ratio === 1
                  ? "matched"
                  : report.tempo_ratio > 1
                    ? `${((report.tempo_ratio - 1) * 100).toFixed(0)}% slower`
                    : `${((1 - report.tempo_ratio) * 100).toFixed(0)}% faster`}
              </span>
            </div>
            <div className="metric">
              <span className="label">Avg lead/lag</span>
              <span className="value">
                {report.mean_timing_offset_s > 0 ? "+" : ""}
                {(report.mean_timing_offset_s * 1000).toFixed(0)} ms
              </span>
            </div>
          </div>

          <strong style={{ fontSize: "0.85rem" }}>Section by section</strong>
          <div className="compare-segments">
            {report.segments.map((s) => (
              <div key={s.index} className="compare-seg">
                <span className="mono">
                  {s.start_ref_s.toFixed(0)}–{s.end_ref_s.toFixed(0)}s
                </span>
                <span className="bar">
                  <span className={s.grade} style={{ width: `${s.similarity}%` }} />
                </span>
                <span>
                  {s.similarity.toFixed(0)}
                  {Math.abs(s.timing_offset_s) > 0.12 && (
                    <span className="hint" style={{ fontSize: 11 }}>
                      {" "}
                      {s.timing_offset_s > 0 ? "lag" : "rush"}
                    </span>
                  )}
                </span>
              </div>
            ))}
          </div>

          {report.recommendations.length > 0 && (
            <ul className="recs" style={{ marginTop: 10 }}>
              {report.recommendations.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <p className="hint" style={{ marginTop: 14 }}>
        Upload a recording of yourself and a professional/reference recording of the same piece.
        The server aligns them (chroma + DTW) and scores how closely your phrasing and timing track
        the reference — section by section. Best with reasonably clean, similar-length recordings.
      </p>
    </div>
  );
}
