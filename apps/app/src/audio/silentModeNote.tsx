/**
 * "You're on silent" heads-up for anything that releases sound.
 *
 * Tentacle runs a global `.playAndRecord` audio session (ios/App/App/AppDelegate.swift)
 * so the mic and playback can coexist — but that category plays THROUGH the hardware
 * ring/silent switch, so the tuner tone, the play-along accompaniment, the bow click,
 * latency clicks and recording playback all sound *even when the phone is on silent*.
 * That can startle a player who set silent on purpose, so every place that makes sound
 * shows this note while the switch is on, nudging them to flip it off. (The Metronome
 * screen is the one exception — it drops to `.ambient`, which the switch really mutes,
 * so it keeps its own "muted" wording.)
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
      🔊 {children}
    </p>
  );
}
