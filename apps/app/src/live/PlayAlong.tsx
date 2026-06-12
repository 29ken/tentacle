import { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { api, type AnalyzeTarget } from "../api/client.ts";
import { TempoSlider } from "../components/TempoSlider.tsx";
import { RecordingPlayer } from "../components/RecordingPlayer.tsx";
import { useLiveScore } from "./useLiveScore.ts";
import { timelineFromNotes, type PlayTimeline } from "./timeline.ts";
import { LivePlayView } from "./LivePlayView.tsx";
import { LiveSettingsBar, useLiveSettings } from "./LiveSettings.tsx";
import { countGrades, runId } from "../state/history.ts";
import { useHistory } from "../state/useHistory.ts";

// OSMD notation, lazy (shared chunk with the library/OMR viewers).
const ScoreView = lazy(() =>
  import("../omr/ScoreView.tsx").then((m) => ({ default: m.ScoreView })),
);

const A4_OPTIONS = [440, 441, 442, 443];

interface PlayAlongProps {
  /** Built-in piece id (string) or a library reference. Omit when supplying a timeline. */
  target?: AnalyzeTarget;
  /** A ready-made timeline (e.g. an uploaded MusicXML) — skips the backend fetch. */
  suppliedTimeline?: PlayTimeline | null;
  title: string;
  subtitle?: string;
  /** MusicXML URL to show the notation in front during play (optional). */
  musicXmlUrl?: string;
  /** Raw MusicXML to show the notation in front (for an uploaded piece). */
  musicXml?: string;
  /** Forgive sharp leading/high notes (advanced/expressive intonation). */
  expressive?: boolean;
  /** Outer wrapper class — "" when embedded inside another panel. */
  wrapperClass?: string;
}

/**
 * Live play-along against a real piece (SmartMusic/MakeMusic style): fetch the
 * note timeline from the backend (or use a supplied one), count you in with a
 * metronome, then grade your intonation note-by-note in real time as you play.
 * The take is recorded so you can hear yourself back afterwards. Complements the
 * upload-and-grade path (server-side librosa) — this one runs entirely on-device.
 */
export function PlayAlong({
  target,
  suppliedTimeline,
  title,
  subtitle,
  musicXmlUrl,
  musicXml,
  expressive,
  wrapperClass,
}: PlayAlongProps) {
  const live = useLiveScore();
  const settings = useLiveSettings();
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  // Playback tempo — defaults to the score's marking, then the player can adjust
  // it (slower to learn, faster to push). null until the timeline loads.
  const [bpm, setBpm] = useState<number | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const active = live.phase === "countin" || live.phase === "playing";
  const busy = active;
  // Stable key so the effect re-runs only when the actual source changes.
  const targetKey = target
    ? typeof target === "string"
      ? target
      : `${target.source}:${target.id}`
    : "supplied";

  // Record every COMPLETED live run into practice history (once per completion).
  const recordRun = useHistory((s) => s.record);
  const recordedRef = useRef<string | null>(null);
  useEffect(() => {
    if (live.phase !== "done" || live.overall == null) return;
    const date = new Date().toISOString();
    const id = runId(date, `live:${targetKey}`, live.overall);
    if (recordedRef.current === id) return;
    recordedRef.current = id;
    recordRun({
      id,
      key: target
        ? typeof target === "string"
          ? `builtin:${target}`
          : `${target.source}:${target.id}`
        : `own:${title}`,
      title,
      date,
      kind: "live",
      bpm: bpm ?? undefined,
      a4: live.a4,
      overall: live.overall,
      grades: countGrades(live.notes.map((n) => n.grade)),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.phase, live.overall]);

  useEffect(() => {
    // A supplied timeline (uploaded MusicXML) skips the backend fetch entirely.
    if (suppliedTimeline) {
      live.stop();
      setLoading(false);
      setLoadError(null);
      setTimeline(suppliedTimeline);
      setBpm(Math.round(suppliedTimeline.bpm));
      return;
    }
    if (!target) {
      setTimeline(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    setTimeline(null);
    live.stop();
    api
      .getTimeline(target)
      .then((tl) => {
        if (cancelled) return;
        const playable = tl.notes.filter((n) => !n.is_rest);
        if (playable.length === 0) {
          setLoadError("This score has no playable notes (rests only).");
          return;
        }
        setTimeline(
          timelineFromNotes(title, tl.tempo_bpm, tl.notes, tl.beats_per_measure, tl.pickup_beats),
        );
        // Seed the tempo control with the score's own marking.
        setBpm(Math.round(tl.tempo_bpm));
      })
      .catch((e) => !cancelled && setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, title, suppliedTimeline]);

  const noteCount = useMemo(
    () => timeline?.notes.filter((n) => !n.isRest).length ?? 0,
    [timeline],
  );
  // The score's own tempo (timeline.bpm is never mutated — we override at start),
  // so the reset button can snap back to it.
  const scoreBpm = timeline ? Math.round(timeline.bpm) : null;

  return (
    <LivePlayView
      live={live}
      title={title}
      wrapperClass={wrapperClass}
      headerRight={
        <label className="a-ref">
          A4
          <select
            value={live.a4}
            onChange={(e) => live.setA4(Number(e.target.value))}
            disabled={busy}
          >
            {A4_OPTIONS.map((hz) => (
              <option key={hz} value={hz}>
                {hz} Hz
              </option>
            ))}
          </select>
        </label>
      }
      controls={
        <>
          {(musicXmlUrl || musicXml) && (
            <Suspense
              fallback={
                <div className="omr-status">
                  <span className="spinner" /> Loading notation…
                </div>
              }
            >
              <ScoreView musicXmlUrl={musicXml ? undefined : musicXmlUrl} musicXml={musicXml} />
            </Suspense>
          )}
          {timeline && bpm !== null && (
            <TempoSlider bpm={bpm} onChange={setBpm} scoreBpm={scoreBpm} disabled={busy} />
          )}
          {timeline && <LiveSettingsBar settings={settings} disabled={busy} />}
          <div className="row" style={{ marginTop: 12, justifyContent: "space-between", gap: 8 }}>
            <span className="hint" style={{ flex: 1 }}>
              {loading
                ? "Loading notes…"
                : timeline
                  ? `${subtitle ? subtitle + " · " : ""}${noteCount} notes · ${bpm ?? Math.round(timeline.bpm)} bpm`
                  : loadError
                    ? "Could not load this piece"
                    : ""}
            </span>
            <button
              className="primary"
              disabled={!timeline}
              onClick={
                active
                  ? live.stop
                  : () =>
                      timeline &&
                      void live.start(
                        { ...timeline, bpm: bpm ?? timeline.bpm },
                        { accompaniment: settings.accompaniment, expressive },
                      )
              }
            >
              {active ? "Stop" : "Play live"}
            </button>
          </div>
          {live.phase === "done" && live.recordingUrl && (
            <RecordingPlayer url={live.recordingUrl} label="Hear your take" />
          )}
        </>
      }
      hint={
        loadError ? (
          <span className="status-bad">{loadError}</span>
        ) : (
          "Play live gives a 4-beat count-in, then you play along — each note colors green/yellow/red live and the final score is your average intonation. Your take is recorded so you can hear yourself back. With headphones on you can play along to a melody guide or a tonic drone (off by default so they don't bleed into the mic). Calibrate latency once per device for tighter timing. On-device; needs the backend for the note timeline."
        )
      }
    />
  );
}
