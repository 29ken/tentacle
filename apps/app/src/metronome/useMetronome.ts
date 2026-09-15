import { useEffect, useRef, useState, type RefObject } from "react";
import { App as CapApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { gatedDestination } from "../audio/silentGate.ts";
import { useA4 } from "../state/useA4.ts";

/**
 * Shared metronome engine — the sample-accurate audio scheduler behind both the
 * full Metronome panel and the bow-control warm-up.
 *
 * Timing uses the look-ahead scheduler pattern (Chris Wilson's "A Tale of Two
 * Clocks"): a coarse setTimeout loop schedules upcoming ticks slightly ahead on
 * the AudioContext clock, so tempo never drifts even when the main thread is
 * busy. Each beat can carry subdivisions and a per-beat accent level. Live
 * settings are read from a ref so changes take effect without restarting.
 */

export type Level = 0 | 1 | 2; // 0 = mute, 1 = normal, 2 = accent
export type SoundId = "click" | "beep" | "wood" | "count";

export interface MetronomeSettings {
  bpm: number;
  beatsPerBar: number;
  subdivision: number;
  sound: SoundId;
  /** Per-beat accent levels; falls back to normal when shorter than beatsPerBar. */
  accents: Level[];
}

const SCHEDULE_AHEAD = 0.12; // seconds of audio scheduled in advance
// Count words start a per-word lead before the beat (see COUNT_LEAD_MS) so the
// stressed vowel lands on the beat; the longest lead is ~150ms, so the count
// scheduler horizon is wider than the clicks' to never clamp that early start.
const COUNT_SCHEDULE_AHEAD = 0.25;
const LOOKAHEAD_MS = 25; // scheduler poll interval
// How late a tick may run and still be played rather than skipped — see catchUp. A
// click 80ms behind still marks its beat; a missing one does not. This is longer than
// a click's own envelope (~50ms), which is why playTick re-anchors a late click on
// the clock rather than on its booked time.
const LATE_TOLERANCE_S = 0.08;

const PEND_ANGLE = 24; // pendulum swing, degrees each side
// The arm winds up to its start side over the half-beat before the first click —
// half a beat covers centre→side at exactly the swing's speed, so the first move
// matches the swings that follow. Capped so very slow tempos don't stall the start.
const MAX_WINDUP = 0.5;

const LEVEL_GAIN: Record<Exclude<Level, 0>, number> & { sub: number } = {
  1: 0.32,
  2: 0.5,
  sub: 0.16,
};

/** A pitched click (square/sine) for the "click"/"beep" voices. */
function tonalClick(
  ctx: AudioContext,
  when: number,
  freq: number,
  gain: number,
  type: OscillatorType,
): void {
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = type;
  osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(gain, when + 0.001);
  g.gain.exponentialRampToValueAtTime(0.0001, when + 0.05);
  osc.connect(g).connect(gatedDestination(ctx));
  osc.start(when);
  osc.stop(when + 0.06);
}

/** A short filtered-noise burst — the woodblock/percussive voice. */
function woodClick(ctx: AudioContext, when: number, gain: number, freq: number): void {
  const dur = 0.045;
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * dur), ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const bp = ctx.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = freq;
  bp.Q.value = 6;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain * 1.6, when);
  g.gain.exponentialRampToValueAtTime(0.0001, when + dur);
  src.connect(bp).connect(g).connect(gatedDestination(ctx));
  src.start(when);
  src.stop(when + dur);
}

// Spoken-number voice. The words are pre-rendered audio (public/sounds/count),
// decoded once and scheduled on the AudioContext clock like every other tick —
// so the counts stay sample-accurate instead of drifting the way live speech
// synthesis does (it can't be scheduled and its onset latency wobbles).
const COUNT_NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];
// Subdivision syllables of the "1 e and a" counting system.
const COUNT_SUBS = ["e", "and", "a"];
const COUNT_FILES = [...COUNT_NUMBERS, ...COUNT_SUBS];

