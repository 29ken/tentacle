import { Suspense, lazy } from "react";
import { apiBaseUrl, type PerformanceReport } from "../api/client.ts";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import type { PracticeRun, SheetMap } from "../state/history.ts";

// OSMD is heavy — lazy like every other notation view, or its static import
// hoists ~1 MB into the main bundle.
const AnnotatedScore = lazy(() =>
  import("../scoring/AnnotatedScore.tsx").then((m) => ({ default: m.AnnotatedScore })),
);

/** Where this run's sheet renders from: client-stored XML, or the API. */
function sheetSource(run: PracticeRun, sheets: SheetMap): { xml?: string; url?: string } | null {
  const d = run.detail;
  if (!d) return null;
  if (d.sheetKey) {
    const xml = sheets[d.sheetKey]?.xml;
    return xml ? { xml } : null; // evicted from the bounded sheet store
  }
  // Stored API-relative so a changed server address keeps old runs working.
  if (d.sheetUrl) return { url: d.sheetUrl.startsWith("/") ? apiBaseUrl() + d.sheetUrl : d.sheetUrl };
  return null;
}

/**
 * One run opened from the history list: the annotated sheet (same painter the
 * Score tab uses) + the feedback that was shown when the run finished —
 * summary/coaching for graded uploads, the per-note list for everything.
 */
export function RunDetail({ run, sheets }: { run: PracticeRun; sheets: SheetMap }) {
  const d = run.detail;
  if (!d || d.notes.length === 0) {
    return (
      <div className="history-run-detail">
        <p className="hint" style={{ margin: 0 }}>
          No per-note detail was saved for this run — older runs keep only their score.
        </p>
      </div>
    );
  }

  // ReportSummary/ReportNotes speak PerformanceReport — rebuild one from the run.
  const report: PerformanceReport = {
    overall_score: Math.round(run.overall),
    pitch_score: run.pitch != null ? Math.round(run.pitch) : Math.round(run.overall),
    rhythm_score: run.rhythm != null ? Math.round(run.rhythm) : null,
    notes: d.notes,
    analysis: d.analysis ?? null,
    warnings: d.warnings,
  };
  const sheet = sheetSource(run, sheets);

  return (
    <div className="history-run-detail">
      <div className="score-summary">
        <span className="big-score">{report.overall_score}</span>
        <span className="hint">
          / 100 &nbsp;·&nbsp; pitch {report.pitch_score} &nbsp;·&nbsp; rhythm{" "}
          {report.rhythm_score ?? "n/a"}
        </span>
      </div>

      {(d.analysis || (d.warnings && d.warnings.length > 0)) && <ReportSummary report={report} />}

      {sheet ? (
        <Suspense
          fallback={
            <div className="omr-status">
              <span className="spinner" /> Loading annotated sheet…
            </div>
          }
        >
          <AnnotatedScore
            musicXml={sheet.xml}
            musicXmlUrl={sheet.url}
            notes={d.notes}
            exportName={run.title}
            confidenceCalibrated={report.analysis?.confidence_calibrated}
          />
        </Suspense>
      ) : (
        <p className="hint">The sheet for this run is no longer available to annotate.</p>
      )}

      <details className="note-list-details">
        <summary>Show every note</summary>
        <ReportNotes notes={d.notes} />
      </details>
    </div>
  );
}
