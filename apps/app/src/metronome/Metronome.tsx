import { useEffect, useRef, useState } from "react";
import { Select } from "../ui/Select.tsx";
import { MuteIcon } from "../ui/icons.tsx";
import { subscribeSilent } from "../audio/silentGate.ts";
import { useStudioSession } from "../state/useStudioSession.ts";
import {
  mayRespectSilentSwitch,
  respectSilentSwitch,
  restoreAudioSession,
} from "./audioSession.ts";
import { resizeAccents, useMetronome, type Level, type SoundId } from "./useMetronome.ts";
import { useTf } from "../i18n.ts";

/**
 * Metronome — a full practice metronome in the spirit of Smart Metronome,
 * dressed in Tentacle's UI.
 *
 * The audio engine lives in {@link useMetronome} (look-ahead scheduler, drift-
 * free). This panel adds the controls: a tappable accent pattern, subdivisions,
 * click voices, tap tempo, a swinging pendulum, and the Italian tempo marking.
 */

const MIN_BPM = 30;
const MAX_BPM = 300;

const BEATS_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const SUBDIVISIONS = [
  { value: "1", label: "Quarter" },
  { value: "2", label: "Eighths" },
  { value: "3", label: "Triplet" },
  { value: "4", label: "Sixteenths" },
];
const SOUNDS = [
  { value: "click", label: "Click" },
  { value: "beep", label: "Beep" },
  { value: "wood", label: "Woodblock" },
  { value: "count", label: "Count (1-2-3-4)" },
];

/** Italian tempo marking for a BPM (rough conservatory boundaries). */
function tempoMark(bpm: number): string {
  if (bpm < 40) return "Grave";
  if (bpm < 60) return "Largo";
  if (bpm < 66) return "Larghetto";
  if (bpm < 76) return "Adagio";
  if (bpm < 108) return "Andante";
  if (bpm < 120) return "Moderato";
  if (bpm < 156) return "Allegro";
  if (bpm < 176) return "Vivace";
  if (bpm < 200) return "Presto";
  return "Prestissimo";
}

const clampBpm = (n: number) => Math.max(MIN_BPM, Math.min(MAX_BPM, Math.round(n)));

export function Metronome() {
  const [bpm, setBpm] = useState(100);
  const tf = useTf();
  const [beatsPerBar, setBeatsPerBar] = useState(4);
  const [subdivision, setSubdivision] = useState(1);
  const [sound, setSound] = useState<SoundId>("click");
  const [accents, setAccents] = useState<Level[]>(() => resizeAccents([], 4));

  const { running, beat, pendulumRef, start, stop } = useMetronome({
    bpm,
    beatsPerBar,
    subdivision,
    sound,
    accents,
  });

  // The silent-switch reminder shows only when the device is actually on silent.
  // Subscribing to the gate keeps it live, so the note appears/disappears the moment
  // the switch flips (iOS exposes no event for it). See audio/silentGate.ts.
  const [onSilent, setOnSilent] = useState(false);
  useEffect(() => subscribeSilent(setOnSilent), []);
  // While this screen is open, also drop the app's global `.playAndRecord` session —
  // which plays THROUGH the ring/silent switch — down to `.ambient`, which iOS
  // silences natively. The gate already mutes the click; this is belt-and-braces.
  // Restore the recording session on the way out so the tuner/grading work elsewhere.
  // Not inside a Studio session, though: there the loudness monitor holds a mic on
  // this screen, and `.ambient` would leave it hearing silence (see audioSession.ts).
  // All no-ops off iOS.
  const studioActive = useStudioSession((s) => s.session !== null);
  useEffect(() => {
    if (!mayRespectSilentSwitch(studioActive)) return;
    void respectSilentSwitch();
    return () => {
      void restoreAudioSession();
    };
  }, [studioActive]);

  // Tap tempo: average the last few taps; restart the set after a long pause.
  const tapsRef = useRef<number[]>([]);
  const tap = () => {
    const now = performance.now();
    const taps = tapsRef.current;
    if (taps.length && now - taps[taps.length - 1] > 2000) taps.length = 0;
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      setBpm(clampBpm(60000 / (sum / (taps.length - 1))));
    }
  };

  // Tapping a beat light cycles its accent: accent → normal → mute → accent.
  const cycleAccent = (i: number) =>
    setAccents((prev) => {
      const next = [...prev];
      next[i] = (((next[i] ?? 1) + 2) % 3) as Level; // 2→1→0→2
      return next;
    });

  const changeBeats = (n: number) => {
    setBeatsPerBar(n);
    setAccents((prev) => resizeAccents(prev, n));
  };

  return (
    <div className="panel metronome">
      <div className="row">
        <strong>Metronome</strong>
        <button
          className="primary"
          onClick={running ? stop : () => void start()}
        >
          {running ? "Stop" : "Start"}
        </button>
      </div>

      {onSilent && (
        <p className="hint metro-silent-note">
          <MuteIcon size={16} style={{ verticalAlign: "-3px", marginRight: 4 }} />
          Your phone is on silent, so the metronome is muted — flip the ring/silent switch to
          hear it.
        </p>
      )}

      {/* Pendulum: winds up to one side during the lead-in, then swings a full beat
          per side — locked to the click from the very first beat. The arm's
          `transform` is driven straight off the audio clock by the engine (see
          useMetronome), so its turning point lands on the click instead of trailing it. */}
      <div className="metro-pendulum" aria-hidden="true">
        <span ref={pendulumRef} className={["metro-arm", running ? "swinging" : ""].join(" ")}>
          <span className="metro-bob" />
        </span>
      </div>

      <div className="metro-dots" role="group" aria-label="Beat accents">
        {accents.map((lvl, i) => (
          <button
            key={i}
            type="button"
            className={[
              "metro-dot",
              lvl === 2 ? "accent" : lvl === 0 ? "mute" : "normal",
              beat === i ? "on" : "",
            ].join(" ")}
            aria-label={
              lvl === 2
                ? tf("Beat {n}: accent", { n: i + 1 })
                : lvl === 0
                  ? tf("Beat {n}: muted", { n: i + 1 })
                  : tf("Beat {n}: normal", { n: i + 1 })
            }
            onClick={() => cycleAccent(i)}
          />
        ))}
      </div>

      <div className="metro-bpm">
        <button
          className="tonal metro-step"
          onClick={() => setBpm((v) => clampBpm(v - 1))}
          aria-label="Slower"
        >
          −
        </button>
        <div className="metro-readout">
          <span className="metro-num mono">{bpm}</span>
          <span className="metro-unit">BPM · {tempoMark(bpm)}</span>
        </div>
        <button
          className="tonal metro-step"
          onClick={() => setBpm((v) => clampBpm(v + 1))}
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
            onChange={(v) => changeBeats(Number(v))}
            options={BEATS_OPTIONS.map((b) => ({ value: String(b), label: String(b) }))}
          />
        </label>
        <label className="a-ref">
          Subdivide
          <Select
            value={String(subdivision)}
            onChange={(v) => setSubdivision(Number(v))}
            options={SUBDIVISIONS}
          />
        </label>
        <label className="a-ref">
          Sound
          <Select value={sound} onChange={(v) => setSound(v as SoundId)} options={SOUNDS} />
        </label>
        <button className="tonal metro-tap" onClick={tap}>
          Tap tempo
        </button>
      </div>

      <p className="hint">
        Tap a beat light to cycle its accent (accent → normal → off). Subdivide each beat into
        eighths, triplets or sixteenths, choose a click sound, and tap the tempo in by hand.
      </p>
    </div>
  );
}