// Which syllable falls on each off-beat subdivision (indexed by subdivision tick
// 1..n-1): eighths count "1 and", triplets "1 and a", sixteenths "1 e and a".
const SUB_SYLLABLES: Record<number, readonly string[]> = {
  2: ["and"],
  3: ["and", "a"],
  4: ["e", "and", "a"],
};

// Per-word lead in ms: audible audio between each clip's onset and its stressed
// vowel, measured offline from the recordings. The vowel is what the ear hears
// as "the beat", so we start each word this far ahead of the beat to land the
// vowel on it. Hardcoded (not detected at runtime, which wobbled and made the
// count jittery) — to retune one word that sits early/late, change its number.
const COUNT_LEAD_MS: Record<string, number> = {
  one: 135,
  two: 55, // measured vowel is 5ms, but the hard "t" reads late — nudged earlier by ear
  three: 17,
  four: 110,
  five: 42,
  six: 149,
  seven: 111,
  eight: 0,
  nine: 101,
  e: 9,
  and: 0,
  a: 3,
};

// Per-word loudness trim multiplied onto the beat-level gain, so individual
// words can be balanced by ear without touching the clips. "one" is pushed (it
// has ~3 dB of headroom and a soft "w" onset, so it needs help to read as the
// downbeat accent); "two" is pulled back (its hard "t" still reads punchy).
// Anything not listed plays at its plain beat-level gain.
const COUNT_GAIN: Record<string, number> = {
  one: 1.25,
  two: 0.8,
};

/** A decoded count word: where its audio starts, and how far ahead of the beat to play it. */
interface CountSample {
  buffer: AudioBuffer;
  /** Seconds of leading silence to skip so playback begins at the word's onset. */
  offset: number;
  /** Seconds before the beat to start, so the stressed vowel lands on the beat. */
  lead: number;
}

/**
 * Seconds of leading silence in a clip — the first sample above a low floor.
 *
 * This is the only per-word alignment we apply. Trying to detect each word's
 * vowel (perceptual centre) and start it early made the count jittery, because
 * the detection wobbled between similar words; trimming dead air is unambiguous,
 * so every word starts the same way and the pulse stays steady. A small uniform
 * COUNT_LEAD then nudges them all a touch ahead of the beat.
 */
function leadingSilence(buffer: AudioBuffer): number {
  const data = buffer.getChannelData(0);
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(data[i]) > 0.006) return i / buffer.sampleRate;
  }
  return 0;
}

type CountBank = Record<string, CountSample | undefined>;

/**
 * Fetch + decode every count word/syllable, keyed by name. Missing = failed.
 *
 * Loaded one at a time on purpose: iOS WebKit silently drops the tail of a burst
 * of concurrent `decodeAudioData` calls, which left the last clips (the "e/and/a"
 * syllables) decoding to nothing. We also can't trust `res.ok` — Capacitor's
 * local scheme handler reports it false for these assets even though the bytes
 * are valid — so we just decode whatever bytes come back.
 */
async function loadCountSamples(ctx: AudioContext): Promise<CountBank> {
  const bank: CountBank = {};
  for (const word of COUNT_FILES) {
    try {
      const res = await fetch(`/sounds/count/${word}.m4a`);
      const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
      bank[word] = {
        buffer,
        offset: leadingSilence(buffer),
        lead: (COUNT_LEAD_MS[word] ?? 0) / 1000,
      };
    } catch {
      /* leave it missing — the scheduler falls back to a click */
    }
  }
  return bank;
}

/**
 * Schedule a count word so its stressed vowel sounds at `when`: start its
 * (silence-trimmed) audio `sample.lead` before the beat. Near the very first
 * beat the lead may not fit; start as early as we can and skip the same amount
 * into the clip so the vowel still lands on `when`.
 */
