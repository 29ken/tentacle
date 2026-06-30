/**
 * "You're on silent, so this is muted" heads-up for anything that makes sound.
 *
 * Tentacle's audio output is gated by the hardware ring/silent switch (see
 * audio/silentGate.ts), so on silent the tuner tone, play-along accompaniment, bow
 * click, recording playback etc. fall silent. This note tells the player WHY they
 * hear nothing and how to get the sound back, mirroring the Metronome screen's
 * wording. (Latency calibration is the one place that needs sound to work, so it is
 * disabled on silent rather than muted.)
 *
 * `isSilentMode()` resolves false off iOS / in the browser, so the note never shows
 * there. There's no iOS event for the switch, so callers that have a relevant tap
 * (a Play press) pass `recheck` to re-read it then.
 */
import { useEffect, useState, type ReactNode } from "react";
import { isSilentMode } from "./silentMode.ts";

/** True only when the device is confirmed on silent. Re-checks on mount and
 *  whenever `recheck` changes (pass a value that flips on the relevant tap). */
export function useOnSilent(recheck?: unknown): boolean {
  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => {
    void isSilentMode().then(setOnSilent);
  }, [recheck]);
  return onSilent;
}

/** Block-level reminder, rendered only while the phone is on silent. */
export function SilentModeNote({ children, recheck }: { children: ReactNode; recheck?: unknown }) {
  const onSilent = useOnSilent(recheck);
  if (!onSilent) return null;
  return (
    <p
      className="hint"
      style={{
        marginTop: 8,
        padding: "6px 10px",
        borderRadius: 8,
        background: "var(--md-surface-container-high)",
      }}
    >
      🔇 {children}
    </p>
  );
}
