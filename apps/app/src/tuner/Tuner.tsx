import { useEffect, useRef, useState, type CSSProperties } from "react";
import { setAppTone } from "../audio/playingSignal.ts";
import { gatedDestination, subscribeSilent } from "../audio/silentGate.ts";
import { usePitch } from "../pitch/usePitch.ts";
import { MuteIcon } from "../ui/icons.tsx";
import { nextDisplayReading } from "./steady.ts";
import { intervalLabel, pureInterval } from "./interval.ts";
import { droneOnly, DroneFloor, type LeakFrame } from "./leak.ts";
import { setStudioReferenceTone } from "../state/studioListener.ts";
import type { NoteReading } from "../pitch/notes.ts";
import { hzFromMidi, NOTE_NAMES } from "../pitch/notes.ts";
import { A4_OPTIONS, useA4 } from "../state/useA4.ts";
import {
  instrumentSpec,
  STRING_INSTRUMENTS,
  useInstrument,
  type InstrumentId,
  type StringInstrument,
} from "../state/useInstrument.ts";
import { Select } from "../ui/Select.tsx";
import { GuidedTune } from "./GuidedTune.tsx";
import { tuningTarget } from "./guide.ts";
import { defaultLayout, useTunerLayout } from "./useTunerLayout.ts";
import { useFoundation } from "../practice/useFoundation.ts";
import { useTf } from "../i18n.ts";

/** In-tune within ±5 cents (green), close within ±15 (amber), else off (red). */
function centsClass(cents: number): string {
  const a = Math.abs(cents);
  if (a <= 5) return "in-tune";
  if (a <= 15) return "near-tune";
  return "off-tune";
}

// Octave 1 is reachable so a double bass (open strings E1/A1) isn't cut off.
const OCTAVES = [1, 2, 3, 4, 5, 6];

/** The instrument's tuning A — every section tunes from an A, on its own
 *  string's octave (violin/viola A4, cello A3, bass A1). Falls back to the top
 *  string if a future tuning has no A. */
function tuningMidi(instrument: StringInstrument): number {
  const a = instrument.strings.find((s) => s.midi % 12 === 9);
  return (a ?? instrument.strings[instrument.strings.length - 1]).midi;
}

/**
 * The player's open strings as one-tap chips — the register jump from a violin
 * E5 to a double bass E1 is too far to dial in note-by-note. With `onPick` the
 * chips select that string's pitch; without it they're a passive readout that
 * highlights the string being played (`activeMidi`).
 */
function OpenStrings({
  onPick,
  activeMidi,
}: {
  onPick?: (midi: number) => void;
  activeMidi?: number | null;
}) {
  const tf = useTf();
  const instrument = useInstrument((s) => s.instrument);
  return (
    <div
      role={onPick ? "group" : undefined}
      aria-label={tf("{instrument} open strings", { instrument: instrument.name })}
      style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginTop: 10 }}
    >
      <span className="hint" style={{ margin: 0 }}>
        {instrument.name}
      </span>
      {instrument.strings.map((s) =>
        onPick ? (
          <button
            key={s.midi}
            type="button"
            className={["chip", s.midi === activeMidi ? "chip-active" : ""].join(" ")}
            aria-pressed={s.midi === activeMidi}
            onClick={() => onPick(s.midi)}
          >
            {s.name}
          </button>
        ) : (
          <span
            key={s.midi}
            className={["chip", s.midi === activeMidi ? "chip-active" : ""].join(" ")}
          >
            {s.name}
          </span>
        ),
      )}
    </div>
  );
}

/**
 * Pitch-pipe / tone generator: a sustained reference tone for any note, gated
 * by a soft gain envelope so start/stop don't click. Kept here because the
 * Tuner owns the "play a reference, match it by ear" workflow.
 */
