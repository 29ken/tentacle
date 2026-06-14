/**
 * Play back a take you just recorded (live) or uploaded — "hear yourself".
 * Thin wrapper over a native <audio> element so it gets scrubbing + a timeline for
 * free; the URL is an object URL owned by the caller (live scorer or file picker).
 *
 * With `onProgress` it also reports the playhead (current time + duration + whether
 * it's playing) on every tick/seek, so a caller can drive a cursor on the score —
 * "hear yourself AND see where you are on the sheet".
 */
import { useRef } from "react";

export function RecordingPlayer({
  url,
  label = "Your recording",
  onProgress,
}: {
  url: string;
  label?: string;
  /** Playhead updates: (currentTimeSec, durationSec, playing). Fires on play,
   *  tick, seek, pause and end — paused/ended report playing=false. */
  onProgress?: (currentTimeSec: number, durationSec: number, playing: boolean) => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);

  const report = (playing: boolean) => {
    const el = ref.current;
    if (el && onProgress) onProgress(el.currentTime, el.duration || 0, playing);
  };

  return (
    <div className="recording-player">
      <span className="hint">{label}</span>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio
        ref={ref}
        src={url}
        controls
        preload="metadata"
        onTimeUpdate={() => report(!ref.current?.paused)}
        onPlay={() => report(true)}
        onSeeked={() => report(!ref.current?.paused)}
        onPause={() => report(false)}
        onEnded={() => report(false)}
      />
    </div>
  );
}
