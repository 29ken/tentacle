/**
 * Play back a take you just recorded (live) or uploaded — "hear yourself".
 * Thin wrapper over a native <audio> element so it gets scrubbing + a timeline for
 * free; the URL is an object URL owned by the caller (live scorer or file picker).
 */
export function RecordingPlayer({
  url,
  label = "Your recording",
}: {
  url: string;
  label?: string;
}) {
  return (
    <div className="recording-player">
      <span className="hint">{label}</span>
      {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
      <audio src={url} controls preload="metadata" />
    </div>
  );
}
