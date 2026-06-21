import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type PerformanceReport } from "../api/client.ts";
import { useLiveScore } from "../live/useLiveScore.ts";
import { useWakeLock } from "../live/useWakeLock.ts";
import { scaleToTimeline } from "../live/timeline.ts";
import { ListenButton, type ListenHandle } from "../live/ListenButton.tsx";
import { LivePlayView } from "../live/LivePlayView.tsx";
import { LiveSettingsBar, useLiveSettings } from "../live/LiveSettings.tsx";
import { TapTempo } from "../components/TapTempo.tsx";
import { InfoButton } from "../components/InfoButton.tsx";
import { ChevronRightIcon } from "../ui/icons.tsx";
import {
  INSTRUMENTS,
  ROOTS,
  SCALE_TYPES,
  buildScale,
  instrumentById,
  playableStartOctaves,
  rootByName,
  scaleLabel,
  scaleTypeById,
  type ScaleDirection,
} from "./scales.ts";
import { scaleToMusicXml } from "./scaleMusicXml.ts";
import { ReportNotes } from "../scoring/ReportNotes.tsx";
import { ReportSummary } from "../scoring/ReportSummary.tsx";
import { RecordingPlayer } from "../components/RecordingPlayer.tsx";
import { liveNoteResults } from "../live/liveReport.ts";
import { countGrades, runId, slimNotes } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";
import { A4_OPTIONS, useA4 } from "../state/useA4.ts";
import { useInstrument } from "../state/useInstrument.ts";
import { Select } from "../ui/Select.tsx";

// OSMD is heavy — lazy-load it (shared chunk with the OMR/library viewers).
// AnnotatedScore must be lazy too: ONE static import of OSMD anywhere on the
// eager path hoists the whole ~1 MB into the main bundle, defeating all four
// lazy boundaries.
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);
const AnnotatedScore = lazy(() =>
  import("../scoring/AnnotatedScore.tsx").then((m) => ({ default: m.AnnotatedScore })),
);
const MIN_BPM = 40;
const MAX_BPM = 208;

// Scales vs arpeggios are two top-level tabs. Within "Scales", types stay grouped
// for the dropdown's section headings; "Arpeggios" is its own flat list.
const ARP_GROUP = "Arpeggios";
const GROUPS = [...new Set(SCALE_TYPES.map((t) => t.group))];
const SCALE_OPTIONS = GROUPS.filter((g) => g !== ARP_GROUP).flatMap((g) =>
  SCALE_TYPES.filter((t) => t.group === g).map((t) => ({ value: t.id, label: t.name, group: g })),
);
const ARP_OPTIONS = SCALE_TYPES.filter((t) => t.group === ARP_GROUP).map((t) => ({
  value: t.id,
  label: t.name,
}));
const DEFAULT_SCALE_TYPE = "ionian";
const DEFAULT_ARP_TYPE = ARP_OPTIONS[0]?.value ?? "major-arp";

type Mode = "live" | "audio";
type Category = "scales" | "arpeggios";

/**
 * Scales practice (the dedicated scale section): pick any root + mode/scale type,
 * see the notation rendered in front, set the tempo, then either play it live for
 * real-time note-by-note feedback or record a take for the server grader. Built on
 * the same timeline scorer as the library play-along.
 */
