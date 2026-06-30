/**
 * The Tentacle startup sound — two soft piano chords (Fmaj9 → Cmaj9), struck
 * gently and left to ring out, voiced like a felt / "quiet mode" piano: very
 * mellow, highs rolled well off, low volume.
 *
 * Each note is additive — a stack of sine partials with a soft (not clicky)
 * attack and a natural piano-like decay where the upper partials fade faster
 * than the fundamental, plus a touch of string inharmonicity and a little
 * reverb. Synthesised with the Web Audio API (no asset, works offline).
 *
 * Autoplay policy: a cold launch has no user gesture yet, so the very first
 * play may be silenced by the browser. We resume the context on the first
 * gesture, so replays (after the boot animation re-fires on return) will sound.
 */
import { gatedDestination } from "../audio/silentGate.ts";

let ctx: AudioContext | null = null;

function getCtx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    return ctx;
  } catch {
    return null;
  }
}

// Unlock the audio context on the first user gesture so later plays are heard.
if (typeof window !== "undefined") {
  const unlock = () => {
    const c = getCtx();
    if (c && c.state === "suspended") void c.resume().catch(() => {});
  };
  for (const ev of ["pointerdown", "touchstart", "keydown"] as const) {
    window.addEventListener(ev, unlock, { once: true, passive: true });
  }
}

/** A short, soft reverb impulse (decaying noise) for a sense of space. */
function makeImpulse(c: AudioContext, seconds = 2.0, decay = 2.8): AudioBuffer {
  const len = Math.max(1, Math.floor(c.sampleRate * seconds));
  const buf = c.createBuffer(2, len, c.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
  }
  return buf;
}

// Harmonic recipe: [partial number, relative amplitude, decay seconds]. Upper
// partials are quiet and die quickly — that's what reads as soft/felt piano.
const PARTIALS: [number, number, number][] = [
  [1, 1.0, 3.0],
  [2, 0.32, 2.2],
  [3, 0.14, 1.5],
  [4, 0.07, 1.0],
  [5, 0.035, 0.7],
];
const INHARMONICITY = 0.0007; // gentle string stretch, for warmth

/** Play the signature piano. Safe to call anytime; a no-op if audio is blocked. */
export function playStartupSound(): void {
  const c = getCtx();
  if (!c) return;
  if (c.state === "suspended") void c.resume().catch(() => {});

  const t0 = c.currentTime + 0.05;

  // Soft master: a gentle limiter, then a low overall level, to destination.
  const masterGain = c.createGain();
  masterGain.gain.value = 0.42; // quiet
  const limiter = c.createDynamicsCompressor();
  limiter.threshold.value = -16;
  limiter.knee.value = 26;
  limiter.ratio.value = 3;
  limiter.attack.value = 0.012;
  limiter.release.value = 0.3;
  // Through the silent-switch gate so the chime obeys silent like everything else
  // (audio/silentGate.ts). Note: at a cold launch the switch is read async, so a
  // replay after a gesture mutes cleanly; the very first chime may briefly sound.
  limiter.connect(masterGain).connect(gatedDestination(c));

  // Mellow low-pass — the felt: highs are well off so nothing rings bright.
  const lp = c.createBiquadFilter();
  lp.type = "lowpass";
  lp.frequency.value = 1300;
  lp.Q.value = 0.3;

  const dry = c.createGain();
  dry.gain.value = 0.85;
  lp.connect(dry).connect(limiter);

  const verb = c.createConvolver();
  verb.buffer = makeImpulse(c);
  const wet = c.createGain();
  wet.gain.value = 0.32;
  lp.connect(verb).connect(wet).connect(limiter);

  // One struck, decaying piano note (additive). Soft ~14ms attack — present,
  // not clicky — then each partial rings down on its own decay.
  const note = (freq: number, start: number, peak: number) => {
    const attack = 0.014;
    for (const [n, amp, decay] of PARTIALS) {
      const partialFreq = freq * n * Math.sqrt(1 + INHARMONICITY * n * n);
      if (partialFreq > 7000) continue; // nothing harsh up top
      const g = c.createGain();
      g.connect(lp);
      const a = peak * amp;
      g.gain.setValueAtTime(0.0001, start);
      g.gain.linearRampToValueAtTime(a, start + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, start + attack + decay);
      const osc = c.createOscillator();
      osc.type = "sine";
      osc.frequency.value = partialFreq;
      osc.connect(g);
      osc.start(start);
      osc.stop(start + attack + decay + 0.1);
    }
  };

  const chord = (freqs: number[], start: number, peak: number) => {
    const per = peak / freqs.length;
    for (const f of freqs) note(f, start, per);
  };

  const C3 = 130.81, F3 = 174.61, G3 = 196.0, A3 = 220.0, B3 = 246.94,
    C4 = 261.63, D4 = 293.66, E4 = 329.63, G4 = 392.0;

  // Two soft chords, the second struck as the first is still ringing.
  chord([F3, A3, C4, E4, G4], t0 + 0.0, 0.9);
  chord([C3, G3, B3, D4, E4], t0 + 1.9, 0.95);
}
