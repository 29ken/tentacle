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
 * play may be silenced by the browser. We resume the context on any gesture and
 * again before each play, so replays (the boot animation re-fires when the app
 * returns to the foreground) sound even after iOS has taken the session away.
 *
 * The chime and the ink-in animation are one event, so this module never plays
 * on its own schedule: a resume that only lands after the animation has washed
 * away is DROPPED (see cancelStartupSound), and the caller can hold the intro
 * until the audio is back with waitForStartupSound.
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

// Unlock the audio context on a user gesture so later plays are heard.
//
// Not `once`, and not only when "suspended": iOS parks a context at "interrupted"
// when the app is backgrounded or something takes the audio session (a call, Siri,
// the screen sleeping), and a context that comes back interrupted has to be resumed
// again. A one-shot listener spent its single chance on the first launch, so the
// chime after a resume stayed silent for the rest of the process. Keep listening,
// and resume from any non-running state.
if (typeof window !== "undefined") {
  const unlock = () => {
    const c = getCtx();
    if (c && c.state !== "running") void c.resume().catch(() => {});
  };
  for (const ev of ["pointerdown", "touchstart", "keydown"] as const) {
    window.addEventListener(ev, unlock, { passive: true });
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

// Each play request gets a number so a resume that settles late can tell whether it is
// still the one the animation is waiting for.
let playGen = 0;
let droppedGen = 0;

/** Play the signature piano. Safe to call anytime; a no-op if audio is blocked. */
export function playStartupSound(): void {
  const c = getCtx();
  if (!c) return;
  const gen = ++playGen;
  if (c.state === "running") {
    render(c);
    return;
  }
  // Parked — "suspended" before the first gesture, or "interrupted" after iOS took the
  // audio session (backgrounded, screen asleep, a call). Resume BEFORE scheduling: a
  // parked context's currentTime is frozen, so notes scheduled against it now would all
  // land in the past and never be heard. Re-check the state, since a resume with no
  // gesture behind it can settle without actually starting the context.
  void c
    .resume()
    .then(() => {
      // iOS only hands the session back at didBecomeActive, which can be seconds after
      // the webview turned visible — long enough for the whole intro to have played and
      // lifted. Chiming then is worse than staying quiet: the sound arrives over a bare
      // home screen with nothing to belong to. The caller drops us if that's happened.
      if (gen <= droppedGen || gen !== playGen) return;
      if (c.state === "running") render(c);
    })
    .catch(() => {});
}

/** Abandon a play whose resume hasn't landed yet — the moment it stops being in step
 *  with the animation it was meant to accompany. Already-sounding notes ring on. */
export function cancelStartupSound(): void {
  droppedGen = playGen;
}

/** Best effort: bring a parked context back, resolving once it is running or `capMs`
 *  has passed. Lets the intro hold its blank veil for the beat iOS needs to return the
 *  audio session after a sleep, so the chime and the ink-in still start together.
 *  Only worth calling on a REPLAY: that context has been unlocked by earlier gestures,
 *  so it will come back on its own — a cold launch's suspended context may be waiting
 *  on a first gesture that never arrives, and holding the intro for it would stall. */
export function waitForStartupSound(capMs: number): Promise<void> {
  const c = getCtx();
  if (!c || c.state === "running" || c.state === "closed") return Promise.resolve();
  void c.resume().catch(() => {});
  return new Promise((resolve) => {
    const started = Date.now();
    const poll = window.setInterval(() => {
      if (c.state === "running" || Date.now() - started >= capMs) {
        window.clearInterval(poll);
        resolve();
      }
    }, 50);
  });
}

function render(c: AudioContext): void {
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
