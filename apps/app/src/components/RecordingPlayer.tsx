/**
 * Play back a take you just recorded (live) or uploaded — "hear yourself".
 * Thin wrapper over a native <audio> element so it gets scrubbing + a timeline for
 * free; the URL is an object URL owned by the caller (live scorer or file picker).
 *
 * With `onProgress` it also reports the playhead (current time + duration + whether
 * it's playing) on every tick/seek, so a caller can drive a cursor on the score —
 * "hear yourself AND see where you are on the sheet".
 *
 * A "Save" control hands the recording to the OS share sheet (Files / AirDrop /
 * Messages…) on iOS, or downloads it on the web — so a take can leave the app.
 */
import { useEffect, useRef, useState } from "react";
import { registerMediaElement } from "../audio/silentGate.ts";
import { SilentModeNote } from "../audio/silentModeNote.tsx";
import { ShareIcon } from "../ui/icons.tsx";
import { fileStem, shareOrSaveFile } from "../ui/share.ts";

/** Best-effort file extension for an audio blob's MIME type. */
function audioExt(type: string): string {
  if (/wav/.test(type)) return "wav";
  if (/mpeg|mp3/.test(type)) return "mp3";
  if (/mp4|m4a|aac/.test(type)) return "m4a";
  if (/ogg/.test(type)) return "ogg";
  if (/webm/.test(type)) return "webm";
  return "m4a";
}

export function RecordingPlayer({
  url,
  label = "Your recording",
  exportName,
  onProgress,
}: {
  url: string;
  label?: string;
  /** Base name for the saved/shared file (e.g. the piece title). */
  exportName?: string;
  /** Playhead updates: (currentTimeSec, durationSec, playing). Fires on play,
   *  tick, seek, pause and end — paused/ended report playing=false. */
  onProgress?: (currentTimeSec: number, durationSec: number, playing: boolean) => void;
}) {
  const ref = useRef<HTMLAudioElement>(null);
  const [saving, setSaving] = useState(false);

  // Mute playback while the phone is on silent — the <audio> follows the app's
  // `.playAndRecord` session, so it would otherwise sound through the switch.
  useEffect(() => (ref.current ? registerMediaElement(ref.current) : undefined), [url]);

  const report = (playing: boolean) => {
    const el = ref.current;
    if (el && onProgress) onProgress(el.currentTime, el.duration || 0, playing);
  };

  const save = async () => {
    setSaving(true);
    try {
      // The object URL points at the take's blob — read it back to share/save.
      const blob = await fetch(url).then((r) => r.blob());
      const type = blob.type || "audio/mp4";
      const name = `${fileStem(exportName, "recording")}.${audioExt(type)}`;
      await shareOrSaveFile(new File([blob], name, { type }));
    } catch {
      // A cancelled share or a transient read error: nothing to surface — the
      // player is still here and the user can tap Save again.
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="recording-player">
      <div className="recording-player-head">
        <span className="hint">{label}</span>
        <button
          className="text-btn rec-save"
          onClick={() => void save()}
          disabled={saving}
          aria-label="Save or share your recording"
        >
          <ShareIcon />
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
      <SilentModeNote>
        Your phone is on silent, so playback is muted — flip the ring/silent switch off to hear it.
      </SilentModeNote>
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
