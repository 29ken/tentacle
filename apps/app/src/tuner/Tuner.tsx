import { useRef } from "react";
import { usePitch } from "../pitch/usePitch.ts";
import { nextDisplayReading } from "./steady.ts";
import type { NoteReading } from "../pitch/notes.ts";
import { A4_OPTIONS } from "../state/useA4.ts";
import { Select } from "../ui/Select.tsx";

/** In-tune within ±5 cents (green), close within ±15 (amber), else off (red). */
function centsClass(cents: number): string {
  const a = Math.abs(cents);
  if (a <= 5) return "in-tune";
  if (a <= 15) return "near-tune";
  return "off-tune";
}

export function Tuner() {
  const { status, reading, clarity, a4, setA4, error, start, stop } = usePitch();
  const running = status === "running";

  // Hold the displayed reading steady through sub-threshold jitter (deadband),
  // snapping only on a real note change — so a held note stops twitching.
  // Derived during render with a ref (nextDisplayReading is idempotent), not via
  // an effect — the old setState-in-effect made every pitch frame render twice.
  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  // Needle position across the [-50, +50] cents bar, clamped. Whole-cent display
  // (no flickering tenths).
  const cents = shown ? Math.round(shown.cents) : 0;
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));
  const tuneClass = shown ? centsClass(cents) : "";

  return (
    <div className="panel">
      <div className="row">
        <strong>Tuner</strong>
        <button className="primary" onClick={running ? stop : () => void start()}>
          {running ? "Stop" : status === "requesting" ? "Starting…" : "Start"}
        </button>
      </div>

      <div className={`tuner-note ${tuneClass}`}>
        {shown ? (
          <>
            <span className="tuner-name">
              {shown.name}
              <sub>{shown.octave}</sub>
            </span>
            <span className="tuner-cents mono">
              {cents > 0 ? "+" : ""}
              {cents}¢
            </span>
          </>
        ) : (
          <span className="tuner-name muted-note">—</span>
        )}
      </div>

      <div className="needle">
        <div className="needle-center" />
        {shown && (
          <div className={`needle-mark ${tuneClass}`} style={{ left: `${needlePct}%` }} />
        )}
      </div>
      <div className="needle-scale mono">
        <span>-50</span>
        <span>0</span>
        <span>+50</span>
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <span className="hint">
          {shown
            ? `${shown.hz.toFixed(1)} Hz · clarity ${(clarity * 100).toFixed(0)}%`
            : running
              ? "Play a note…"
              : "Tap Start and play a single sustained note."}
        </span>
        <label className="a-ref">
          A4
          <Select
            value={a4}
            onChange={(v) => setA4(Number(v))}
            options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
          />
        </label>
      </div>

      {error && <p className="status-bad mono">{error}</p>}

      <p className="hint">
        Detection runs on-device: pitchy (MPM) with a pitchfinder (YIN) octave cross-check,
        clarity-gated, then median + adaptive (One-Euro) smoothing for a steady readout that still
        snaps when you change notes. No audio leaves your device.
      </p>
    </div>
  );
}