function playCount(ctx: AudioContext, when: number, sample: CountSample, gain: number): void {
  const src = ctx.createBufferSource();
  src.buffer = sample.buffer;
  const g = ctx.createGain();
  g.gain.value = gain;
  src.connect(g).connect(gatedDestination(ctx));
  const startAt = Math.max(ctx.currentTime, when - sample.lead);
  const skip = startAt - (when - sample.lead);
  src.start(startAt, sample.offset + skip);
}

/**
 * The pitch of a tonal voice's tick at the player's A4 reference.
 *
 * Both tonal voices are real notes on the A440 grid — "click" sounds E5/A5/E6,
 * "beep" G5/C6/G6 — so on fixed frequencies a player tuned to 442 heard every
 * beat ~8 cents flat of their own A, beating against an open string. Scale them
 * by the shared reference (state/useA4) so the click sits IN the player's tuning,
 * like every other pitch the app sounds. The "wood" voice is a filtered noise
 * burst rather than a pitch, so its band stays put.
 */
export function tickHz(
  sound: "beep" | "click",
  tier: "accent" | "sub" | "normal",
  a4: number,
): number {
  const at440 =
    sound === "beep"
      ? tier === "accent"
        ? 1568
        : tier === "sub"
          ? 784
          : 1047
      : tier === "accent"
        ? 1320
        : tier === "sub"
          ? 660
          : 880;
  return at440 * (a4 / 440);
}

/**
 * Play one tick for `sound` at `level` ("sub" for subdivision ticks).
 *
 * Exported so the live play-along metronome (see live/accompaniment.ts) can sound
 * the exact same click as this standalone panel instead of its own thinner voice.
 */
export function playTick(ctx: AudioContext, when: number, sound: SoundId, level: Level | "sub"): void {
  if (level === 0) return;
  // A tick the scheduler lets through slightly late (see catchUp) has a `when` that
  // is already behind the clock. `start(when)` alone would be fine — Web Audio starts
  // a past time immediately — but the synths anchor their whole envelope on `when`
  // too: the gain ramps down over the next 50ms and `stop()` is booked 45–60ms after
  // it. Every one of those is clamped to `currentTime` when it is already past, so a
  // click 50ms or more behind started and stopped in the same instant and made no
  // sound at all, while one 20–40ms behind played only the tail of its decay. Anchor
  // the envelope on now instead, so a late click plays whole, merely late.
  when = Math.max(when, ctx.currentTime);
  const gain = level === "sub" ? LEVEL_GAIN.sub : LEVEL_GAIN[level];
  const tier = level === "sub" ? "sub" : level === 2 ? "accent" : "normal";
  // Read the reference per tick rather than per mount, so changing A4 mid-session
  // retunes the very next click — the way the tuner retunes a held tone.
  const a4 = useA4.getState().a4;
  if (sound === "beep") {
    tonalClick(ctx, when, tickHz("beep", tier, a4), gain, "sine");
  } else if (sound === "wood") {
    woodClick(ctx, when, gain, tier === "accent" ? 2200 : tier === "sub" ? 1200 : 1600);
  } else {
    tonalClick(ctx, when, tickHz("click", tier, a4), gain, "square");
  }
}

export interface Metronome {
  running: boolean;
  /** The currently lit beat index, or -1 when idle. */
  beat: number;
  /**
   * Attach to the pendulum arm element. The engine drives its `transform`
   * directly off the audio clock each frame (see {@link useMetronome}), so the
   * swing stays phase-locked to the click instead of trailing it.
   */
  pendulumRef: RefObject<HTMLSpanElement>;
  start: () => Promise<void>;
  stop: () => void;
}

