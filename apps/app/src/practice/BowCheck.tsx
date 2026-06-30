import { useEffect, useRef, useState } from "react";
import { isSilentMode } from "../audio/silentMode.ts";
import { usePitch } from "../pitch/usePitch.ts";
import { Select } from "../ui/Select.tsx";
import { resizeAccents, useMetronome, type Level } from "../metronome/useMetronome.ts";

/**
 * Open-strings / bow-control warm-up — graded on-device, no server.
 *
 * Bow control is purely about HOW the bow is drawn, not WHICH note sounds — the
 * open string fixes the pitch, and pitch accuracy has no bearing on bow quality,
 * so it is deliberately NOT part of the score. We grade two things off the raw
 * per-frame detector stream (`onFrame`, which — unlike the gated reading — keeps
 * the scratchy low-clarity frames that ARE the bad bowing):
 *   • cleanliness — the clarity (periodicity ≈ harmonic-to-noise) of the tone.
 *     A controlled bow gives a clean, periodic tone (high clarity); scratch,
 *     surface noise and crushed sound drop it (down to ~0 on a hard crunch).
 *   • evenness — how STEADY that clarity stays across the stroke. A smooth, even
 *     bow holds a constant tone; scratches, bumps at the bow change, swells and
 *     dropouts show up as variance.
 * The two combine MULTIPLICATIVELY, so a stroke can't coast on one good trait
 * while the other is rough. A deliberately scratchy bow craters the score (the
 * raw scratch frames pull cleanliness and evenness down together) while a clean,
 * even bow reaches the 90s.
 *
 * The constants below are calibrated against the real pitch engine run over an
 * actual violin recording (apps/server/samples/minuet.wav): clean sustained
 * bowing sits at mean clarity ~0.96-0.98 with a frame-to-frame clarity sd ~0.03-
 * 0.07. An earlier cut also graded loudness steadiness, but real bowing's rms
 * swings wildly (coefficient of variation 0.3-0.76 just from normal bow changes),
 * so that term punished good playing and was dropped.
 *
 * A built-in metronome (same engine as the Metronome panel) runs alongside, so
 * the player can pace long down/up bows to a click while watching their control.
 */

const WINDOW = 160; // ~frames kept for the rolling read (a few seconds at ~50fps)
// Tone cleanliness ramp over the rolling MEAN clarity. Clean bowing measures ~0.96+
// (so it saturates to full marks); a scratchy bow mixes in low-clarity and aperiodic
// (clarity≈0) frames that drag the mean toward the floor, where tone hits 0.
const CLARITY_FLOOR = 0.7;
const CLARITY_CLEAN = 0.96;
// Frame-to-frame clarity spread (sd) that zeroes the evenness factor. Real clean
// bowing runs ~0.03-0.07, so the span is wide enough that good playing still reads
// as even; a scratchy bow (sd ~0.16+) drops it hard.
const EVENNESS_SPAN = 0.25;
// Below this rms the bow isn't really sounding the string (silence / between-stroke
// gap), so the frame is ignored rather than graded — we don't penalise the rests.
const BOW_RMS_MIN = 0.01;
// With AEC on, the echo canceller spends its first seconds ADAPTING its filter to
// the speaker→mic path; until it converges the mic is suppressed/distorted and
// clarity reads artificially low, which (with the ~3s rolling window) shows as the
// score ramping up from ~30. So when AEC is on we discard frames for this long
// before grading begins — the metronome still clicks through it so AEC adapts to
// the real signal. Zero when AEC is off (the raw capture is clean from frame one).
const AEC_WARMUP_MS = 3000;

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
}

