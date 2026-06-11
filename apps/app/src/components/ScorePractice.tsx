import { useCallback, useEffect, useRef, useState } from "react";
import { api, type AnalyzeTarget, type PerformanceReport } from "../api/client.ts";
import { useActiveScore, type ScoreMode } from "../library/useActiveScore.ts";
import { PlayAlong } from "../live/PlayAlong.tsx";
import { timelineFromNotes, type PlayTimeline } from "../live/timeline.ts";
import { RecordingPlayer } from "./RecordingPlayer.tsx";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";

const A4_OPTIONS = [440, 441, 442, 443];

/** A user-uploaded MusicXML piece (parsed into a playable timeline). */
interface OwnPiece {
  file: File;
  title: string;
  timeline: PlayTimeline;
}

/**
 * Score tab (Phase 4) — practice your own piece two ways:
 *  • Play live: play it directly to a metronome and get real-time, note-by-note
 *    intonation feedback on-device (SmartMusic/MakeMusic style).
 *  • Score a recording: upload a finished take for the server engine (librosa,
 *    adapted from 29ken/main-tentacles) to grade.
 * The piece is one you upload as MusicXML, or one chosen from the Library tab.
 */
export function ScorePractice() {
  const [own, setOwn] = useState<OwnPiece | null>(null);
  const [ownLoading, setOwnLoading] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  const [tuningA, setTuningA] = useState(442);
  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ScoreMode>("upload");
  // Expressive intonation for advanced players (forgive sharp leading/high notes).
  const [expressive, setExpressive] = useState(false);
  // Object URL of the uploaded recording, so you can hear your take back.
  const [recUrl, setRecUrl] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const xmlRef = useRef<HTMLInputElement>(null);
  const libraryScore = useActiveScore((s) => s.score);
  const storeMode = useActiveScore((s) => s.mode);
  const setActiveScore = useActiveScore((s) => s.setScore);

  // Adopt the mode chosen when arriving from the Library tab ("Play along" vs
  // "Score a recording"). Keyed on the score + store mode so a fresh hand-off wins.
  useEffect(() => {
    setMode(storeMode);
  }, [storeMode, libraryScore?.uid]);

  // Your own uploaded piece takes precedence; otherwise a Library hand-off.
  const usingOwn = own != null;
  const target: AnalyzeTarget | null = usingOwn
    ? null
    : libraryScore
      ? { source: libraryScore.source, id: libraryScore.ext_id }
      : null;
  const havePiece = usingOwn || target != null;
  const pieceTitle = usingOwn ? own!.title : (libraryScore?.title ?? "");
  const pieceSubtitle = usingOwn ? undefined : (libraryScore?.composer ?? undefined);
  const pieceXmlUrl =
    !usingOwn && libraryScore ? api.libraryMusicXmlUrl(libraryScore) : undefined;

  // Keep one recording object URL alive at a time; revoke the previous on replace.
  const setRecording = useCallback((url: string | null) => {
    setRecUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
  }, []);
  useEffect(() => () => setRecording(null), [setRecording]);

  const pickOwn = useCallback(
    async (file: File) => {
      setOwnError(null);
      setOwnLoading(true);
      try {
        const tl = await api.scoreNotesFromXml(file);
        const playable = tl.notes.filter((n) => !n.is_rest);
        if (playable.length === 0) {
          setOwnError("This MusicXML has no playable notes.");
          return;
        }
        const title = tl.title || file.name.replace(/\.[^.]+$/, "");
        const timeline = timelineFromNotes(
          title,
          tl.tempo_bpm,
          tl.notes,
          tl.beats_per_measure,
          tl.pickup_beats,
        );
        setOwn({ file, title, timeline });
        setActiveScore(null); // a fresh upload supersedes any library hand-off
        setReport(null);
      } catch (e) {
        setOwnError(e instanceof Error ? e.message : String(e));
      } finally {
        setOwnLoading(false);
      }
    },
    [setActiveScore],
  );

  const clearPiece = useCallback(() => {
    setOwn(null);
    setActiveScore(null);
    setReport(null);
    setRecording(null);
  }, [setActiveScore, setRecording]);

  const analyze = useCallback(
    async (file: File) => {
      if (!havePiece) return;
      setError(null);
      setBusy(true);
      setReport(null);
      // Keep the take so you can hear yourself back.
      setRecording(URL.createObjectURL(file));
      try {
        // For your own MusicXML, auto-detect the tempo you actually played at.
        const r = usingOwn
          ? await api.analyzeWithScore(file, own!.file, tuningA, expressive, true)
          : await api.analyze(file, target!, tuningA, expressive);
        setReport(r);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [havePiece, usingOwn, own, target, tuningA, expressive, setRecording],
  );

  const pieceBar = (
    <div className="row" style={{ marginTop: 12, gap: 8, alignItems: "center" }}>
      <input
        ref={xmlRef}
        type="file"
        accept=".musicxml,.xml,.mxl,application/xml,text/xml"
        style={{ display: "none" }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void pickOwn(f);
          e.target.value = "";
        }}
      />
      <button className="tonal" onClick={() => xmlRef.current?.click()} disabled={ownLoading}>
        {ownLoading ? "Loading…" : "Add your own MusicXML"}
      </button>
      <span className="hint" style={{ flex: 1 }}>
        {usingOwn ? (
          <>
            Your piece: <strong>{own!.title}</strong>
          </>
        ) : libraryScore ? (
          <>
            From library: <strong>{libraryScore.title}</strong>
            {libraryScore.composer ? ` · ${libraryScore.composer}` : ""}
          </>
        ) : (
          "Upload a MusicXML (.musicxml, .xml, .mxl) to practice it."
        )}
      </span>
      {havePiece && (
        <button className="text-btn" onClick={clearPiece}>
          Clear
        </button>
      )}
    </div>
  );

  return (
    <div className="panel">
      <div className="row" style={{ gap: 12, alignItems: "center" }}>
        <strong>Practice a piece</strong>
        <label className="check" title="Forgive sharp leading tones / high notes (advanced)">
          <input type="checkbox" checked={expressive} onChange={(e) => setExpressive(e.target.checked)} />
          Expressive
        </label>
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
          Play live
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

      {pieceBar}
      {ownError && <p className="status-bad mono">{ownError}</p>}

      {mode === "live" ? (
        havePiece ? (
          // Remount on piece change so PlayAlong reloads the timeline cleanly.
          <PlayAlong
            key={usingOwn ? `own:${own!.title}` : typeof target === "string" ? target : `${target!.source}:${target!.id}`}
            target={usingOwn ? undefined : target!}
            suppliedTimeline={usingOwn ? own!.timeline : undefined}
            title={pieceTitle}
            subtitle={pieceSubtitle}
            musicXmlUrl={pieceXmlUrl}
            expressive={expressive}
            wrapperClass=""
          />
        ) : (
          <p className="hint" style={{ marginTop: 12 }}>
            Add your own MusicXML (or pick a piece from the Library tab) to play along to.
          </p>
        )
      ) : (
        <>
          <div className="row" style={{ marginTop: 12, gap: 8 }}>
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
              disabled={busy || !havePiece}
            >
              {busy ? "Analyzing…" : "Upload recording"}
            </button>
          </div>

          {recUrl && <RecordingPlayer url={recUrl} label="Your recording" />}

          {report && (
            <>
              <div className="score-summary">
                <span className="big-score">{report.overall_score}</span>
                <span className="hint">
                  / 100 &nbsp;·&nbsp; pitch {report.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                  {report.rhythm_score ?? "n/a"}
                </span>
              </div>
              <ReportSummary report={report} />
              <ReportNotes notes={report.notes} />
            </>
          )}

          <p className="hint">
            {havePiece
              ? "Record yourself playing the piece (any tempo — the rhythm is detected from your take) and upload it. The engine grades each note for intonation (cents) and timing, and you can hear your recording back above."
              : "Add your own MusicXML (or pick a piece from the Library tab) first, then upload a recording to grade."}{" "}
            Requires the backend running (<code>cd apps/server &amp;&amp; ./run.sh</code>).
          </p>
        </>
      )}

      {error && <p className="status-bad mono">{error}</p>}
    </div>
  );
}