/** Drive the metronome engine from live `settings`; returns transport + visuals. */
/**
 * Skip past ticks a throttled timer missed, so the metronome resumes on the clock
 * instead of firing the whole gap at once.
 *
 * `nextTick` advances strictly by the tick period, so after a backgrounded tab or
 * a long main-thread stall it can sit well BEHIND the audio clock. Every tick the
 * scheduler then queues lands at a time already in the past, and Web Audio plays
 * those immediately — the missed stretch arrives as one burst of simultaneous
 * clicks. Advancing in whole periods (rather than snapping to `now`) keeps the
 * sub/beat phase, so beat 1 is still beat 1 after the gap.
 *
 * A tick that is only slightly behind is NOT missed. The scheduler keeps `nextTick`
 * SCHEDULE_AHEAD (~120ms) in front of the clock, so a main-thread stall of 150–200ms
 * — a GC pause, a React commit while the bow-check pitch pipeline is running — leaves
 * it a few tens of ms behind. Scheduling that tick anyway lands it a hair late but
 * still on its beat (playTick re-anchors the click's envelope on the clock, since a
 * `stop()` booked in the past would otherwise cut it off before it sounded), and
 * everything after it is back inside the horizon. Skipping it
 * instead punched a hole in the count-in exactly when the player was timing their
 * entry, and dropped its beat light with it (the scheduler flushes the queue behind
 * `now` whenever this returns an anchor). The tolerance shrinks to half a period for
 * fine subdivisions, where the next sub-tick is closer than the late one would be.
 *
 * Returns null when nothing was missed — the ordinary case, every scheduler tick.
 */
export function catchUp(
  nextTick: number,
  now: number,
  period: number,
  sub: number,
  beat: number,
  subdivision: number,
): { nextTick: number; sub: number; beat: number } | null {
  if (!(period > 0) || subdivision < 1) return null;
  if (nextTick >= now - Math.min(LATE_TOLERANCE_S, period / 2)) return null;
  const missed = Math.ceil((now - nextTick) / period);
  const subs = sub + missed;
  return {
    nextTick: nextTick + missed * period,
    sub: subs % subdivision,
    beat: beat + Math.floor(subs / subdivision),
  };
}

/** Where the tick clock and the pendulum are anchored — see {@link leadIn}. */
export interface TickAnchor {
  /** Audio-clock time of the first tick after the (re)start. */
  nextTick: number;
  /** Seconds of wind-up before it, so the first beat is already a full swing. */
  windup: number;
}

/**
 * The transport's lead-in from `now`: when the first tick sounds, and how long the
 * pendulum has to wind up to its start side before it.
 *
 * The count voice needs a wider lead than the arm does — its first word begins up to
 * ~150ms before the beat (COUNT_LEAD_MS), so at a fast tempo a half-beat wind-up
 * would clamp the opening "one" and land it late.
 */
export function leadIn(now: number, bpm: number, sound: SoundId): TickAnchor {
  const windup = Math.min(60 / bpm / 2, MAX_WINDUP);
  const lead = sound === "count" ? Math.max(windup, 0.2) : windup;
  return { nextTick: now + lead, windup };
}

/** The little of an AudioContext the recovery below needs, so it can be exercised
 *  without one (there is no AudioContext in a unit-test environment). */
export interface ParkableClock {
  readonly state: AudioContextState;
  readonly currentTime: number;
  resume: () => Promise<void>;
}

/**
 * Bring a transport that is still "running" back onto the clock after the app was away.
 *
 * iOS parks a WKWebView's AudioContext whenever the app leaves the screen — a call, a
 * Control Centre pull, ten seconds in another app — and hands it back "suspended" (or
 * WebKit's own "interrupted", which isn't in the spec's state union) with `currentTime`
 * frozen where it stopped. Nothing resumes it on the way back. A frozen clock is
 * invisible to every loop in here: the scheduler's horizon never moves past the ticks
 * queued before the freeze, catchUp() sees the next tick still ahead of `now`, and the
 * draw loop never reaches its queued beat's time — so the clicks stop, the arm sticks
 * mid-swing, and the button still reads "Stop" because `running` is true. The player has
 * to stop and start it by hand.
 *
 * Returns the anchor to re-arm from, or null when there is nothing to recover: a context
 * still running (the ordinary desktop tab switch, where re-anchoring would stutter a beat
 * for no reason), one that has been closed, or a resume the OS refused — the next return
 * to the foreground tries again.
 */
