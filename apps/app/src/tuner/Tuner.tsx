import { useEffect, useRef, useState } from "react";
import { gatedDestination, subscribeSilent } from "../audio/silentGate.ts";
import { usePitch } from "../pitch/usePitch.ts";
import { nextDisplayReading } from "./steady.ts";
import { intervalLabel, pureInterval } from "./interval.ts";
import { droneLeak } from "./leak.ts";
import type { NoteReading } from "../pitch/notes.ts";
import { hzFromMidi, NOTE_NAMES } from "../pitch/notes.ts";
import { A4_OPTIONS, useA4 } from "../state/useA4.ts";
import { Select } from "../ui/Select.tsx";

/** In-tune within ±5 cents (green), close within ±15 (amber), else off (red). */
function centsClass(cents: number): string {
  const a = Math.abs(cents);
  if (a <= 5) return "in-tune";
  if (a <= 15) return "near-tune";
  return "off-tune";
}

const OCTAVES = [2, 3, 4, 5, 6];

/**
 * Pitch-pipe / tone generator: a sustained reference tone for any note, gated
 * by a soft gain envelope so start/stop don't click. Kept here because the
 * Tuner owns the "play a reference, match it by ear" workflow.
 */
function useTone(a4: number) {
  const ctxRef = useRef<AudioContext | null>(null);
  const oscRef = useRef<OscillatorNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  const [playing, setPlaying] = useState(false);

  const stop = () => {
    const ctx = ctxRef.current;
    const osc = oscRef.current;
    const gain = gainRef.current;
    if (ctx && osc && gain) {
      const now = ctx.currentTime;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(gain.gain.value, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);
      osc.stop(now + 0.06);
    }
    oscRef.current = null;
    gainRef.current = null;
    setPlaying(false);
  };

  const play = async (hz: number) => {
    let ctx = ctxRef.current;
    if (!ctx) {
      ctx = new AudioContext();
      ctxRef.current = ctx;
    }
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        /* tone still starts once resumed */
      }
    }
    if (oscRef.current) stop();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "triangle";
    osc.frequency.value = hz;
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.18, now + 0.03);
    osc.connect(gain).connect(gatedDestination(ctx));
    osc.start(now);
    oscRef.current = osc;
    gainRef.current = gain;
    setPlaying(true);
  };

  useEffect(
    () => () => {
      void ctxRef.current?.close();
    },
    [],
  );

  // Keep `a4` referenced so the hook re-reads it (the caller recomputes hz).
  void a4;
  return { playing, play, stop };
}

