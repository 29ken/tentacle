/**
 * Sticky audio player for a lesson recording. Owns the <audio> element and
 * playback state, and reports currentTime + playing up to LessonDetail so the
 * transcript can highlight the line that's playing and tap-to-jump can seek —
 * the "tap a moment, hear that moment" flow at the heart of lesson replay.
 */
import { useEffect, useRef, useState } from "react";

function fmt(t: number): string {
  if (!isFinite(t) || t < 0) t = 0;
  const m = Math.floor(t / 60);
  const s = Math.floor(t % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

const RATES = [1, 1.25, 1.5, 0.75];

export function LessonPlayer({
  url,
  audioRef,
  onTime,
  onPlayingChange,
  onManualSeek,
  onDuration,
  fallbackDuration,
}: {
  url: string;
  audioRef: React.MutableRefObject<HTMLAudioElement | null>;
  onTime: (t: number) => void;
  onPlayingChange: (playing: boolean) => void;
  /** The user moved the playhead themselves (scrub / ±10s) — lets the parent
   *  drop any "stop at the end of this passage" clip so a plain seek never
   *  pauses playback. */
  onManualSeek?: () => void;
  /** Real audio duration once known — the stored lesson duration ends at the
   *  last utterance, so only the audio itself knows about a playing tail. */
  onDuration?: (d: number) => void;
  fallbackDuration: number;
}) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(fallbackDuration || 0);
  const [rate, setRate] = useState(1);
  const scrubbing = useRef(false);

  useEffect(() => {
    const a = audioRef.current;
    if (!a) return;
    const onLoaded = () => {
      if (isFinite(a.duration) && a.duration > 0) {
        setDuration(a.duration);
        onDuration?.(a.duration);
      }
    };
    const onTimeUpdate = () => {
      if (scrubbing.current) return;
      setCurrent(a.currentTime);
      onTime(a.currentTime);
    };
    const onPlay = () => {
      setPlaying(true);
      onPlayingChange(true);
    };
    const onPause = () => {
      setPlaying(false);
      onPlayingChange(false);
    };
    a.addEventListener("loadedmetadata", onLoaded);
    a.addEventListener("durationchange", onLoaded);
    a.addEventListener("timeupdate", onTimeUpdate);
    a.addEventListener("play", onPlay);
    a.addEventListener("pause", onPause);
    a.addEventListener("ended", onPause);
    return () => {
      a.removeEventListener("loadedmetadata", onLoaded);
      a.removeEventListener("durationchange", onLoaded);
      a.removeEventListener("timeupdate", onTimeUpdate);
      a.removeEventListener("play", onPlay);
      a.removeEventListener("pause", onPause);
      a.removeEventListener("ended", onPause);
    };
  }, [audioRef, onTime, onPlayingChange, onDuration, url]);

  function toggle() {
    const a = audioRef.current;
    if (!a) return;
    if (a.paused) void a.play();
    else a.pause();
  }
  function skip(delta: number) {
    const a = audioRef.current;
    if (!a) return;
    const max = duration || a.duration || 0;
    onManualSeek?.();
    a.currentTime = Math.max(0, Math.min(max, a.currentTime + delta));
    setCurrent(a.currentTime);
    onTime(a.currentTime);
  }
  function cycleRate() {
    const next = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    setRate(next);
    const a = audioRef.current;
    if (a) a.playbackRate = next;
  }

  const dur = duration || fallbackDuration || 0;

  return (
    <section
      className="feed-section"
      style={{ position: "sticky", top: 0, zIndex: 5, display: "grid", gap: 10 }}
    >
      <audio ref={audioRef} src={url} preload="metadata" />

      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <button
          onClick={toggle}
          aria-label={playing ? "Pause" : "Play"}
          style={{
            width: 46,
            height: 46,
            borderRadius: "50%",
            border: "none",
            cursor: "pointer",
            background: "var(--accent)",
            color: "#fff",
            flex: "0 0 auto",
            display: "grid",
            placeItems: "center",
          }}
        >
          {playing ? (
            <span style={{ display: "flex", gap: 4 }} aria-hidden="true">
              <span style={{ width: 4, height: 16, background: "#fff", borderRadius: 1 }} />
              <span style={{ width: 4, height: 16, background: "#fff", borderRadius: 1 }} />
            </span>
          ) : (
            <span
              aria-hidden="true"
              style={{
                width: 0,
                height: 0,
                borderStyle: "solid",
                borderWidth: "9px 0 9px 14px",
                borderColor: "transparent transparent transparent #fff",
                marginLeft: 3,
              }}
            />
          )}
        </button>

        <div style={{ flex: 1, minWidth: 0, display: "grid", gap: 4 }}>
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.floor(dur))}
            step={1}
            value={Math.min(current, dur)}
            onPointerDown={() => (scrubbing.current = true)}
            onChange={(e) => {
              const t = Number(e.target.value);
              onManualSeek?.();
              setCurrent(t);
              const a = audioRef.current;
              if (a) a.currentTime = t;
              onTime(t);
            }}
            onPointerUp={() => (scrubbing.current = false)}
            // iOS fires pointercancel (not pointerup) when a scroll gesture takes
            // the pointer — without this the flag sticks and the playing-line
            // highlight never follows the audio again.
            onPointerCancel={() => (scrubbing.current = false)}
            aria-label="Seek recording"
            style={{ width: "100%", accentColor: "var(--accent)" }}
          />
          <div style={{ display: "flex", justifyContent: "space-between" }}>
            <span className="mono hint" style={{ margin: 0, fontSize: "0.72rem" }}>{fmt(current)}</span>
            <span className="mono hint" style={{ margin: 0, fontSize: "0.72rem" }}>{fmt(dur)}</span>
          </div>
        </div>
      </div>

      <div style={{ display: "flex", gap: 8, justifyContent: "center" }}>
        <button className="chip" onClick={() => skip(-10)}>−10s</button>
        <button className="chip" onClick={() => skip(10)}>+10s</button>
        <button className="chip" onClick={cycleRate} aria-label="Playback speed">{rate}×</button>
      </div>
    </section>
  );
}
