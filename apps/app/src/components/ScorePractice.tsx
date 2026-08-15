import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
import { api, type AnalyzeTarget, type PerformanceReport } from "../api/client.ts";
import { recordAnalyzedTake } from "../api/student.ts";
import { useActiveScore, type ScoreMode } from "../library/useActiveScore.ts";
import { PlayAlong } from "../live/PlayAlong.tsx";
import {
  sliceTimeline,
  snapToMeasures,
  timelineFromNotes,
  type PlayTimeline,
} from "../live/timeline.ts";
import { RecordingPlayer } from "./RecordingPlayer.tsx";
import { InfoButton } from "./InfoButton.tsx";
import { usePendingPiece } from "../state/usePendingPiece.ts";
import { usePendingPassage, type PendingPassage } from "../state/usePendingPassage.ts";
import { PracticePlan, type WeakMeasure } from "../scoring/PracticePlan.tsx";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import { Heatmap } from "../scoring/Heatmap.tsx";
import { countGrades, runId, slimNotes } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { improvement } from "../scoring/improvement.ts";
import { ImprovementLine } from "../scoring/ImprovementLine.tsx";
import { currentGraderStamp } from "../state/useSkillLevel.ts";
import { useA4 } from "../state/useA4.ts";

// OSMD is heavy — AnnotatedScore must load lazily like every other OSMD viewer,
// or its static import hoists the whole ~1 MB into the main bundle.
const AnnotatedScore = lazy(() =>
  import("../scoring/AnnotatedScore.tsx").then((m) => ({ default: m.AnnotatedScore })),
);

/** A user-uploaded MusicXML piece (parsed into a playable timeline). */
interface OwnPiece {
  file: File;
  title: string;
  timeline: PlayTimeline;
  /** Raw MusicXML text for rendering the annotated sheet (absent for zipped .mxl). */
  xml?: string;
}

/**
 * Score tab (Phase 4) — practice your own piece two ways:
 *  • Play live: play it directly to a metronome and get real-time, note-by-note
 *    intonation feedback on-device (SmartMusic/MakeMusic style).
 *  • Score a recording: upload a finished take for the server engine (librosa,
 *    adapted from 29ken/main-tentacles) to grade.
 * The piece is one chosen from the Library tab (or handed off by a practice set), and
 * WHICH of the two is decided there too — this screen has no mode switcher of its own.
 */