function useTone(a4: number) {
  const ctxRef = useRef<AudioContext | null>(null);
  const oscRef = useRef<OscillatorNode | null>(null);
  const gainRef = useRef<GainNode | null>(null);
  // The tone's own frequency, not just "on" — the Studio needs to know *which*
  // pitch is leaking into the mic so it can tell the drone from the player.
  const [toneHz, setToneHz] = useState<number | null>(null);
  const playing = toneHz != null;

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
    setToneHz(null);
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
    setToneHz(hz);
  };

  useEffect(
    () => () => {
      void ctxRef.current?.close();
    },
    [],
  );

  // While a tone plays, its sound leaks into the mic. Two things have to be told
  // to discount it, and they discount different amounts:
  //   • the passive listener ignores every frame — a dead-in-tune drone would
  //     otherwise score as flawless intonation;
  //   • the practice clock ignores only frames AT the drone's pitch, which is
  //     why it gets the frequency rather than a boolean: a drone left running in
  //     an empty room must stop billing practice, while a string being tuned
  //     against it (not yet on that pitch) must keep counting.
  // Both are no-ops unless a studio session is open.
  useEffect(() => {
    setStudioReferenceTone(playing);
    setAppTone(toneHz);
    return () => {
      setStudioReferenceTone(false);
      setAppTone(null);
    };
  }, [playing, toneHz]);

  // Keep `a4` referenced so the hook re-reads it (the caller recomputes hz).
  void a4;
  return { playing, play, stop };
}

function TuneView({ onStarted }: { onStarted?: () => void }) {
  const { status, reading, clarity, a4, setA4, error, start } = usePitch();
  const running = status === "running";

  // Listening is the whole point of this view, so the mic simply runs while
  // it's open — no Start/Stop button at all; leaving the view is the stop.
  // Safe against a quick back-out: usePitch stops on unmount and its
  // generation counter releases a mic granted after the fact.
  useEffect(() => {
    void start();
  }, [start]);

  // Report a genuine start so a practice "Tune up" step checks itself off.
  // The mic opens on its own now, so listening no longer proves intent the
  // way tapping Start did — the first note actually heard does.
  const heard = reading != null;
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (heard) onStartedRef.current?.();
  }, [heard]);

  // Guided or meter. Guessed once from what we know about the player, then
  // their own choice wins for good (see useTunerLayout).
  const instrument = useInstrument((s) => instrumentSpec(s.id));
  const setInstrument = useInstrument((s) => s.setInstrument);
  const onLadder = useFoundation((s) => s.active);
  const chosenLayout = useTunerLayout((s) => s.chosen);
  const chooseLayout = useTunerLayout((s) => s.choose);
  const fineTuners = useTunerLayout((s) => s.fineTuners);
  const setFineTuners = useTunerLayout((s) => s.setFineTuners);
  const layout = chosenLayout ?? defaultLayout({ onFoundationLadder: onLadder });
  // The string the guided view is working on. Null = follow what's being heard;
  // a tap pins it, which is what rescues an instrument too far out to guess.
  const [pinnedMidi, setPinnedMidi] = useState<number | null>(null);
  // Switching instrument invalidates the pin — a cellist's C2 is not on a
  // viola, and a stale pin would silently outrank the string being heard.
  useEffect(() => {
    setPinnedMidi(null);
  }, [instrument.id]);

  // Hold the displayed reading steady through sub-threshold jitter (deadband).
  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  const cents = shown ? Math.round(shown.cents) : 0;

  // What the guided view is tuning: a pinned tap wins, else the nearest open
  // string to what's being heard. Null when it's neither — the picture still
  // needs a string, so it falls back to the lowest and is never empty.
  const tuned = tuningTarget(shown?.midi ?? null, pinnedMidi, instrument);
  const guidedTarget = tuned ?? instrument.strings[0];
  // Cents off THAT string, which is not the same as cents off the nearest
  // semitone: a pinned A read while a very flat A sounds is still about the A.
  // Without a real target there is nothing to measure — grading a hum against
  // the fallback is how the screen names a peg the player isn't touching.
  const guidedCents =
    shown == null || tuned == null
      ? null
      : Math.round((shown.midi - tuned.midi) * 100 + shown.cents);
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));
  const tuneClass = shown ? centsClass(cents) : "";
  // Flat (cents < 0) → raise the pitch; sharp (cents > 0) → lower it.
  const direction = !shown || Math.abs(cents) <= 5 ? "ok" : cents < 0 ? "flat" : "sharp";

  return (
    <div className="panel">
      <div className="row">
        <strong>Tuner</strong>
      </div>

      {/* Which tuner: the meter, or the drawn instrument. Sub-tabs rather than
          a text link buried under each view — the switch is a first-class
          choice, and picking one is what makes it stick (useTunerLayout). */}
      <div className="segmented" role="group" aria-label="Tuner layout" style={{ margin: "10px 0 12px" }}>
        <button
          type="button"
          aria-pressed={layout === "meter"}
          className={["segment", layout === "meter" ? "segment-active" : ""].join(" ")}
          onClick={() => chooseLayout("meter")}
        >
          Meter
        </button>
        <button
          type="button"
          aria-pressed={layout === "guided"}
          className={["segment", layout === "guided" ? "segment-active" : ""].join(" ")}
          onClick={() => chooseLayout("guided")}
        >
          {instrument.name}
        </button>
      </div>

      {layout === "guided" ? (
        <>
          <GuidedTune
            instrument={instrument}
            target={guidedTarget}
            onPickString={setPinnedMidi}
            cents={guidedCents}
            listening={running}
            starting={status !== "error"}
            fineTuners={fineTuners}
            onToggleFineTuners={setFineTuners}
          />
        </>
      ) : (
        <>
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

      {/* The player's open strings, lighting up the one being tuned. */}
      <OpenStrings activeMidi={shown?.midi ?? null} />

        </>
      )}

      <div className="row" style={{ marginTop: 16 }}>
        <span className="hint">
          {shown
            ? `${shown.hz.toFixed(1)} Hz · ${
                direction === "ok" ? "in tune" : direction === "flat" ? "tune up ♯" : "tune down ♭"
              }`
            : running
              ? "Play a note…"
              : status === "error"
                ? "Mic unavailable — allow microphone access in Settings"
                : "Starting the mic…"}
        </span>
        {/* The two references this screen tunes against: the pitch standard,
            and which instrument it is. The instrument picker is the same
            app-wide setting as Settings → Instrument — the tuner is simply
            where a player is most likely to notice it is wrong, and making
            them leave to fix it is the wrong trade. */}
        <div style={refControls}>
          <label className="a-ref">
            A4
            <Select
              value={a4}
              onChange={(v) => setA4(Number(v))}
              options={A4_OPTIONS.map((hz) => ({ value: String(hz), label: `${hz} Hz` }))}
            />
          </label>
          <Select
            value={instrument.id}
            onChange={(v) => setInstrument(v as InstrumentId)}
            options={STRING_INSTRUMENTS.map((i) => ({ value: i.id, label: i.name }))}
            aria-label="Your instrument"
            title="Your instrument"
          />
        </div>
      </div>

      {error && <p className="status-bad mono">{error}</p>}
    </div>
  );
}

