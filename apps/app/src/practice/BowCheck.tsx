import { useEffect, useRef, useState } from "react";
import { usePitch } from "../pitch/usePitch.ts";
import { Select } from "../ui/Select.tsx";
import { resizeAccents, useMetronome, type Level } from "../metronome/useMetronome.ts";

/**
 * Open-strings / bow-control warm-up — graded on-device, no server.
 *
 * Bow control is purely about HOW the bow is drawn, not WHICH note sounds — the
 * open string fixes the pitch, and pitch accuracy has no bearing on bow quality,
 * so it is deliberately NOT part of the score. We grade three things off the raw
 * per-frame detector stream (`onFrame`, which — unlike the gated reading — keeps
 * the scratchy low-clarity frames that ARE the bad bowing):
 *   • cleanliness — the clarity (periodicity ≈ harmonic-to-noise) of the tone.
 *     A controlled bow gives a clean, periodic tone (high clarity); scratch,
 *     surface noise and crushed sound drop it (down to ~0 on a hard crunch).
 *   • evenness — how STEADY that clarity stays across the stroke. A smooth, even
 *     bow holds a constant tone; scratches, bumps at the bow change, swells and
 *     dropouts show up as variance.
 *   • dynamic steadiness — how constant the LOUDNESS stays (rms). A jerky bow,
 *     uneven speed/pressure or a clunky bow change makes the volume lurch; a
 *     steady draw holds it level. This replaces the old pitch-wobble term.
 * The three combine MULTIPLICATIVELY, so a stroke can't coast on one good trait
 * while another is rough — every part of the bow has to behave. A deliberately
 * scratchy bow now craters the score (the raw scratch frames pull cleanliness
 * and evenness down together) instead of coasting on its clean moments.
 *
 * A built-in metronome (same engine as the Metronome panel) runs alongside, so
 * the player can pace long down/up bows to a click while watching their control.
 */

const WINDOW = 160; // ~frames kept for the rolling read (a few seconds at ~50fps)
// Tone cleanliness ramp over the rolling MEAN clarity. A controlled bow sits near
// "clean"; a scratchy bow mixes in low-clarity and aperiodic (clarity≈0) frames
// that drag the mean toward the floor. The floor is well below the gate (0.9) so
// the now-visible scratch frames actually move the score instead of being clipped.
const CLARITY_FLOOR = 0.6;
const CLARITY_CLEAN = 0.96;
// Frame-to-frame clarity spread (sd) that zeroes the evenness factor.
const EVENNESS_SPAN = 0.12;
// Loudness wobble — coefficient of variation (sd/mean) of rms — that zeroes the
// dynamic-steadiness factor. Dynamics naturally vary, so this is forgiving.
const DYNAMICS_SPAN = 0.6;
// Below this rms the bow isn't really sounding the string (silence / between-stroke
// gap), so the frame is ignored rather than graded — we don't penalise the rests.
const BOW_RMS_MIN = 0.01;

const MIN_BPM = 30;
const MAX_BPM = 300;
const BEATS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const SUBDIVISIONS = [
  { value: "1", label: "Quarter" },
  { value: "2", label: "Eighths" },
  { value: "3", label: "Triplet" },
  { value: "4", label: "Sixteenths" },
];

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const clampBpm = (n: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(n)));

interface Sample {
  clarity: number;
  rms: number;
}

const stats = (xs: number[]) => {
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);
  return { mean, sd };
};

function score(
  samples: Sample[],
): { bow: number; tone: number; evenness: number; dynamics: number } | null {
  if (samples.length < 12) return null;
  const cl = stats(samples.map((s) => s.clarity));
  const rm = stats(samples.map((s) => s.rms));
  // Loudness wobble as a coefficient of variation, so it's level-independent
  // (a quiet-but-steady bow shouldn't read as jerky).
  const rmsCv = rm.mean > 0 ? rm.sd / rm.mean : 1;

  const tone = clamp01((cl.mean - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR)); // cleanliness
  const evenness = clamp01(1 - cl.sd / EVENNESS_SPAN); // steadiness of the tone
  const dynamics = clamp01(1 - rmsCv / DYNAMICS_SPAN); // steadiness of the loudness
  // Multiplicative: cleanliness leads, but a wobbly tone or a lurching loudness
  // each pull the score down hard — no single good trait can carry a rough stroke.
  // Pitch is intentionally absent: it doesn't reflect bow control on an open string.
  const bow = Math.round(100 * tone * (0.45 + 0.55 * evenness) * (0.7 + 0.3 * dynamics));
  return { bow, tone, evenness, dynamics };
}

function verdict(bow: number): { label: string; cls: string } {
  if (bow >= 80) return { label: "Smooth, even bow — lovely tone", cls: "in-tune" };
  if (bow >= 55) return { label: "Decent — keep the pressure and speed steady", cls: "near-tune" };
  return { label: "Uneven or scratchy — slow down, even out the stroke", cls: "off-tune" };
}