function TuneView({ onStarted }: { onStarted?: () => void }) {
  const { status, reading, clarity, a4, setA4, error, start, stop } = usePitch();
  const running = status === "running";

  // Report a genuine start (mic listening) so a practice "Tune up" step checks
  // itself off — but only once the player actually taps Start, not on open.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (running) onStartedRef.current?.();
  }, [running]);

  // Hold the displayed reading steady through sub-threshold jitter (deadband).
  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  const cents = shown ? Math.round(shown.cents) : 0;
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));
  const tuneClass = shown ? centsClass(cents) : "";
  // Flat (cents < 0) → raise the pitch; sharp (cents > 0) → lower it.
  const direction = !shown || Math.abs(cents) <= 5 ? "ok" : cents < 0 ? "flat" : "sharp";

  return (
    <div className="panel">
      <div className="row">
        <strong>Tuner</strong>
        <button className="primary" onClick={running ? stop : () => void start()}>
          {running ? "Stop" : status === "requesting" ? "Starting…" : "Start"}
        </button>
      </div>

      {/* Flat / in-tune / sharp LED row. */}
      <div className="tuner-leds" aria-hidden="true">
        <span className={["led", "led-flat", direction === "flat" ? "on" : ""].join(" ")}>♭</span>
        <span className={["led", "led-ok", direction === "ok" && shown ? "on" : ""].join(" ")}>●</span>
        <span className={["led", "led-sharp", direction === "sharp" ? "on" : ""].join(" ")}>♯</span>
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
        {shown && <div className={`needle-mark ${tuneClass}`} style={{ left: `${needlePct}%` }} />}
      </div>
      <div className="needle-scale mono">
        <span>-50</span>
        <span>0</span>
        <span>+50</span>
      </div>

      {/* Signal strength (clarity of the detected pitch). */}
      <div className="tuner-signal" aria-label="Signal strength">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(clarity * 100)}%` }} />
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <span className="hint">
          {shown
            ? `${shown.hz.toFixed(1)} Hz · ${
                direction === "ok" ? "in tune" : direction === "flat" ? "tune up ♯" : "tune down ♭"
              }`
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
        clarity-gated, then median + adaptive (One-Euro) smoothing. No audio leaves your device.
      </p>
    </div>
  );
}

function ToneView({ onStarted }: { onStarted?: () => void }) {
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  const [noteIdx, setNoteIdx] = useState(9); // A
  const [octave, setOctave] = useState(4);
  const { playing, play, stop } = useTone(a4);

  // The tone output is gated by the ring/silent switch (audio/silentGate.ts), so on
  // silent it is muted — note that so the silence reads as intentional. Subscribing to
  // the gate keeps it live, so the note appears/disappears the moment the switch flips.
  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);

  // Sounding a reference tone is a real use of the tuner — count it as starting.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (playing) onStartedRef.current?.();
  }, [playing]);

  const midi = (octave + 1) * 12 + noteIdx;
  const hz = hzFromMidi(midi, a4);

  // Retune a held tone when the note/octave/A4 changes.
  useEffect(() => {
    if (playing) void play(hz);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hz]);

  return (
    <div className="panel">
      <div className="row">
        <strong>Reference tone</strong>
        <button
          className="primary"
          onClick={playing ? stop : () => void play(hz)}
        >
          {playing ? "Stop" : "Play"}
        </button>
      </div>

      {onSilent && (
        <p
          className="hint"
          style={{
            marginTop: 8,
            padding: "6px 10px",
            borderRadius: 8,
            background: "var(--md-surface-container-high)",
          }}
        >
          🔇 Your phone is on silent, so the reference tone is muted — flip the ring/silent switch
          off to hear it.
        </p>
      )}

      <div className={`tuner-note ${playing ? "in-tune" : ""}`}>
        <span className="tuner-name">
          {NOTE_NAMES[noteIdx]}
          <sub>{octave}</sub>
        </span>
        <span className="tuner-cents mono">{hz.toFixed(1)} Hz</span>
      </div>

      <div className="tone-keys" role="group" aria-label="Note">
        {NOTE_NAMES.map((n, i) => (
          <button
            key={n}
            type="button"
            className={[
              "tone-key",
              n.includes("#") ? "sharp" : "",
              i === noteIdx ? "on" : "",
            ].join(" ")}
            onClick={() => setNoteIdx(i)}
          >
            {n}
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <label className="a-ref">
          Octave
          <Select
            value={String(octave)}
            onChange={(v) => setOctave(Number(v))}
            options={OCTAVES.map((o) => ({ value: String(o), label: String(o) }))}
          />
        </label>
        <label className="a-ref">
          A4
          <Select
            value={a4}
            onChange={(v) => setA4(Number(v))}
            options={A4_OPTIONS.map((h) => ({ value: String(h), label: `${h} Hz` }))}
          />
        </label>
      </div>

      <p className="hint">
        Sounds a steady reference pitch (a pitch pipe). Pick a note and octave to match by ear, or
        sound it alongside your instrument and listen for the beats to slow as you close in.
      </p>
    </div>
  );
}

/**
 * Drone practice: the pitch pipe sustains a reference WHILE the mic listens, and
 * the meter judges the interval you play against it in JUST intonation — the
 * beat-free target your ear tunes double stops to — rather than each note against
 * equal temperament in isolation. (An in-tune just major third reads ~14¢ under
 * the ET needle; here it reads 0.)
 */
function DroneView({ onStarted }: { onStarted?: () => void }) {
  // AEC on: the drone is our own speaker output — same rationale as the bow
  // check's opt-in. (It helps below ~C#5; the leak guard below covers the rest.)
  const { status, reading, clarity, a4, error, start, stop } = usePitch({
    echoCancellation: true,
  });
  const running = status === "running";
  const [noteIdx, setNoteIdx] = useState(9); // A
  const [octave, setOctave] = useState(3); // below the melody, like an open-string drone
  const { playing, play, stop: stopTone } = useTone(a4);

  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);

  // Practicing against the drone is a real use of the tuner.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (running || playing) onStartedRef.current?.();
  }, [running, playing]);

  const midi = (octave + 1) * 12 + noteIdx;
  const droneHz = hzFromMidi(midi, a4);
  // Retune a held drone when the note/octave/A4 changes.
  useEffect(() => {
    if (playing) void play(droneHz);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droneHz]);

  // Recent raw readings, for recognizing the drone's own leak (see tuner/leak.ts).
  const leakBuf = useRef<number[]>([]);
  useEffect(() => {
    if (!playing) {
      leakBuf.current = [];
      return;
    }
    if (reading) {
      leakBuf.current.push(reading.hz);
      if (leakBuf.current.length > 24) leakBuf.current.shift();
    }
  }, [reading, playing]);
  useEffect(() => {
    leakBuf.current = [];
  }, [droneHz]);

  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  const leak = playing && droneLeak(leakBuf.current, droneHz);
  const iv = shown && !leak ? pureInterval(droneHz, shown.hz) : null;
  const cents = iv ? Math.round(iv.cents) : 0;
  const tuneClass = iv ? centsClass(cents) : "";
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));

  return (
    <div className="panel">
      <div className="row">
        <strong>Drone</strong>
        <span style={{ display: "flex", gap: 8 }}>
          <button className="primary" onClick={playing ? stopTone : () => void play(droneHz)}>
            {playing ? "Stop drone" : "Play drone"}
          </button>
          <button className="primary" onClick={running ? stop : () => void start()}>
            {running ? "Stop mic" : status === "requesting" ? "Starting…" : "Start mic"}
          </button>
        </span>
      </div>

      {onSilent && (
        <p
          className="hint"
          style={{
            marginTop: 8,
            padding: "6px 10px",
            borderRadius: 8,
            background: "var(--md-surface-container-high)",
          }}
        >
          🔇 Your phone is on silent, so the drone is muted — flip the ring/silent switch off to
          hear it.
        </p>
      )}

      <div className={`tuner-note ${tuneClass}`}>
        {iv && shown ? (
          <>
            <span className="tuner-name" style={{ fontSize: "1.6rem" }}>
              {intervalLabel(iv)}
            </span>
            <span className="tuner-cents mono">
              {cents > 0 ? "+" : ""}
              {cents}¢ vs pure
            </span>
          </>
        ) : (
          <span className="tuner-name muted-note">{leak ? "drone only" : "—"}</span>
        )}
      </div>
      {leak && (
        <p className="hint" role="status" style={{ margin: "4px 0" }}>
          The mic is hearing the drone itself — play over it, turn the volume down a notch, or use
          headphones.
        </p>
      )}

      <div className="needle">
        <div className="needle-center" />
        {iv && <div className={`needle-mark ${tuneClass}`} style={{ left: `${needlePct}%` }} />}
      </div>
      <div className="needle-scale mono">
        <span>narrow</span>
        <span>pure</span>
        <span>wide</span>
      </div>

      <div className="tuner-signal" aria-label="Signal strength">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(clarity * 100)}%` }} />
      </div>

      <div className="tone-keys" role="group" aria-label="Drone note">
        {NOTE_NAMES.map((n, i) => (
          <button
            key={n}
            type="button"
            className={["tone-key", n.includes("#") ? "sharp" : "", i === noteIdx ? "on" : ""].join(
              " ",
            )}
            onClick={() => setNoteIdx(i)}
          >
            {n}
          </button>
        ))}
      </div>

      <div className="row" style={{ marginTop: 16 }}>
        <label className="a-ref">
          Octave
          <Select
            value={String(octave)}
            onChange={(v) => setOctave(Number(v))}
            options={OCTAVES.map((o) => ({ value: String(o), label: String(o) }))}
          />
        </label>
        <span className="hint" style={{ margin: 0 }}>
          {NOTE_NAMES[noteIdx]}
          {octave} drone · {droneHz.toFixed(1)} Hz
        </span>
      </div>

      {error && <p className="status-bad mono">{error}</p>}

      <p className="hint">
        Play against the sustained drone and tune the interval until it stops beating — the meter
        shows your distance from the pure (just) interval, not equal temperament. Headphones give
        the cleanest reading; without them, play louder than the drone.
      </p>
    </div>
  );
}

export function Tuner({ onStarted }: { onStarted?: () => void }) {
  const [mode, setMode] = useState<"tune" | "tone" | "drone">("tune");
  return (
    <>
      <div className="segmented" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={["segment", mode === "tune" ? "segment-active" : ""].join(" ")}
          onClick={() => setMode("tune")}
        >
          Tune
        </button>
        <button
          type="button"
          className={["segment", mode === "tone" ? "segment-active" : ""].join(" ")}
          onClick={() => setMode("tone")}
        >
          Tone
        </button>
        <button
          type="button"
          className={["segment", mode === "drone" ? "segment-active" : ""].join(" ")}
          onClick={() => setMode("drone")}
        >
          Drone
        </button>
      </div>
      {mode === "tune" ? (
        <TuneView onStarted={onStarted} />
      ) : mode === "tone" ? (
        <ToneView onStarted={onStarted} />
      ) : (
        <DroneView onStarted={onStarted} />
      )}
    </>
  );
}