export function ScorePractice({
  onStarted,
  onExit,
}: {
  onStarted?: () => void;
  /** Close this screen (the shell's back) — what the sheet's ✕ does when the sheet IS the screen. */
  onExit?: () => void;
} = {}) {
  const [own, setOwn] = useState<OwnPiece | null>(null);
  const [ownLoading, setOwnLoading] = useState(false);
  const [ownError, setOwnError] = useState<string | null>(null);
  // Shared persisted A4 (state/useA4) — grading and previews use one reference,
  // chosen once in Settings rather than per take.
  const tuningA = useA4((s) => s.a4);
  const [report, setReport] = useState<PerformanceReport | null>(null);  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mode, setMode] = useState<ScoreMode>("upload");
  // Expressive intonation for advanced players (forgive sharp leading/high notes).
  const [expressive, setExpressive] = useState(false);
  // Object URL of the uploaded recording, so you can hear your take back.
  const [recUrl, setRecUrl] = useState<string | null>(null);
  // Cursor position (full-score beats) while the recording plays back. null = idle.
  const [playbackBeat, setPlaybackBeat] = useState<number | null>(null);
  // A measure drill cut from the piece (practice plan's "Practice now").
  const [drill, setDrill] = useState<{
    timeline: PlayTimeline;
    label: string;
    /** The piece's full tempo — the ladder climbs from 75% back up to this. */
    fullBpm: number;
  } | null>(null);
  const [drillBusy, setDrillBusy] = useState(false);
  /** The screen the current drill was cut out of, so leaving it goes back there. */
  const drillFrom = useRef<ScoreMode>("live");
  // Last completed drill run's score — ≥90 earns the "step the tempo up" offer.
  const [drillDone, setDrillDone] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const libraryScore = useActiveScore((s) => s.score);
  const storeMode = useActiveScore((s) => s.mode);
  const setActiveScore = useActiveScore((s) => s.setScore);
  const recordRun = useHistory((s) => s.record);
  // Past takes, and the key/id this one was logged under, for the
  // "better than your last go" line on the report below.
  const runs = useHistory((s) => s.runs);
  const [loggedRun, setLoggedRun] = useState<{ key: string; id: string } | null>(null);
  const saveSheet = useHistory((s) => s.saveSheet);

  // Report a genuine start so a practice "Your piece" step checks itself off.
  // The live path reports via PlayAlong's onStarted (below); here we cover the
  // "Score a recording" path — a produced report means the player really did it.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (report) onStartedRef.current?.();
  }, [report]);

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
    // Accepts a picked File or raw MusicXML text (the latter from a practice-set
    // "piece" step, which stores the XML string + a title).
    async (src: File | { xml: string; title: string }) => {
      setOwnError(null);
      setOwnLoading(true);
      try {
        const isFile = src instanceof File;
        const tl = await api.scoreNotesFromXml(isFile ? src : src.xml);
        const playable = tl.notes.filter((n) => !n.is_rest);
        if (playable.length === 0) {
          setOwnError("This MusicXML has no playable notes.");
          return;
        }
        const fallbackTitle = isFile ? src.name.replace(/\.[^.]+$/, "") : src.title;
        const title = tl.title || fallbackTitle;
        const timeline = timelineFromNotes(
          title,
          tl.tempo_bpm,
          tl.notes,
          tl.beats_per_measure,
          tl.pickup_beats,
        );
        // Keep the raw XML for the annotated sheet (uncompressed formats only; a
        // zipped .mxl would read as binary, so the annotated view is skipped there).
        const xml = isFile ? (/\.mxl$/i.test(src.name) ? undefined : await src.text()) : src.xml;
        const file = isFile ? src : new File([src.xml], `${title}.musicxml`, { type: "application/xml" });
        setOwn({ file, title, timeline, xml });
        setActiveScore(null); // a fresh upload supersedes any library hand-off
        setReport(null);
        setDrill(null);
      } catch (e) {
        setOwnError(e instanceof Error ? e.message : String(e));
      } finally {
        setOwnLoading(false);
      }
    },
    [setActiveScore],
  );

  // An assigned passage ("bars 12–24, start at ♩=60") rides in on its own baton,
  // consumed once per mount. It belongs to the piece it was launched WITH, so the
  // first piece to render claims it (render-time, via the ref below) and any later
  // piece the player switches to gets no bracket — a passage assigned on Tuesday
  // must never silently slice an unrelated piece opened from the same screen.
  const [passage] = useState<PendingPassage | null>(() => usePendingPassage.getState().consume());
  const passageClaim = useRef<string | null>(null);

  // A practice-set "piece" step hands its uploaded MusicXML here: load it once,
  // then clear the baton so it doesn't reload on the next visit.
  const pendingXml = usePendingPiece((s) => s.xml);
  const pendingTitle = usePendingPiece((s) => s.title);
  const clearPending = usePendingPiece((s) => s.clear);
  useEffect(() => {
    if (!pendingXml) return;
    // A piece handed straight here means "play this" — there is no page in front of it
    // to have asked live-or-upload, and with the mode tabs gone (see the render) an
    // inherited "upload" from some earlier hand-off would strand it in the wrong screen.
    setMode("live");
    void pickOwn({ xml: pendingXml, title: pendingTitle ?? "Your piece" });
    clearPending();
  }, [pendingXml, pendingTitle, clearPending, pickOwn]);

  // "Practice now" on a weak measure: cut that bar out of the piece's timeline
  // and play it live at 75% tempo (the player can step it back up on the slider).
  const startDrill = useCallback(
    async (m: WeakMeasure) => {
      if (m.beat_start == null || m.beat_end == null) return;
      setError(null);
      setDrillBusy(true);
      try {
        let base = usingOwn ? own!.timeline : null;
        if (!base) {
          const tl = await api.getTimeline(target!);
          base = timelineFromNotes(
            pieceTitle,
            tl.tempo_bpm,
            tl.notes,
            tl.beats_per_measure,
            tl.pickup_beats,
          );
        }
        const [lo, hi] = snapToMeasures(base, m.beat_start, m.beat_end);
        const label = `Measure ${m.measure} drill`;
        const sliced = sliceTimeline(base, lo, hi, label);
        if (!sliced.notes.some((n) => !n.isRest)) {
          setError("Could not cut that measure out of the piece.");
          return;
        }
        setDrill({
          timeline: { ...sliced, bpm: Math.max(30, Math.round(base.bpm * 0.75)) },
          label,
          fullBpm: Math.round(base.bpm),
        });
        setDrillDone(null);
        // A drill is always played live, whatever it was cut out of. Remember where it
        // was cut FROM: with no mode tabs on this screen, "Back to full piece" is the
        // only way back to an upload report that offered the drill.
        drillFrom.current = mode;
        setMode("live");
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setDrillBusy(false);
      }
    },
    [usingOwn, own, target, pieceTitle, mode],
  );

  // The ladder: a clean (≥90) drill run earns a ~7% tempo bump, capped at the
  // piece's own tempo — the app does the "then step it back up" instead of
  // leaving it as homework.
  const stepUpDrill = useCallback(() => {
    setDrill(
      (d) =>
        d && {
          ...d,
          timeline: {
            ...d.timeline,
            bpm: Math.min(d.fullBpm, Math.round(d.timeline.bpm * 1.07)),
          },
        },
    );
    setDrillDone(null);
  }, []);

  const analyze = useCallback(
    async (file: File) => {
      if (!havePiece) return;
      setError(null);
      setBusy(true);
      setReport(null);
      // Keep the take so you can hear yourself back.
      setRecording(URL.createObjectURL(file));
      try {
        // Auto-detect the tempo actually played — the UI promises "any tempo",
        // so library/built-in takes must not be aligned to the score's marking.
        const r = usingOwn
          ? await api.analyzeWithScore(file, own!.file, tuningA, expressive, true)
          : await api.analyze(file, target!, tuningA, expressive, true);
        setReport(r);
        // Practice history: every graded upload counts as a run.
        const date = new Date().toISOString();
        const key = usingOwn
          ? `own:${own!.title}`
          : typeof target === "string"
            ? `builtin:${target}`
            : `${target!.source}:${target!.id}`;
        // Keep the sheet + per-note results so history can re-show this
        // run's annotated sheet and feedback later.
        const sheetKey = usingOwn && own!.xml ? key : undefined;
        if (sheetKey) saveSheet(sheetKey, own!.xml!);
        setLoggedRun({ key, id: runId(date, key, r.overall_score) });
        recordRun({
          id: runId(date, key, r.overall_score),
          key,
          title: pieceTitle,
          date,
          kind: "upload",
          a4: tuningA,
          overall: r.overall_score,
          pitch: r.pitch_score,
          rhythm: r.rhythm_score,
          ...currentGraderStamp(expressive),
          grades: countGrades(r.notes.map((n) => (n.pitch_name === "rest" ? null : n.grade))),
          detail: {
            notes: slimNotes(r.notes),
            analysis: r.analysis ?? null,
            warnings: r.warnings,
            sheetKey,
            sheetUrl: !usingOwn && libraryScore ? libraryScore.musicxml_url : undefined,
          },
        });
        // Fold the graded take into the server-side student model (best-effort;
        // signed-out / offline are silent no-ops).
        void recordAnalyzedTake({
          report: r,
          source: "practice",
          piece: { key, title: pieceTitle },
          metadata: {
            mode: "upload",
            a4: tuningA,
            expressive,
            auto_tempo: true,
            tempo_bpm: r.tempo_bpm ?? null,
          },
        });
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [havePiece, usingOwn, own, target, tuningA, expressive, setRecording, recordRun, saveSheet, libraryScore, pieceTitle],
  );

  // Same identity PlayAlong keys on. Claiming during render (not an effect)
  // matters: a piece switch remounts PlayAlong in the same commit, and an
  // effect would clear the passage one render too late — after the new piece
  // had already seeded its bar bracket from it.
  const pieceKey = havePiece
    ? usingOwn
      ? `own:${own!.title}`
      : typeof target === "string"
        ? target
        : `${target!.source}:${target!.id}`
    : null;
  if (passage != null && pieceKey != null && passageClaim.current == null) {
    passageClaim.current = pieceKey;
  }
  const initialSlice = passage != null && passageClaim.current === pieceKey ? passage : null;

  // Only the empty state says anything here — once a piece is loaded its title
  // is already on the take's own header, so a second label just repeats it.
  const pieceBar =
    ownLoading || havePiece ? null : (
      <span className="hint" style={{ display: "block", marginTop: 12 }}>
        Pick a piece from the Library tab to practice it.
      </span>
    );

  return (
    <div className="panel">
      {/* The way back, in the card rather than on a bar above it — the shell gives this
          screen no app bar (see App.tsx). Nudged left by the button's own padding so the
          arrow lines up with the card's content edge instead of floating in from it. */}
      {onExit && (
        <div className="row">
          <button className="text-btn" style={{ marginLeft: -12 }} onClick={onExit}>
            ← Back
          </button>
        </div>
      )}

      {/* No mode switcher here. Live vs graded upload is asked ONCE, on the piece's own
          page ("Play along live" / "Score a recording"), so repeating it as a tab strip
          on top of every state of this screen — including the report a finished take
          lands on, which is a result, not a mode — only offered a way to throw the take
          away. A piece handed over without an answer (a practice-set step, a resumed
          own upload) is a play-along; see the pending-piece effect above.
          The A4 the grader tunes to is likewise the app-wide one (Settings → Tuning
          reference), not re-picked per take. */}
      {pieceBar}
      {ownError && <p className="status-bad mono">{ownError}</p>}

      {mode === "live" ? (
        drill ? (
          <>
            <div className="drill-banner">
              <span>
                <strong>{drill.label}</strong>
                {pieceTitle ? ` · ${pieceTitle}` : ""} at {drill.timeline.bpm} bpm
                {drill.timeline.bpm < drill.fullBpm
                  ? ` (full tempo ${drill.fullBpm}) — loop it until it goes green.`
                  : " — full tempo. Nail it here and it's yours."}
              </span>
              {drillDone != null && drillDone >= 90 && drill.timeline.bpm < drill.fullBpm && (
                <button className="primary" onClick={stepUpDrill}>
                  {Math.round(drillDone)} — step up to{" "}
                  {Math.min(drill.fullBpm, Math.round(drill.timeline.bpm * 1.07))} bpm
                </button>
              )}
              <button
                className="text-btn"
                onClick={() => {
                  setDrill(null);
                  setMode(drillFrom.current);
                }}
              >
                Back to full piece
              </button>
            </div>
            <PlayAlong
              key={`drill:${drill.label}:${drill.timeline.bpm}`}
              suppliedTimeline={drill.timeline}
              title={drill.label}
              subtitle={pieceTitle}
              expressive={expressive}
              wrapperClass=""
              onRunDone={setDrillDone}
              onStarted={onStarted}
            />
          </>
        ) : havePiece ? (
          // Remount on piece change so PlayAlong reloads the timeline cleanly.
          <PlayAlong
            key={usingOwn ? `own:${own!.title}` : typeof target === "string" ? target : `${target!.source}:${target!.id}`}
            target={usingOwn ? undefined : target!}
            suppliedTimeline={usingOwn ? own!.timeline : undefined}
            title={pieceTitle}
            subtitle={pieceSubtitle}
            musicXmlUrl={pieceXmlUrl}
            musicXml={usingOwn ? own?.xml : undefined}
            expressive={expressive}
            wrapperClass=""
            analyzeScoreFile={usingOwn ? own!.file : undefined}
            initialSlice={initialSlice}
            onStarted={onStarted}
            // "Play along live" opens the SHEET, not a page about the sheet: with notation to
            // put the run's controls on, this setup screen has nothing left to say (see
            // PlayAlong's `stageOnly`). Without notation there is nowhere to dock them, so that
            // one case still gets the page.
            stageOnly={Boolean(usingOwn ? own?.xml : pieceXmlUrl)}
            onExit={onExit}
            // The other half of the question, on the sheet's own bar beside Play live. With the
            // piece page gone (a library tap opens the reader), this is where live-or-upload is
            // asked — and answering it here just flips this screen's mode, so the same piece
            // carries over rather than being re-picked.
            onScoreRecording={() => setMode("upload")}
            onExpressiveChange={setExpressive}
          />
        ) : (
          <p className="hint" style={{ marginTop: 12 }}>
            Pick a piece from the Library tab to play along to.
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
              className="tonal"
              onClick={() => fileRef.current?.click()}
              disabled={busy || !havePiece}
            >
              {busy ? "Analyzing…" : "Upload recording"}
            </button>
          </div>

          {/* Before the report: a simple "hear yourself" player. Once the report
              loads it moves below, just above the annotated sheet (and drives its
              playback cursor). */}
          {recUrl && !report && (
            <RecordingPlayer url={recUrl} label="Your recording" exportName={pieceTitle} />
          )}

          {report && (
            <>
              <div className="score-summary">
                <span className="big-score">{report.overall_score}</span>
                <span className="hint">
                  / 100 &nbsp;·&nbsp; pitch {report.pitch_score} &nbsp;·&nbsp; rhythm{" "}
                  {report.rhythm_score ?? "n/a"}
                </span>
                {/* The same line the live take shows. Without it the full report
                    was the one screen that still handed back a bare number. */}
                {loggedRun && (
                  <ImprovementLine
                    value={improvement(report.overall_score, runs, loggedRun.key, loggedRun.id)}
                  />
                )}
              </div>
              <ReportSummary report={report} />
              <Heatmap notes={report.notes} />
              {report.analysis && (
                <PracticePlan analysis={report.analysis} onDrill={startDrill} busy={drillBusy} />
              )}
              {/* Player between the plan and the sheet; drives the sheet's cursor.
                  Uploaded/recorded takes have no count-in — prefer the server's
                  grading tempo + leading-silence offset (frame-accurate), else a
                  proportional sweep across the graded note range. */}
              {recUrl && (
                <RecordingPlayer
                  url={recUrl}
                  label="Your recording"
                  exportName={pieceTitle}
                  onProgress={(t, dur, playing) => {
                    if (!report || dur <= 0) return setPlaybackBeat(null);
                    let beat: number;
                    if (report.tempo_bpm) {
                      const offsetSec = (report.audio_offset_ms ?? 0) / 1000;
                      beat = Math.max(0, ((t - offsetSec) * report.tempo_bpm) / 60);
                    } else {
                      const totalBeats = report.notes.reduce(
                        (m, n) => Math.max(m, (n.beat_start ?? 0) + (n.duration_beats ?? 0)),
                        0,
                      );
                      beat = (t / dur) * totalBeats;
                    }
                    setPlaybackBeat(playing || t > 0.05 ? beat : null);
                  }}
                />
              )}
              {(usingOwn ? own?.xml : pieceXmlUrl) ? (
                <Suspense
                  fallback={
                    <div className="omr-status">
                      <span className="spinner" /> Loading annotated sheet…
                    </div>
                  }
                >
                  <AnnotatedScore
                    musicXml={usingOwn ? own?.xml : undefined}
                    musicXmlUrl={usingOwn ? undefined : pieceXmlUrl}
                    notes={report.notes}
                    cursorBeat={playbackBeat}
                    exportName={pieceTitle}
                    confidenceCalibrated={report.analysis?.confidence_calibrated}
                  />
                </Suspense>
              ) : null}
              <details className="note-list-details">
                <summary>Show every note</summary>
                <ReportNotes notes={report.notes} />
              </details>
            </>
          )}

          <p className="hint">
            {havePiece
              ? "Record yourself playing the piece (any tempo — the rhythm is detected from your take) and upload it. The engine grades each note for intonation (cents) and timing, and you can hear your recording back above."
              : "Pick a piece from the Library tab first, then upload a recording to grade."}{" "}
            Requires the backend running (<code>cd apps/server &amp;&amp; ./run.sh</code>).
          </p>
        </>
      )}

      {/* Grading option for both modes — lives below the sheet music. */}
      {havePiece && (
        <div className="row" style={{ gap: 12, alignItems: "center", marginTop: 12 }}>
          <label className="check" title="Forgive sharp leading tones / high notes (advanced)">
            <input type="checkbox" checked={expressive} onChange={(e) => setExpressive(e.target.checked)} />
            Expressive
          </label>
          <InfoButton label="What is expressive intonation?">
            <strong>Expressive intonation</strong> grades you the way advanced
            players actually tune: leading tones and high notes are allowed to sit
            slightly sharp, so you won't be marked down for those musical
            stretches. Leave it off for strict, even-tempered tuning.
          </InfoButton>
        </div>
      )}

      {error && <p className="status-bad mono">{error}</p>}
    </div>
  );
}
