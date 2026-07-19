import { Suspense, lazy, useState } from "react";
import { apiBaseUrl, type PerformanceReport } from "../api/client.ts";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import { clampNote, NOTE_MAX_CHARS, type PracticeRun, type SheetMap } from "../state/history.ts";
import { stubNote } from "./runNote.ts";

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

export interface RunNoteProps {
  /** The same piece's previous run, for the "intonation +6¢ → +2¢" movement in
   *  the prefilled draft. */
  prev?: PracticeRun | null;
  onNote: (run: PracticeRun, note: string | undefined) => void;
}

/**
 * "A note on this session" — one run's own annotation.
 *
 * Never a blank box: the editor opens prefilled with a draft generated from the
 * run's own numbers (runNote.stubNote), so the player edits or annotates a
 * sentence instead of facing an empty field. The draft is regenerated on every
 * open and only what is saved persists — nothing here is stored until the
 * player keeps it.
 */
function SessionNote({ run, prev, onNote }: { run: PracticeRun } & RunNoteProps) {
  const [draft, setDraft] = useState<string | null>(null); // non-null = editing

  if (draft == null) {
    return run.note ? (
      <div className="row" style={{ alignItems: "flex-start", gap: 8, marginBottom: 10 }}>
        <p style={{ margin: 0, flex: 1, fontSize: "0.9rem" }}>{run.note}</p>
        <button className="text-btn" style={{ flex: "none" }} onClick={() => setDraft(run.note ?? "")}>
          Edit
        </button>
      </div>
    ) : (
      <div className="row" style={{ marginBottom: 10 }}>
        <button className="text-btn" onClick={() => setDraft(stubNote(run, prev))}>
          Add a note on this session
        </button>
      </div>
    );
  }

  const save = (text: string | undefined) => {
    onNote(run, text);
    setDraft(null);
  };

  return (
    <div style={{ marginBottom: 10 }}>
      <textarea
        className="composer-input"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        rows={3}
        maxLength={NOTE_MAX_CHARS}
        aria-label="Note on this session"
      />
      <div className="row" style={{ justifyContent: "flex-end", gap: 8, marginTop: 6 }}>
        <span className="hint" style={{ margin: 0, marginRight: "auto" }}>
          {draft.trim().length}/{NOTE_MAX_CHARS}
        </span>
        {run.note && (
          <button className="text-btn" onClick={() => save(undefined)}>
            Delete
          </button>
        )}
        <button className="text-btn" onClick={() => setDraft(null)}>
          Cancel
        </button>
        <button className="text-btn" onClick={() => save(clampNote(draft))}>
          Save
        </button>
      </div>
    </div>
  );
}

/**
 * One run opened from the history list: the player's note on the session, then
 * the annotated sheet (same painter the Score tab uses) + the feedback that was
 * shown when the run finished — summary/coaching for graded uploads, the
 * per-note list for everything.
 */
export function RunDetail({
  run,
  sheets,
  prev,
  onNote,
}: { run: PracticeRun; sheets: SheetMap } & RunNoteProps) {
  const d = run.detail;
  // A run whose detail was trimmed still deserves a note — it is often exactly
  // the old run a player wants to say something about.
  if (!d || d.notes.length === 0) {
    return (
      <div className="history-run-detail">
        <SessionNote run={run} prev={prev} onNote={onNote} />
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
      <SessionNote run={run} prev={prev} onNote={onNote} />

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