export async function rearmAfterInterruption(
  ctx: ParkableClock,
  bpm: number,
  sound: SoundId,
): Promise<TickAnchor | null> {
  if (ctx.state === "running" || ctx.state === "closed") return null;
  try {
    await ctx.resume();
  } catch {
    return null;
  }
  // Read the clock AFTER the resume: while it was parked `currentTime` was frozen, and
  // anchoring on a frozen reading would put the first tick back in the past — the whole
  // failure this recovery exists to undo.
  return leadIn(ctx.currentTime, bpm, sound);
}

/** The one recovery in flight, shared by every arrival signal — see {@link rearmOnce}. */
export interface RearmLatch {
  current: Promise<TickAnchor | null> | null;
}

/**
 * Run one recovery at a time, however many arrival signals fire.
 *
 * Coming back to the foreground on device is two events — the webview turning
 * "visible" and Capacitor's appStateChange (didBecomeActive) — that can land within
 * the same few tens of ms. Each calls rearmAfterInterruption, whose "already running"
 * exit is checked BEFORE its `await ctx.resume()`; while the first resume is still
 * pending the context still reads suspended, so the second passes too, and both then
 * re-arm. Re-arming cancels the timer and rAF chains, but cannot recall the nodes the
 * first pass had already `start()`ed on the AudioContext — with the count voice the
 * opening word is queued straight away, so the player heard "one" twice a few ms
 * apart and the bar restarting under it.
 *
 * A second arrival therefore waits on the first instead of racing it. If the first
 * comes back with an anchor the second yields null — the transport is already
 * re-armed. If the first came back empty (the visible-first resume is often refused
 * on device, before iOS hands the audio session back) the second tries for itself:
 * by the time didBecomeActive fires there is a session to resume into, and that
 * retry is the recovery the second signal was registered for.
 */
export function rearmOnce(
  latch: RearmLatch,
  run: () => Promise<TickAnchor | null>,
): Promise<TickAnchor | null> {
  const pending = latch.current;
  if (pending) return pending.then((anchor) => (anchor ? null : rearmOnce(latch, run)));
  const attempt = run().finally(() => {
    if (latch.current === attempt) latch.current = null;
  });
  latch.current = attempt;
  return attempt;
}