function score(samples: Sample[]): { bow: number; tone: number; evenness: number } | null {
  if (samples.length < 12) return null;
  const cl = samples.map((s) => s.clarity);
  const mean = cl.reduce((a, b) => a + b, 0) / cl.length;
  const sd = Math.sqrt(cl.reduce((a, b) => a + (b - mean) ** 2, 0) / cl.length);

  const tone = clamp01((mean - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR)); // cleanliness
  const evenness = clamp01(1 - sd / EVENNESS_SPAN); // steadiness of the tone
  // Multiplicative: cleanliness leads, but a wobbly, scratchy tone pulls it down
  // hard — neither trait can carry a rough stroke. Pitch is intentionally absent:
  // it doesn't reflect bow control on an open string.
  const bow = Math.round(100 * tone * (0.4 + 0.6 * evenness));
  return { bow, tone, evenness };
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
  // EXPERIMENT: try the browser/OS echo canceller so the metronome click the phone
  // plays through its own speaker doesn't bleed into the mic and tank the clarity
  // score. Read at mic open, so it only applies on the next Start (the checkbox is
  // locked while running). On by default here so the test exercises it immediately;
  // flip it off to A/B the same bow with AEC vs the raw (current) capture.
  const [echoCancel, setEchoCancel] = useState(true);
  // performance.now() before which frames are dropped (AEC convergence — see
  // AEC_WARMUP_MS). `warming` drives the on-screen "Warming up…" hint.
  const gradeFromRef = useRef(0);
  const [warming, setWarming] = useState(false);

  // Built-in metronome to pace the bows.
  const [bpm, setBpm] = useState(60);
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [accents, setAccents] = useState<Level[]>(() => resizeAccents([], 4));
  const metro = useMetronome({ bpm, beatsPerBar, subdivision, sound: "click", accents });

  const { status, reading, error, start, stop } = usePitch({
    // EXPERIMENT (bow control only): let AEC try to subtract the metronome click.
    echoCancellation: echoCancel,
    // Grade off the RAW frame stream, not the gated reading: a scratch drops
    // clarity below the display gate, and onReading would silently drop exactly
    // those frames — so the score must come from onFrame to see the bad bowing.
    onFrame: ({ clarity, rms }) => {
      // Live meter shows raw clarity while bowing, so it dives on a scratch.
      setLiveClarity(rms >= BOW_RMS_MIN ? clarity : 0);
      if (rms < BOW_RMS_MIN) return; // ignore silence / between-stroke gaps
      // Drop frames while AEC is still converging — they'd drag the score down.
      if (performance.now() < gradeFromRef.current) return;
      const buf = samplesRef.current;
      buf.push({ clarity });
      if (buf.length > WINDOW) buf.shift();
    },
  });
  const running = status === "running";

  // The click records alongside the mic, so it stays on the app's `.playAndRecord`
  // session and sounds out loud even when the phone is on silent (by design — see
  // metronome/audioSession.ts). Warn the player so it does not startle them.
  // Re-checked on open and on each Start tap (iOS exposes no event for the switch).
  const [onSilent, setOnSilent] = useState(false);
  const refreshSilent = () => void isSilentMode().then(setOnSilent);
  useEffect(() => {
    refreshSilent();
  }, []);

  // Report a genuine start so a practice "warm-up" step checks itself off — only
  // once the player taps Start (mic + metronome running), never just on open.
  const onStartedRef = useRef(onStarted);
  onStartedRef.current = onStarted;
  useEffect(() => {
    if (running) onStartedRef.current?.();
  }, [running]);

  // Recompute the rolling score a few times a second while bowing. Also clears the
  // AEC warm-up flag once its window has elapsed (frames start being graded then).
  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => {
      if (warming && performance.now() >= gradeFromRef.current) setWarming(false);
      setMetrics(score(samplesRef.current));
    }, 200);
    return () => window.clearInterval(id);
  }, [running, warming]);

  const begin = () => {
    refreshSilent();
    samplesRef.current = [];
    setMetrics(null);
    // Hold grading through the AEC convergence window (none when AEC is off).
    gradeFromRef.current = performance.now() + (echoCancel ? AEC_WARMUP_MS : 0);
    setWarming(echoCancel);
    void start();
    void metro.start();
  };
  const end = () => {
    stop();
    metro.stop();
    setLiveClarity(0);
    setWarming(false);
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
          🔊 Your phone is on silent, but the metronome click still plays out loud — flip the
          ring/silent switch off so it does not catch you off guard.
        </p>
      )}

      <p className="hint">
        Bow long, even open strings (G, D, A, E) to the click. Aim for a clean, steady tone — keep
        the meter high and still. Scored purely on bowing — how clean your tone is and how even it
        stays. Pitch is not graded here.
      </p>

      {/* EXPERIMENT: A/B the echo canceller (does it remove the metronome bleed?). */}
      <label className="hint bow-echo-toggle">
        <input
          type="checkbox"
          checked={echoCancel}
          disabled={running}
          onChange={(e) => setEchoCancel(e.target.checked)}
        />{" "}
        Cancel metronome echo (AEC){running ? " — stop to change" : ""}
      </label>

      <div className={`bow-score ${v?.cls ?? ""}`}>
        <span className="bow-score-num mono">{metrics ? metrics.bow : "—"}</span>
        <span className="bow-score-unit">/ 100 bow control</span>
      </div>

      {warming && <p className="hint">Warming up the echo canceller… keep bowing.</p>}

      {/* Live tone meter (clarity, tone-mapped) — keep it high and steady. */}
      <div className="tuner-signal" aria-label="Tone cleanliness">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(toneFill * 100)}%` }} />
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <span className="hint">
          {running
            ? reading
              ? `${reading.name}${reading.octave} · cleanliness ${Math.round(
                  (metrics?.tone ?? 0) * 100,
                )}% · evenness ${Math.round((metrics?.evenness ?? 0) * 100)}%`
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
