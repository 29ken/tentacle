import { useEffect, useMemo, useState } from "react";
import { api, type AnalyzeTarget } from "../api/client.ts";
import { useLiveScore } from "./useLiveScore.ts";
import { timelineFromNotes, type PlayTimeline } from "./timeline.ts";
import { LivePlayView } from "./LivePlayView.tsx";

const A4_OPTIONS = [440, 441, 442, 443];

interface PlayAlongProps {
  /** Built-in piece id (string) or a library reference. */
  target: AnalyzeTarget;
  title: string;
  subtitle?: string;
  /** Outer wrapper class — "" when embedded inside another panel. */
  wrapperClass?: string;
}

/**
 * Live play-along against a real piece (SmartMusic/MakeMusic style): fetch the
 * note timeline from the backend, count you in with a metronome, then grade your
 * intonation note-by-note in real time as you play. Complements the upload-and-
 * grade path (server-side librosa) — this one runs entirely on-device.
 */
export function PlayAlong({ target, title, subtitle, wrapperClass }: PlayAlongProps) {
  const live = useLiveScore();
  const [timeline, setTimeline] = useState<PlayTimeline | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const active = live.phase === "countin" || live.phase === "playing";
  // Stable key so the effect re-runs only when the actual target changes.
  const targetKey = typeof target === "string" ? target : `${target.source}:${target.id}`;

  useEffect(() => {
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
          setLoadError("This score has no playable notes (rests/chords only).");
          return;
        }
        setTimeline(timelineFromNotes(title, tl.tempo_bpm, tl.notes));
      })
      .catch((e) => !cancelled && setLoadError(e instanceof Error ? e.message : String(e)))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetKey, title]);

  const noteCount = useMemo(
    () => timeline?.notes.filter((n) => !n.isRest).length ?? 0,
    [timeline],
  );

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
            disabled={active}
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
        <div className="row" style={{ marginTop: 12, justifyContent: "space-between" }}>
          <span className="hint" style={{ flex: 1 }}>
            {loading
              ? "Loading notes…"
              : timeline
                ? `${subtitle ? subtitle + " · " : ""}${noteCount} notes · ${Math.round(timeline.bpm)} bpm`
                : loadError
                  ? "Could not load this piece"
                  : ""}
          </span>
          <button
            className="primary"
            disabled={!timeline}
            onClick={active ? live.stop : () => timeline && void live.start(timeline)}
          >
            {active ? "Stop" : "Play live"}
          </button>
        </div>
      }
      hint={
        loadError ? (
          <span className="status-bad">{loadError}</span>
        ) : (
          "A 4-beat count-in clicks you in, then play along to the metronome. Each note colors green/yellow/red live as you play; the final score is your average intonation. On-device — needs the backend running for the note timeline."
        )
      }
    />
  );
}