export function BowCheck({ onStarted }: { onStarted?: () => void }) {
  const samplesRef = useRef<Sample[]>([]);
  const [metrics, setMetrics] = useState<ReturnType<typeof score>>(null);
  const [liveClarity, setLiveClarity] = useState(0);

  // Built-in metronome to pace the bows.
  const [bpm, setBpm] = useState(60);
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [accents, setAccents] = useState<Level[]>(() => resizeAccents([], 4));
  const metro = useMetronome({ bpm, beatsPerBar, subdivision, sound: "click", accents });

  const { status, reading, error, start, stop } = usePitch({
    // Grade off the RAW frame stream, not the gated reading: a scratch drops
    // clarity below the display gate, and onReading would silently drop exactly
    // those frames — so the score must come from onFrame to see the bad bowing.
    onFrame: ({ clarity, rms }) => {
      // Live meter shows raw clarity while bowing, so it dives on a scratch.
      setLiveClarity(rms >= BOW_RMS_MIN ? clarity : 0);
      if (rms < BOW_RMS_MIN) return; // ignore silence / between-stroke gaps
      const buf = samplesRef.current;
      buf.push({ clarity, rms });
      if (buf.length > WINDOW) buf.shift();
    },
  });
  const running = status === "running";

  // Report a genuine start so a practice "warm-up" step checks itself off — only
  // once the player taps Start (mic + metronome running), never just on open.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (running) onStartedRef.current?.();
  }, [running]);

  // Recompute the rolling score a few times a second while bowing.
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setMetrics(score(samplesRef.current)), 200);
    return () => window.clearInterval(id);
  }, [running]);

  const begin = () => {
    samplesRef.current = [];
    setMetrics(null);
    void start();
    void metro.start();
  };
  const end = () => {
    stop();
    metro.stop();
    setLiveClarity(0);
  };

  const changeBeats = (n: number) => {
    setBeatsPerBar(n);
    setAccents((prev) => resizeAccents(prev, n));
  };
  const cycleAccent = (i: number) =>
    setAccents((prev) => {
      const next = [...prev];
      next[i] = (((next[i] ?? 1) + 2) % 3) as Level; // 2→1→0→2
      return next;
    });

  const v = metrics ? verdict(metrics.bow) : null;
  // Show the meter through the same tone ramp the score uses, so it reads honest.
  const toneFill = clamp01((liveClarity - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR));

  return (
    <div className="panel bowcheck">
      <div className="row">
        <strong>Open strings &amp; bow control</strong>
        <button className="primary" onClick={running ? end : begin}>
          {running ? "Stop" : status === "requesting" ? "Starting…" : "Start"}
        </button>
      </div>

      <p className="hint">
        Bow long, even open strings (G, D, A, E) to the click. Aim for a clean, steady tone — keep
        the meter high and still. Scored purely on bowing — tone cleanliness, how even your bow
        stays, and how steady the volume is. Pitch is not graded here.
      </p>

      <div className={`bow-score ${v?.cls ?? ""}`}>
        <span className="bow-score-num mono">{metrics ? metrics.bow : "—"}</span>
        <span className="bow-score-unit">/ 100 bow control</span>
      </div>

      {/* Live tone meter (clarity, tone-mapped) — keep it high and steady. */}
      <div className="tuner-signal" aria-label="Tone cleanliness">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(toneFill * 100)}%` }} />
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <span className="hint">
          {running
            ? reading
              ? `${reading.name}${reading.octave} · tone ${Math.round(
                  (metrics?.tone ?? 0) * 100,
                )}% · evenness ${Math.round(
                  (metrics?.evenness ?? 0) * 100,
                )}% · dynamics ${Math.round((metrics?.dynamics ?? 0) * 100)}%`
              : "Bow a string…"
            : "Tap Start and bow a long open string."}
        </span>
      </div>

      {v && <p className={`bow-verdict ${v.cls}`}>{v.label}</p>}
      {error && <p className="status-bad mono">{error}</p>}

      {/* Pacing metronome — same engine as the Metronome panel. */}
      <div className="bow-metro">
        <div className="metro-dots" role="group" aria-label="Beat">
          {accents.map((lvl, i) => (
            <button
              key={i}
              type="button"
              className={[
                "metro-dot",
                lvl === 2 ? "accent" : lvl === 0 ? "mute" : "normal",
                metro.beat === i ? "on" : "",
              ].join(" ")}
              aria-label={`Beat ${i + 1}`}
              onClick={() => cycleAccent(i)}
            />
          ))}
        </div>

        <div className="metro-bpm">
          <button
            className="tonal metro-step"
            onClick={() => setBpm((x) => clampBpm(x - 1))}
            aria-label="Slower"
          >
            −
          </button>
          <div className="metro-readout">
            <span className="metro-num mono">{bpm}</span>
            <span className="metro-unit">BPM</span>
          </div>
          <button
            className="tonal metro-step"
            onClick={() => setBpm((x) => clampBpm(x + 1))}
            aria-label="Faster"
          >
            +
          </button>
        </div>

        <input
          className="metro-slider"
          type="range"
          min={MIN_BPM}
          max={MAX_BPM}
          value={bpm}
          onChange={(e) => setBpm(Number(e.target.value))}
          aria-label="Tempo"
        />

        <div className="metro-grid">
          <label className="a-ref">
            Beats
            <Select
              value={String(beatsPerBar)}
              onChange={(val) => changeBeats(Number(val))}
              options={BEATS_OPTIONS.map((b) => ({ value: String(b), label: String(b) }))}
            />
          </label>
          <label className="a-ref">
            Subdivide
            <Select
              value={String(subdivision)}
              onChange={(val) => setSubdivision(Number(val))}
              options={SUBDIVISIONS}
            />
          </label>
        </div>
      </div>
    </div>
  );
}