function ToneView({ onStarted }: { onStarted?: () => void }) {
  const a4 = useA4((s) => s.a4);
  const setA4 = useA4((s) => s.setA4);
  // Default to the player's tuning A — its register follows the instrument
  // (violin A4, cello A3, double bass A1), not a violin-only A4.
  const [noteIdx, setNoteIdx] = useState(() => tuningMidi(useInstrument.getState().instrument) % 12);
  const [octave, setOctave] = useState(
    () => Math.floor(tuningMidi(useInstrument.getState().instrument) / 12) - 1,
  );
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
          <MuteIcon size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />
          Your phone is on silent, so the reference tone is muted — flip the ring/silent switch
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

      {/* One tap per open string — no octave dialing to reach a bass E1. */}
      <OpenStrings
        activeMidi={midi}
        onPick={(m) => {
          setNoteIdx(m % 12);
          setOctave(Math.floor(m / 12) - 1);
        }}
      />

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
  // Recent RAW detector readings, for recognizing the drone's own leak (see
  // tuner/leak.ts). Fed from onFrame, BEFORE the median/One-Euro smoothing:
  // the guard's tell is the few-cents wobble of a human sustain, and the
  // smoothing behind `reading` irons exactly that wobble flat — smoothed
  // readings of a player near the drone pitch look machine-steady and would
  // false-flag as "drone only" no matter the drone volume.
  const leakBuf = useRef<LeakFrame[]>([]);
  // ...and how loud the drone alone is, which is what tells that leak from a
  // player sitting right on the unison (where pitch alone cannot).
  const floorRef = useRef(new DroneFloor());
  const playingRef = useRef(false);
  // AEC on: the drone is our own speaker output — same rationale as the bow
  // check's opt-in. (It helps below ~C#5; the leak guard below covers the rest.)
  const { reading, clarity, a4, error, start } = usePitch({
    echoCancellation: true,
    onFrame: (f) => {
      if (!playingRef.current) return;
      // Every hop trains the floor — loudness reads true whether or not the
      // detector found a pitch, and the quiet hops are the informative ones.
      floorRef.current.push(f.rms);
      if (!f.voiced) return;
      leakBuf.current.push({ hz: f.hz, rms: f.rms });
      if (leakBuf.current.length > 24) leakBuf.current.shift();
    },
  });
  // Below the melody, like an open-string drone: an octave under the player's
  // tuning A (violin → A3, cello → A2), clamped to their lowest open string so a
  // double bass lands on its E1 rather than an unplayable A0.
  const droneDefault = () => {
    const inst = useInstrument.getState().instrument;
    return Math.max(tuningMidi(inst) - 12, inst.strings[0].midi);
  };
  const [noteIdx, setNoteIdx] = useState(() => droneDefault() % 12);
  const [octave, setOctave] = useState(() => Math.floor(droneDefault() / 12) - 1);
  const { playing, play, stop: stopTone } = useTone(a4);
  playingRef.current = playing;

  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);

  // The mic half opens on its own, like the tuner — judging your interval
  // against the drone is the point of the view. The drone itself stays behind
  // its button: an unasked-for tone out of the speaker would be a surprise.
  useEffect(() => {
    void start();
  }, [start]);

  // Practicing against the drone is a real use of the tuner — but with the mic
  // auto-opening, only deliberate acts count: sounding the drone, or playing a
  // note over it.
  const heard = reading != null;
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (playing || heard) onStartedRef.current?.();
  }, [playing, heard]);

  const midi = (octave + 1) * 12 + noteIdx;
  const droneHz = hzFromMidi(midi, a4);
  // Retune a held drone when the note/octave/A4 changes.
  useEffect(() => {
    if (playing) void play(droneHz);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [droneHz]);

  // Drop stale leak evidence when the drone stops or retunes. The floor goes
  // with it: a new drone pitch is a new speaker response (a phone barely
  // reproduces a low drone at all), so the old level does not carry over.
  useEffect(() => {
    if (!playing) {
      leakBuf.current = [];
      floorRef.current.reset();
    }
  }, [playing]);
  useEffect(() => {
    leakBuf.current = [];
    floorRef.current.reset();
  }, [droneHz]);

  const shownRef = useRef<NoteReading | null>(null);
  shownRef.current = nextDisplayReading(shownRef.current, reading);
  const shown = shownRef.current;

  const leak = playing && droneOnly(leakBuf.current, droneHz, floorRef.current.get());
  const iv = shown && !leak ? pureInterval(droneHz, shown.hz) : null;
  const cents = iv ? Math.round(iv.cents) : 0;
  const tuneClass = iv ? centsClass(cents) : "";
  const needlePct = 50 + Math.max(-50, Math.min(50, cents));

  return (
    <div className="panel">
      <div className="row">
        <strong>Drone</strong>
        <button className="primary" onClick={playing ? stopTone : () => void play(droneHz)}>
          {playing ? "Stop drone" : "Play drone"}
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
          <MuteIcon size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />
          Your phone is on silent, so the drone is muted — flip the ring/silent switch off to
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

      {/* Droning against an open string is the classic use — one tap away. */}
      <OpenStrings
        activeMidi={midi}
        onPick={(m) => {
          setNoteIdx(m % 12);
          setOctave(Math.floor(m / 12) - 1);
        }}
      />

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
    </div>
  );
}

/** A4 + instrument, side by side, wrapping onto two lines on a narrow phone. */
const refControls: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "flex-end",
  flexWrap: "wrap",
  gap: 10,
};

export function Tuner({ onStarted }: { onStarted?: () => void }) {
  const [mode, setMode] = useState<"tune" | "tone" | "drone">("tune");
  return (
    <>
      {/* The chosen segment is told to the reader as well as drawn: the class is
          purely visual, and a switch whose state cannot be heard cannot be
          confirmed except by the content changing underneath. */}
      <div className="segmented" role="group" aria-label="Tuner mode" style={{ marginBottom: 14 }}>
        <button
          type="button"
          aria-pressed={mode === "tune"}
          className={["segment", mode === "tune" ? "segment-active" : ""].join(" ")}
          onClick={() => setMode("tune")}
        >
          Tune
        </button>
        <button
          type="button"
          aria-pressed={mode === "tone"}
          className={["segment", mode === "tone" ? "segment-active" : ""].join(" ")}
          onClick={() => setMode("tone")}
        >
          Tone
        </button>
        <button
          type="button"
          aria-pressed={mode === "drone"}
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
