import { useCallback, useEffect, useRef, useState } from "react";
import {
  api,
  type AnalyzeTarget,
  type PerformanceReport,
  type ScoreInfo,
} from "../api/client.ts";
import { useActiveScore, type ScoreMode } from "../library/useActiveScore.ts";
import { PlayAlong } from "../live/PlayAlong.tsx";

const A4_OPTIONS = [440, 441, 442, 443];

/**
 * Score tab (Phase 4) — practice a piece two ways:
 *  • Play live: play it directly to a metronome and get real-time, note-by-note
 *    intonation feedback on-device (SmartMusic/MakeMusic style).
 *  • Score a recording: upload a finished take for the server engine (librosa,
 *    adapted from 29ken/main-tentacles) to grade.
 * The piece can be a built-in library piece or one chosen from the Library tab.
 */
export function ScorePractice() {
  const [scores, setScores] = useState<ScoreInfo[]>([]);
  const [scoreId, setScoreId] = useState<string>("");
  const [tuningA, setTuningA] = useState(440);
  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ScoreMode>("upload");
  const fileRef = useRef<HTMLInputElement>(null);
  const libraryScore = useActiveScore((s) => s.score);
  const storeMode = useActiveScore((s) => s.mode);
  const setActiveScore = useActiveScore((s) => s.setScore);

  useEffect(() => {
    api
      .listScores()
      .then((d) => {
        setScores(d.scores);
        if (d.scores[0]) setScoreId(d.scores[0].id);
      })
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, []);

  // Adopt the mode chosen when arriving from the Library tab ("Play along" vs
  // "Score a recording"). Keyed on the score + store mode so a fresh hand-off wins.
  useEffect(() => {
    setMode(storeMode);
  }, [storeMode, libraryScore?.uid]);

  const builtInTitle = scores.find((s) => s.id === scoreId)?.title ?? scoreId;
  const target: AnalyzeTarget | null = libraryScore
    ? { source: libraryScore.source, id: libraryScore.ext_id }
    : scoreId || null;
  const pieceTitle = libraryScore?.title ?? builtInTitle;
  const pieceSubtitle = libraryScore?.composer ?? undefined;

  const analyze = useCallback(
    async (file: File) => {
      if (!target) return;
      setError(null);
      setBusy(true);
      setReport(null);
      try {
        setReport(await api.analyze(file, target, tuningA));
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [target, tuningA],
  );

  const canAnalyze = !!target;

  const pieceSelector = libraryScore ? (
    <div className="row" style={{ marginTop: 12 }}>
      <span className="hint" style={{ flex: 1 }}>
        From library: <strong>{libraryScore.title}</strong>
        {libraryScore.composer ? ` · ${libraryScore.composer}` : ""}
      </span>
      <button className="text-btn" onClick={() => setActiveScore(null, mode)}>
        Use built-in
      </button>
    </div>
  ) : (
    <div className="row" style={{ marginTop: 12 }}>
      <label className="a-ref" style={{ flex: 1 }}>
        Piece
        <select value={scoreId} onChange={(e) => setScoreId(e.target.value)} style={{ flex: 1 }}>
          {scores.map((s) => (
            <option key={s.id} value={s.id}>
              {s.title} · {s.note_count} notes · {s.tempo_bpm} bpm
            </option>
          ))}
        </select>
      </label>
    </div>
  );

  return (
    <div className="panel">
      <div className="row">
        <strong>Practice a piece</strong>
        {/* A4 here tunes the upload grader; live mode has its own A4 in PlayAlong. */}
        {mode === "upload" && (
          <label className="a-ref">
            A4
            <select value={tuningA} onChange={(e) => setTuningA(Number(e.target.value))}>
              {A4_OPTIONS.map((hz) => (
                <option key={hz} value={hz}>
                  {hz} Hz
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      <div className="segmented" role="tablist" aria-label="Practice mode" style={{ marginTop: 12 }}>
        <button
          role="tab"
          aria-selected={mode === "live"}
          className={`segment ${mode === "live" ? "segment-active" : ""}`}
          onClick={() => setMode("live")}
        >
          ▶ Play live
        </button>
        <button
          role="tab"
          aria-selected={mode === "upload"}
          className={`segment ${mode === "upload" ? "segment-active" : ""}`}
          onClick={() => setMode("upload")}
        >
          Score a recording
        </button>
      </div>

      {pieceSelector}

      {mode === "live" ? (
        target ? (
          // Remount on target change so PlayAlong reloads the timeline cleanly.
          <PlayAlong
            key={typeof target === "string" ? target : `${target.source}:${target.id}`}
            target={target}
            title={pieceTitle}
            subtitle={pieceSubtitle}
            wrapperClass=""
          />
        ) : (
          <p className="hint" style={{ marginTop: 12 }}>
            Pick a piece to play along to.
          </p>
        )
      ) : (
        <>
          <div className="row" style={{ marginTop: 12 }}>
            <input
              ref={fileRef}
              type="file"
              accept="audio/*,.wav,.aiff,.aif,.m4a,.mp3"
              style={{ display: "none" }}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void analyze(f);
                e.target.value = "";
              }}
            />
            <button
              className="primary"
              onClick={() => fileRef.current?.click()}
              disabled={busy || !canAnalyze}
            >
              {busy ? "Analyzing…" : "Upload recording"}
            </button>
          </div>

          {report && (
            <>
              <div className="score-summary">
                <span className="big-score">{report.overall_score}</span>
                <span className="hint">
                  / 100 &nbsp;·&nbsp; pitch {report.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                  {report.rhythm_score ?? "n/a"}
                </span>
              </div>
              <ul className="note-list">
                {report.notes
                  .filter((n) => n.pitch_name !== "rest")
                  .map((n) => (
                    <li key={n.index} className={`note-row grade-${n.grade}`}>
                      <span className="note-name">{n.pitch_name}</span>
                      <span className="mono">
                        {n.detected_hz === null
                          ? "not detected"
                          : `${n.cents_off! > 0 ? "+" : ""}${n.cents_off}¢ (${n.detected_hz} Hz)`}
                      </span>
                      <span className={`grade-tag grade-${n.grade}`}>{n.grade}</span>
                    </li>
                  ))}
              </ul>
            </>
          )}

          <p className="hint">
            Play the piece to a metronome at the listed tempo and upload the recording.
            The engine grades each note for intonation (cents) and timing. Requires the backend
            running (<code>cd apps/server &amp;&amp; ./run.sh</code>). Generate a demo take with{" "}
            <code>python scripts/make_samples.py</code>.
          </p>
        </>
      )}

      {error && <p className="status-bad mono">{error}</p>}
    </div>
  );
}