export function useMetronome(settings: MetronomeSettings): Metronome {
  const [running, setRunning] = useState(false);
  const [beat, setBeat] = useState(-1);

  // The scheduler runs outside React, so read live settings from a ref.
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  const ctxRef = useRef<AudioContext | null>(null);
  // Synchronous mirror of `running` (the React state flips a tick late) so the
  // scheduler/draw loops and the re-entrancy guard can be trusted immediately.
  const runningRef = useRef(false);
  // Bumped by stop() and each start(); an in-flight start() whose generation is
  // stale (a stop or restart happened during its async warm-up) bails out.
  const startGenRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef(0);
  const nextTickRef = useRef(0); // audio-clock time of the next (sub)tick
  // Beat and sub-tick counted SEPARATELY. A single fused tick index (`t % subdivision`,
  // `floor(t / subdivision)`) is re-interpreted under whatever `subdivision` is live when
  // the tick fires — so changing Subdivide mid-run reinterpreted the running counter and
  // the accented "1" permanently landed off the beat. Counting them apart means a
  // subdivision change just truncates the current beat; the downbeat stays the downbeat.
  const beatRef = useRef(0); // beats since start
  const subRef = useRef(0); // sub-tick within the current beat
  // {beat, time} for main beats only, so the lit dot lights on the beat.
  const queueRef = useRef<{ beat: number; time: number }[]>([]);
  // Pendulum visual, driven straight off the audio clock (not React state) so it
  // stays phase-locked to the click. We track the most recent main beat's audio
  // time and how many have fired; the arm angle is then a function of `now`.
  const pendulumRef = useRef<HTMLSpanElement>(null);
  const pendBeatTimeRef = useRef(0); // audio-clock time of the most recent main beat
  const pendBeatRef = useRef(0); // main beats fired since start (0 = winding up, no beat yet)
  const pendSideRef = useRef(-1); // side the arm starts the current beat's swing from
  const pendFirstBeatRef = useRef(0); // audio time of the first beat (end of the wind-up)
  const pendWindupRef = useRef(0); // wind-up duration (half a beat), set at start
  // The return-to-foreground recovery in flight, if any — see rearmOnce.
  const rearmRef = useRef<RearmLatch>({ current: null });
  // Decoded count words + syllables, keyed by name; null until the voice is used.
  const countSamplesRef = useRef<CountBank | null>(null);
  const countLoadingRef = useRef<Promise<void> | null>(null);

  // Decode the count clips once, on demand. Cached so later starts are instant.
  const ensureCountSamples = (ctx: AudioContext): Promise<void> => {
    if (countSamplesRef.current) return Promise.resolve();
    if (!countLoadingRef.current) {
      countLoadingRef.current = loadCountSamples(ctx).then((s) => {
        countSamplesRef.current = s;
      });
    }
    return countLoadingRef.current;
  };

  // Speak count clip `name` at `gain`, or fall back to a click (and kick off a
  // load) if the clip isn't decoded yet — e.g. the voice was picked mid-bar.
  const playCountWord = (
    ctx: AudioContext,
    when: number,
    name: string,
    gain: number,
    fallback: Level | "sub",
  ) => {
    const sample = countSamplesRef.current?.[name];
    if (sample) playCount(ctx, when, sample, gain * (COUNT_GAIN[name] ?? 1));
    else {
      playTick(ctx, when, "click", fallback);
      void ensureCountSamples(ctx);
    }
  };

  // Pendulum arm angle (degrees) at audio-clock time `now`. During the lead-in
  // (before the first beat) the arm winds up from centre out to the start side,
  // arriving there exactly as the first click fires — so the very first beat is
  // already a full swing and the pendulum is locked to the click from beat one.
  // After that it follows a true pendulum (sinusoidal) swing of one side per beat,
  // reaching the far extreme as the next click fires. Re-anchoring every beat keeps
  // it locked even if the tempo changes.
  const pendulumAngle = (now: number): number => {
    if (pendBeatRef.current === 0) {
      // Wind-up: rest at centre, then ease out to the start side over the half-beat
      // before the first click — same speed as the swings that follow.
      const windup = pendWindupRef.current;
      const tw = pendFirstBeatRef.current - windup; // when the wind-up begins
      const p = windup > 0 ? Math.min(1, Math.max(0, (now - tw) / windup)) : 1;
      return -PEND_ANGLE * (0.5 - 0.5 * Math.cos(Math.PI * p));
    }
    // From this beat's side to the opposite, arriving on the next beat.
    const beatSec = 60 / settingsRef.current.bpm;
    const p = Math.min(1, Math.max(0, (now - pendBeatTimeRef.current) / beatSec));
    return pendSideRef.current * PEND_ANGLE * Math.cos(Math.PI * p);
  };

  const drawLoop = () => {
    if (!runningRef.current) return; // stopped — don't reschedule the rAF loop
    const ctx = ctxRef.current;
    if (ctx) {
      const q = queueRef.current;
      while (q.length && q[0].time <= ctx.currentTime) {
        setBeat(q[0].beat);
        // Re-anchor the pendulum on each main beat: record its audio time and set
        // the side the swing starts from. Beat 1 starts at the left (where it wound
        // up to), then it alternates — so every beat is a full side-to-side swing.
        pendBeatTimeRef.current = q[0].time;
        pendBeatRef.current += 1;
        pendSideRef.current = pendBeatRef.current % 2 === 1 ? -1 : 1;
        q.shift();
      }
      const arm = pendulumRef.current;
      if (arm) arm.style.transform = `rotate(${pendulumAngle(ctx.currentTime)}deg)`;
    }
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  const scheduler = () => {
    const ctx = ctxRef.current;
    if (!ctx || !runningRef.current) return; // stopped — don't reschedule the timer
    const ahead = settingsRef.current.sound === "count" ? COUNT_SCHEDULE_AHEAD : SCHEDULE_AHEAD;

    // Re-anchor to the clock if the timer was throttled away — see catchUp.
    const { bpm: curBpm, subdivision: curSub } = settingsRef.current;
    const caught = catchUp(
      nextTickRef.current,
      ctx.currentTime,
      60 / curBpm / curSub,
      subRef.current,
      beatRef.current,
      curSub,
    );
    if (caught) {
      nextTickRef.current = caught.nextTick;
      subRef.current = caught.sub;
      beatRef.current = caught.beat;
      // Beats already due would be flushed by the draw loop in one rush.
      queueRef.current = queueRef.current.filter((q) => q.time > ctx.currentTime);
    }

    while (nextTickRef.current < ctx.currentTime + ahead) {
      const { bpm, beatsPerBar, subdivision, sound, accents } = settingsRef.current;
      const subIndex = subRef.current;
      const beatIndex = beatRef.current % beatsPerBar;
      const when = nextTickRef.current;
      if (subIndex === 0) {
        const level = accents[beatIndex] ?? 1;
        if (sound === "count") {
          // Speak the beat number; beat 1 (accent) is louder so it reads as "1".
          // Loudness ranks accent (beat 1) > other numbers > "e and a" syllables.
          if (level !== 0)
            playCountWord(ctx, when, COUNT_NUMBERS[beatIndex], level === 2 ? 1 : 0.6, level);
        } else {
          playTick(ctx, when, sound, level);
        }
        queueRef.current.push({ beat: beatIndex, time: when });
      } else if (sound === "count") {
        // Off-beats speak the "1 e and a" syllable instead of a bare tick.
        const syllable = SUB_SYLLABLES[subdivision]?.[subIndex - 1];
        if (syllable) playCountWord(ctx, when, syllable, 0.24, "sub");
        else playTick(ctx, when, "click", "sub");
      } else {
        playTick(ctx, when, sound, "sub");
      }
      nextTickRef.current += 60 / bpm / subdivision;
      // Advance the sub-tick; roll over to the next beat when it fills. If `subdivision`
      // just shrank below the current sub index, this rolls over immediately — the beat
      // is simply cut short, and beat 1 stays on beat 1.
      if (++subRef.current >= subdivision) {
        subRef.current = 0;
        beatRef.current++;
      }
    }
    timerRef.current = window.setTimeout(scheduler, LOOKAHEAD_MS);
  };

  const stop = () => {
    runningRef.current = false;
    startGenRef.current++; // abort any start() still in its async warm-up
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = null;
    cancelAnimationFrame(rafRef.current);
    queueRef.current = [];
    setRunning(false);
    setBeat(-1);
    // Glide the arm back to centre (the rAF loop is no longer touching it).
    pendBeatRef.current = 0;
    const arm = pendulumRef.current;
    if (arm) {
      arm.style.transition = "transform 0.4s ease-in-out";
      arm.style.transform = "rotate(0deg)";
    }
  };

  /**
   * Arm the tick clock and both loops from `anchor`, counting the bar from beat 1.
   *
   * Shared by start() and the return-to-foreground recovery, so a transport that was
   * parked in the background comes back the way it starts — wind-up, then a downbeat —
   * instead of half a bar landing mid-swing. Both loops are cancelled first: after an
   * interruption the previous timer/rAF chain is usually still pending, and a second
   * one would double every click.
   */
  const armFrom = (anchor: TickAnchor) => {
    beatRef.current = 0;
    subRef.current = 0;
    queueRef.current = [];
    pendBeatRef.current = 0;
    pendSideRef.current = -1;
    nextTickRef.current = anchor.nextTick;
    pendFirstBeatRef.current = anchor.nextTick;
    pendWindupRef.current = anchor.windup;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    cancelAnimationFrame(rafRef.current);
    scheduler();
    rafRef.current = requestAnimationFrame(drawLoop);
  };

  const start = async () => {
    if (runningRef.current) return; // already running (or mid-start) — ignore re-taps
    runningRef.current = true;
    const gen = ++startGenRef.current;
    setRunning(true);
    // Reset the pendulum to centre with no beat yet. It holds there through the
    // audio warm-up (no pre-beat jump), then winds up to a side over the lead-in
    // and is swinging in time from the first beat. Clear the stop glide so the rAF
    // loop drives it crisply.
    setBeat(-1);
    pendBeatRef.current = 0;
    pendSideRef.current = -1;
    const arm = pendulumRef.current;
    if (arm) {
      arm.style.transition = "none";
      arm.style.transform = "rotate(0deg)";
    }

    let ctx = ctxRef.current;
    if (!ctx || ctx.state === "closed") {
      ctx = new AudioContext();
      ctxRef.current = ctx;
    }
    if (ctx.state !== "running") {
      try {
        await ctx.resume();
      } catch {
        /* scheduling still works once it starts */
      }
      if (startGenRef.current !== gen) return;
    }
    // Decode the count words before the first beat so the opening "one" is on time.
    if (settingsRef.current.sound === "count") await ensureCountSamples(ctx);
    if (startGenRef.current !== gen) return;

    // Lead-in before the first beat. The pendulum winds up to its start side over a
    // half-beat (so the first move matches the swing speed); count voice needs at
    // least ~0.2s so its first word (which begins up to ~150ms early) stays ahead.
    armFrom(leadIn(ctx.currentTime, settingsRef.current.bpm, settingsRef.current.sound));
  };

  // Coming back from the background is this engine's one silent killer: iOS hands the
  // AudioContext back parked, and every loop in here then runs against a frozen clock
  // while the UI still says the metronome is playing (see rearmAfterInterruption). The
  // listeners are registered for the whole mount rather than only while running — a
  // stopped transport falls out on `arrived`'s first line.
  useEffect(() => {
    const arrived = () => {
      const ctx = ctxRef.current;
      if (!runningRef.current || !ctx) return;
      // A stop or restart while the resume is in flight owns the transport now — the
      // same generation guard start() uses across its own async warm-up.
      const gen = startGenRef.current;
      // Both signals below fire on device, often within the same resume — only one
      // of them may re-arm (rearmOnce).
      void rearmOnce(rearmRef.current, () =>
        rearmAfterInterruption(ctx, settingsRef.current.bpm, settingsRef.current.sound),
      ).then((anchor) => {
        if (!anchor || !runningRef.current || startGenRef.current !== gen) return;
        armFrom(anchor);
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") arrived();
    };
    document.addEventListener("visibilitychange", onVisibility);
    // On device the webview turns "visible" before iOS hands the audio session back, so
    // a resume there can still be refused; Capacitor's appStateChange IS didBecomeActive,
    // by which point there is a session to resume into.
    const handle = Capacitor.isNativePlatform()
      ? CapApp.addListener("appStateChange", ({ isActive }) => {
          if (isActive) arrived();
        })
      : null;
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      void handle?.then((l) => l.remove()).catch(() => {});
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(
    () => () => {
      runningRef.current = false;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      cancelAnimationFrame(rafRef.current);
      void ctxRef.current?.close(); // our own context — release it on unmount
    },
    [],
  );

  return { running, beat, pendulumRef, start, stop };
}

/** Resize the accent pattern to `n` beats, keeping existing levels; beat 1 accents. */
export function resizeAccents(prev: Level[], n: number): Level[] {
  return Array.from({ length: n }, (_, i) => prev[i] ?? (i === 0 ? 2 : 1));
}