export function ScalePractice({ onStarted }: { onStarted?: () => void } = {}) {
  // Default the instrument + starting root to the player's app-wide choice, so a
  // cellist lands on cello-register C major, not violin A major.
  const defaultInstrument = useInstrument.getState().instrument;
  const [rootName, setRootName] = useState(defaultInstrument.defaultRoot);
  const [category, setCategory] = useState<Category>("scales");
  const [typeId, setTypeId] = useState(DEFAULT_SCALE_TYPE);
  // String, not InstrumentId — the scale picker also offers "any range".
  const [instrumentId, setInstrumentId] = useState<string>(defaultInstrument.id);
  const [startOctave, setStartOctave] = useState(4);
  const [octaves, setOctaves] = useState(1);
  const [direction, setDirection] = useState<ScaleDirection>("up");
  const [bpm, setBpm] = useState(80);
  // Shared persisted A4 (state/useA4) — the same reference every surface uses.
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  const [mode, setMode] = useState<Mode>("live");
  const [expressive, setExpressive] = useState(false);
  const [advanced, setAdvanced] = useState(false);

  const [report, setReport] = useState<PerformanceReport | null>(null);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  // Object URL of the uploaded recording, so you can hear your take back. (The
  // live take is recorded separately by the scorer and exposed as live.recordingUrl.)
  const [uploadUrl, setUploadUrl] = useState<string | null>(null);
  // Playback line on the notation + tap/drag-to-seek (starts the preview there).
  const [listenBeat, setListenBeat] = useState<number | null>(null);
  const listenRef = useRef<ListenHandle>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // Keep one uploaded-recording object URL alive at a time; revoke the previous
  // on replace, and on unmount.
  const setUploadRecording = useCallback((url: string | null) => {
    setUploadUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });
  }, []);
  useEffect(() => () => setUploadRecording(null), [setUploadRecording]);

  const live = useLiveScore();
  const settings = useLiveSettings();
  const active = live.phase === "countin" || live.phase === "playing";

  // Report a genuine start so a practice "Scales" step checks itself off — when
  // the player actually plays live (count-in begins) or scores a recording, not
  // merely by opening this screen.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (active || report) onStartedRef.current?.();
  }, [active, report]);
  // Hands are on the instrument — don't let the screen lock mid-scale (also
  // held during the Listen preview, which the player follows on the notation).
  useWakeLock(active || previewing);

  const root = rootByName(rootName);
  const type = scaleTypeById(typeId);
  const instrument = instrumentById(instrumentId);
  const label = scaleLabel(root, type);

  // Start octaves that keep the scale on the chosen instrument (e.g. E starts at
  // octave 4 on a violin, not 3 — E3 is below the open G string).
  const octaveOptions = useMemo(
    () => playableStartOctaves(root, octaves, instrument),
    [root, octaves, instrument],
  );
  // Keep the selected start octave valid as root/octaves/instrument change.
  useEffect(() => {
    if (octaveOptions.length === 0 || octaveOptions.includes(startOctave)) return;
    const nearest = octaveOptions.reduce((best, o) =>
      Math.abs(o - startOctave) < Math.abs(best - startOctave) ? o : best,
    );
    setStartOctave(nearest);
  }, [octaveOptions, startOctave]);

  const notes = useMemo(
    () => buildScale(root, type, startOctave, octaves, direction),
    [root, type, startOctave, octaves, direction],
  );
  // Notation copy omits the tempo mark so dragging BPM doesn't reload OSMD.
  const displayXml = useMemo(() => scaleToMusicXml(notes, bpm, label, false), [notes, label]); // eslint-disable-line react-hooks/exhaustive-deps
  const timeline = useMemo(() => scaleToTimeline(label, bpm, notes), [label, bpm, notes]);

  // Record completed scale runs into practice history (live + upload). The
  // generated notation is stored alongside so history can re-show the run's
  // annotated sheet + feedback.
  const recordRun = useHistory((s) => s.record);
  const saveSheet = useHistory((s) => s.saveSheet);
  const recordedRef = useRef<string | null>(null);
  useEffect(() => {
    if (live.phase !== "done" || live.overall == null) return;
    const date = new Date().toISOString();
    const id = runId(date, `scale:${label}`, live.overall);
    if (recordedRef.current === id) return;
    recordedRef.current = id;
    saveSheet(`scale:${label}`, displayXml);
    recordRun({
      id,
      key: `scale:${label}`,
      title: label,
      date,
      kind: "live",
      bpm,
      a4,
      overall: live.overall,
      grades: countGrades(live.notes.map((n) => n.grade)),
      detail: {
        notes: liveNoteResults(live.notes, timeline.notes, a4),
        sheetKey: `scale:${label}`,
      },
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.phase, live.overall]);

  const analyze = useCallback(
    async (file: File) => {
      setAudioError(null);
      setBusy(true);
      setReport(null);
      // Keep the uploaded take so you can hear yourself back alongside the report.
      setUploadRecording(URL.createObjectURL(file));
      try {
        const xml = scaleToMusicXml(notes, bpm, label, true);
        const rep = await api.analyzeWithScore(file, xml, a4, expressive);
        setReport(rep);
        const date = new Date().toISOString();
        saveSheet(`scale:${label}`, displayXml);
        recordRun({
          id: runId(date, `scale:${label}`, rep.overall_score),
          key: `scale:${label}`,
          title: label,
          date,
          kind: "upload",
          bpm,
          a4,
          overall: rep.overall_score,
          pitch: rep.pitch_score,
          rhythm: rep.rhythm_score,
          grades: countGrades(rep.notes.map((n) => (n.pitch_name === "rest" ? null : n.grade))),
          detail: {
            notes: slimNotes(rep.notes),
            analysis: rep.analysis ?? null,
            warnings: rep.warnings,
            sheetKey: `scale:${label}`,
          },
        });
      } catch (e) {
        setAudioError(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [notes, bpm, label, a4, expressive, recordRun, saveSheet, displayXml, setUploadRecording],
  );

  return (
    <div className="panel">
      <div className="row" style={{ gap: 12, alignItems: "center" }}>
        <strong>Scales</strong>
        <button
          className={`advanced-toggle ${advanced ? "open" : ""}`}
          onClick={() => setAdvanced((a) => !a)}
          aria-expanded={advanced}
        >
          Advanced
          <ChevronRightIcon />
        </button>
      </div>

      {/* Scales vs arpeggios — two tabs over the same practice engine. */}
      <div className="segmented" role="tablist" aria-label="Scales or arpeggios" style={{ marginBottom: 12 }}>
        <button
          type="button"
          role="tab"
          aria-selected={category === "scales"}
          className={`segment ${category === "scales" ? "segment-active" : ""}`}
          disabled={active}
          onClick={() => {
            setCategory("scales");
            setTypeId(DEFAULT_SCALE_TYPE);
          }}
        >
          Scales
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={category === "arpeggios"}
          className={`segment ${category === "arpeggios" ? "segment-active" : ""}`}
          disabled={active}
          onClick={() => {
            setCategory("arpeggios");
            setTypeId(DEFAULT_ARP_TYPE);
          }}
        >
          Arpeggios
        </button>
      </div>

      {/* The essentials: what scale, how fast. Everything else lives in Advanced. */}
      <div className="scale-controls">
        <label className="a-ref">
          Root
          <Select
            value={rootName}
            onChange={setRootName}
            disabled={active}
            options={ROOTS.map((r) => ({ value: r.name, label: r.name }))}
          />
        </label>
        <label className="a-ref scale-type">
          {category === "arpeggios" ? "Arpeggio" : "Scale / mode"}
          <Select
            value={typeId}
            onChange={setTypeId}
            disabled={active}
            options={category === "arpeggios" ? ARP_OPTIONS : SCALE_OPTIONS}
          />
        </label>
      </div>

      <div className={`advanced-panel ${advanced ? "open" : ""}`}>
        <div className="advanced-inner">
          <div className="advanced-grid">
            <label className="a-ref">
              A4
              <Select
                value={a4}
                onChange={(v) => setA4(Number(v))}
                disabled={active}
                options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
              />
            </label>
            <label className="a-ref">
              Instrument
              <Select
                value={instrumentId}
                onChange={setInstrumentId}
                disabled={active}
                options={INSTRUMENTS.map((i) => ({ value: i.id, label: i.name }))}
              />
            </label>
            <label className="a-ref">
              Start octave
              <Select
                value={startOctave}
                onChange={(v) => setStartOctave(Number(v))}
                disabled={active}
                options={octaveOptions.map((o) => ({ value: String(o), label: String(o) }))}
              />
            </label>
            <label className="a-ref">
              Octaves
              <Select
                value={octaves}
                onChange={(v) => setOctaves(Number(v))}
                disabled={active}
                options={[1, 2, 3, 4].map((o) => ({ value: String(o), label: String(o) }))}
              />
            </label>
            <label className="a-ref">
              Direction
              <Select
                value={direction}
                onChange={(v) => setDirection(v as ScaleDirection)}
                disabled={active}
                options={[
                  { value: "up", label: "Up" },
                  { value: "updown", label: "Up & down" },
                ]}
              />
            </label>
          </div>
          <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <label className="check" title="Forgive sharp leading tones / high notes (advanced)">
              <input
                type="checkbox"
                checked={expressive}
                onChange={(e) => setExpressive(e.target.checked)}
                disabled={active}
              />
              Expressive intonation
            </label>
            <InfoButton label="What is expressive intonation?">
              <strong>Expressive intonation</strong> grades you the way advanced
              players actually tune: leading tones and high notes are allowed to
              sit slightly sharp, so you won't be marked down for those musical
              stretches. Leave it off for strict, even-tempered tuning.
            </InfoButton>
          </div>
          <LiveSettingsBar settings={settings} disabled={active || previewing} />
        </div>
      </div>

      <div className="scale-tempo">
        <label className="a-ref" style={{ flex: 1 }}>
          Tempo · {bpm} bpm
          <input
            type="range"
            min={MIN_BPM}
            max={MAX_BPM}
            value={bpm}
            onChange={(e) => setBpm(Number(e.target.value))}
            disabled={active}
          />
        </label>
        <div className="scale-bpm-step">
          <TapTempo onTap={setBpm} min={MIN_BPM} max={MAX_BPM} disabled={active} />
          <button className="zoom-btn" onClick={() => setBpm((b) => Math.max(MIN_BPM, b - 1))} disabled={active}>
            −
          </button>
          <button className="zoom-btn" onClick={() => setBpm((b) => Math.min(MAX_BPM, b + 1))} disabled={active}>
            +
          </button>
        </div>
      </div>

      <Suspense
        fallback={
          <div className="omr-status">
            <span className="spinner" /> Rendering notation…
          </div>
        }
      >
        <ScoreView
          musicXml={displayXml}
          flaggedMeasures={[]}
          cursorBeat={listenBeat}
          onSeekBeat={
            active || busy ? undefined : (b) => listenRef.current?.playFrom(b)
          }
        />
      </Suspense>

      <div className="segmented" role="tablist" aria-label="Practice mode" style={{ marginTop: 12 }}>
        <button
          role="tab"
          aria-selected={mode === "live"}
          className={`segment ${mode === "live" ? "segment-active" : ""}`}
          onClick={() => setMode("live")}
          disabled={active}
        >
          Play live
        </button>
        <button
          role="tab"
          aria-selected={mode === "audio"}
          className={`segment ${mode === "audio" ? "segment-active" : ""}`}
          onClick={() => setMode("audio")}
          disabled={active}
        >
          Record audio
        </button>
      </div>

      {mode === "live" ? (
        <LivePlayView
          live={live}
          title={label}
          wrapperClass=""
          controls={
            <>
              <div className="row" style={{ marginTop: 12, gap: 8 }}>
                <span className="hint" style={{ flex: 1 }}>
                  {notes.length} notes · {bpm} bpm
                </span>
                <ListenButton
                  ref={listenRef}
                  timeline={timeline}
                  a4={a4}
                  disabled={active}
                  onBeat={setListenBeat}
                  onPlayingChange={setPreviewing}
                />
                {active ? (
                  <>
                    {/* Reset abandons the take; Stop & analyze scores just the
                        notes played so far (only once notes are sounding). */}
                    <button className="tonal" onClick={live.stop}>
                      Reset
                    </button>
                    {live.phase === "playing" && (
                      <button className="primary" onClick={live.finishHere}>
                        Stop &amp; analyze
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    className="primary"
                    disabled={previewing}
                    onClick={() =>
                      void live.start(timeline, { accompaniment: settings.accompaniment, expressive })
                    }
                  >
                    Play live
                  </button>
                )}
              </div>
              {live.phase === "done" && live.recordingUrl && (
                <RecordingPlayer url={live.recordingUrl} label="Hear your take" />
              )}
            </>
          }
          hint="A 4-beat count-in clicks you in, then play the scale one note per beat. Each note colors green/yellow/red live; the final score is your average intonation. On-device."
        />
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
            <ListenButton
              ref={listenRef}
              timeline={timeline}
              a4={a4}
              disabled={busy}
              onBeat={setListenBeat}
              onPlayingChange={setPreviewing}
            />
            <button className="primary" onClick={() => fileRef.current?.click()} disabled={busy}>
              {busy ? "Analyzing…" : "Upload recording"}
            </button>
          </div>

          {uploadUrl && <RecordingPlayer url={uploadUrl} label="Your recording" />}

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
              <Suspense
                fallback={
                  <div className="omr-status">
                    <span className="spinner" /> Loading annotated sheet…
                  </div>
                }
              >
                <AnnotatedScore musicXml={displayXml} notes={report.notes} />
              </Suspense>
              <details className="note-list-details">
                <summary>Show every note</summary>
                <ReportNotes notes={report.notes} />
              </details>
            </>
          )}
          {audioError && <p className="status-bad mono">{audioError}</p>}
          <p className="hint">
            Play the scale to a metronome at {bpm} bpm and upload the recording; the engine grades
            each note for intonation and timing. Requires the backend running.
          </p>
        </>
      )}
    </div>
  );
}
