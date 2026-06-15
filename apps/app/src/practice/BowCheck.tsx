import { useEffect, useRef, useState } from "react";
import { usePitch } from "../pitch/usePitch.ts";

/**
 * Open-strings / bow-control warm-up — graded on-device, no server.
 *
 * What makes a good open-string stroke is TONE QUALITY, not which note (the
 * string fixes the pitch). So we measure two things the detector already gives us
 * per frame:
 *   • cleanliness — the clarity (periodicity ≈ harmonic-to-noise) of the tone.
 *     A controlled bow gives a clean, periodic tone (high clarity); scratch,
 *     surface noise and crushed sound drop it.
 *   • evenness — how STEADY that clarity stays across the stroke. A smooth, even
 *     bow holds a constant tone; bumps at the bow change, swells and dropouts
 *     show up as variance.
 * A rolling window of recent frames yields a live 0–100 bow score, so the player
 * can bow long open strings and watch their control. Pitch steadiness is shown
 * too (a wavering open string means the bow is disturbing the string).
 */

const WINDOW = 160; // ~frames kept for the rolling read (a few seconds at ~50fps)
// Clarity below this reads as basically unvoiced/scratch; above ~0.97 is a clean
// sustained string tone. The score ramps between.
const CLARITY_FLOOR = 0.6;
const CLARITY_CLEAN = 0.97;
// Frame-to-frame clarity spread above this reads as an uneven/bumpy bow.
const EVENNESS_SPAN = 0.18;

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));

interface Sample {
  clarity: number;
  cents: number;
}

function score(samples: Sample[]): { bow: number; tone: number; evenness: number; centsSd: number } | null {
  if (samples.length < 12) return null;
  const cl = samples.map((s) => s.clarity);
  const mean = cl.reduce((a, b) => a + b, 0) / cl.length;
  const sd = Math.sqrt(cl.reduce((a, b) => a + (b - mean) ** 2, 0) / cl.length);
  const cents = samples.map((s) => s.cents);
  const cMean = cents.reduce((a, b) => a + b, 0) / cents.length;
  const centsSd = Math.sqrt(cents.reduce((a, b) => a + (b - cMean) ** 2, 0) / cents.length);

  const tone = clamp01((mean - CLARITY_FLOOR) / (CLARITY_CLEAN - CLARITY_FLOOR)); // cleanliness
  const evenness = clamp01(1 - sd / EVENNESS_SPAN); // steadiness of the tone
  const bow = Math.round(100 * tone * (0.5 + 0.5 * evenness)); // tone-led, evenness-weighted
  return { bow, tone, evenness, centsSd: Math.round(centsSd) };
}

function verdict(bow: number): { label: string; cls: string } {
  if (bow >= 80) return { label: "Smooth, even bow — lovely tone", cls: "in-tune" };
  if (bow >= 55) return { label: "Decent — keep the pressure and speed steady", cls: "near-tune" };
  return { label: "Uneven or scratchy — slow down, even out the stroke", cls: "off-tune" };
}

export function BowCheck() {
  const samplesRef = useRef<Sample[]>([]);
  const [metrics, setMetrics] = useState<ReturnType<typeof score>>(null);
  const [liveClarity, setLiveClarity] = useState(0);

  const { status, reading, error, start, stop } = usePitch({
    onReading: (r, clarity) => {
      setLiveClarity(clarity);
      if (!r) return; // only score voiced frames
      const buf = samplesRef.current;
      buf.push({ clarity, cents: r.cents });
      if (buf.length > WINDOW) buf.shift();
    },
  });
  const running = status === "running";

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
  };
  const end = () => {
    stop();
    setLiveClarity(0);
  };

  const v = metrics ? verdict(metrics.bow) : null;

  return (
    <div className="panel bowcheck">
      <div className="row">
        <strong>Open strings &amp; bow control</strong>
        <button className="primary" onClick={running ? end : begin}>
          {running ? "Stop" : status === "requesting" ? "Starting…" : "Start"}
        </button>
      </div>

      <p className="hint">
        Bow long, even open strings (G, D, A, E). Aim for a clean, steady tone — keep the meter high
        and still. Scored on tone cleanliness and how even your bow stays.
      </p>

      <div className={`bow-score ${v?.cls ?? ""}`}>
        <span className="bow-score-num mono">{metrics ? metrics.bow : "—"}</span>
        <span className="bow-score-unit">/ 100 bow control</span>
      </div>

      {/* Live tone meter (clarity) — keep it high and steady. */}
      <div className="tuner-signal" aria-label="Tone cleanliness">
        <span className="tuner-signal-fill" style={{ width: `${Math.round(liveClarity * 100)}%` }} />
      </div>

      <div className="row" style={{ marginTop: 14 }}>
        <span className="hint">
          {running
            ? reading
              ? `${reading.name}${reading.octave} · tone ${Math.round((metrics?.tone ?? 0) * 100)}% · evenness ${Math.round(
                  (metrics?.evenness ?? 0) * 100,
                )}% · pitch ±${metrics?.centsSd ?? 0}¢`
              : "Bow a string…"
            : "Tap Start and bow a long open string."}
        </span>
      </div>

      {v && <p className={`bow-verdict ${v.cls}`}>{v.label}</p>}
      {error && <p className="status-bad mono">{error}</p>}
    </div>
  );
}
