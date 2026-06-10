import { useMicRms } from "../audio/useMicRms.ts";

/**
 * Phase 0 verification surface: start the mic, see live RMS move. Proves the
 * real-time audio path works on this target before Phase 2 builds the tuner on it.
 */
export function MicTest() {
  const { status, rms, error, start, stop } = useMicRms();
  const running = status === "running";
  // Map RMS (~0..0.3 typical speech/instrument) to a 0..100% bar.
  const pct = Math.min(100, Math.round(rms * 400));

  return (
    <div className="panel">
      <div className="row">
        <strong>Microphone → AudioWorklet → RMS</strong>
        <button
          className="primary"
          onClick={running ? stop : start}
          disabled={status === "requesting"}
        >
          {running ? "Stop" : status === "requesting" ? "Requesting…" : "Start mic"}
        </button>
      </div>

      <div className="meter" aria-label="input level">
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="row">
        <span className="hint">
          Status:{" "}
          <span className={status === "error" ? "status-bad" : "status-ok"}>{status}</span>
        </span>
        <span className="mono">RMS {rms.toFixed(4)}</span>
      </div>

      {error && <p className="status-bad mono">{error}</p>}

      <p className="hint">
        Play or hum into the mic and the bar should react in real time. This validates
        getUserMedia + AudioContext + AudioWorklet end-to-end — the same plumbing the
        tuner, practice tools, and live scoring will reuse.
      </p>
    </div>
  );
}
