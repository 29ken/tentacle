import { describe, expect, it } from "vitest";
import {
  AttackGuard,
  BOW_RMS_MIN,
  CAL_FRAMES,
  CAL_MAX_GAIN,
  CAL_NOISE_MARGIN,
  CAL_TARGET_RMS,
  calibrateMic,
  DYN_ENV_MIN,
  REV_H_FLOOR,
  DYN_MAX_STROKE_S,
  HOP_S,
  PITCH_SEED,
  PitchDefectTracker,
  REV_MIN_FRAMES,
  StrokeTracker,
  fastRevRate,
  score,
  spanForSensitivity,
  type Sample,
} from "./bowScore.ts";

const TUNE = { roughnessSpan: spanForSensitivity(50), gradeBounce: true };

const mk = (over: Partial<Sample>): Sample => ({
  clarity: 0.99,
  rms: 0.05,
  sounding: true,
  brk: false,
  defect: false,
  ...over,
});

describe("AttackGuard", () => {
  it("skips the first frames after each silence, then grades", () => {
    const g = new AttackGuard();
    expect(g.push(false)).toBe(false);
    expect(g.push(true)).toBe(false); // attack frame 1
    expect(g.push(true)).toBe(false); // attack frame 2
    expect(g.push(true)).toBe(true); // steady — graded
    expect(g.push(false)).toBe(false); // silence resets
    expect(g.push(true)).toBe(false); // guard runs again
  });
});

describe("PitchDefectTracker", () => {
  const push = (t: PitchDefectTracker, hz: number) => t.push(hz, 0.99, 0.05);

  it("returns null for unvoiced frames and while seeding", () => {
    const t = new PitchDefectTracker();
    expect(t.push(442, 0.5, 0.05)).toBeNull(); // low clarity
    expect(t.push(442, 0.99, 0.001)).toBeNull(); // silent
    expect(t.push(0, 0.99, 0.05)).toBeNull(); // no pitch
    for (let i = 0; i < PITCH_SEED; i++) expect(push(t, 442)).toBeNull();
    expect(push(t, 442)).toBe(false); // seeded — measured, steady
  });

  it("flags octave flips and large excursions, not honest wobble", () => {
    const t = new PitchDefectTracker();
    for (let i = 0; i < 10; i++) push(t, 442);
    expect(push(t, 884)).toBe(true); // octave flip
    expect(push(t, 442 * 2 ** (30 / 1200))).toBe(false); // +30¢: within fold
    expect(push(t, 442 * 2 ** (80 / 1200))).toBe(true); // +80¢: defect
    expect(push(t, 442)).toBe(false);
  });
});

describe("StrokeTracker", () => {
  // Build an rms sequence of `n` frames around `level` (steady) — a bow stroke.
  const steady = (n: number, level: number) => Array.from({ length: n }, () => level);

  it("splits strokes at deep dips and records core CVs of long strokes", () => {
    const t = new StrokeTracker();
    // three 2.5s steady strokes separated by deep bow-change dips (wide enough to
    // survive the 7-frame smoothing: env min ~0.015 < 60% of the 0.05 peak),
    // trailing silence long enough to close the final stroke
    const dip = steady(8, 0.015);
    const seq = [
      ...steady(120, 0.05), ...dip, ...steady(120, 0.05), ...dip, ...steady(120, 0.05),
      ...steady(10, 0),
    ];
    for (const r of seq) t.push(r);
    expect(t.cvs.length).toBe(3);
    for (const cv of t.cvs) expect(cv).toBeLessThan(0.15); // steady strokes → small CV
  });

  it("reads a swell-fade stroke as much higher CV than a steady one", () => {
    const t = new StrokeTracker();
    // one 3s stroke that swells from near-silence to 8× and fades back (bulge)
    const n = 140;
    const swell = Array.from({ length: n }, (_, i) => 0.01 + 0.07 * Math.sin((Math.PI * i) / n));
    for (const r of [...swell, ...Array.from({ length: 10 }, () => 0)]) t.push(r);
    expect(t.cvs.length).toBe(1);
    expect(t.cvs[0]).toBeGreaterThan(0.15);

    const s = new StrokeTracker();
    for (const r of [...Array.from({ length: n }, () => 0.05), ...Array.from({ length: 10 }, () => 0)])
      s.push(r);
    expect(t.cvs[0]).toBeGreaterThan(s.cvs[0] * 3);
  });

  it("ignores strokes shorter than the minimum duration", () => {
    const t = new StrokeTracker();
    for (const r of [...steady(30, 0.05), 0, 0]) t.push(r); // ~0.6s ≪ 1.5s
    expect(t.cvs.length).toBe(0);
  });

  it("grades the stroke still in progress once it is long enough", () => {
    const t = new StrokeTracker();
    for (const r of steady(30, 0.05)) t.push(r); // ~0.6s — nothing to say yet
    expect(t.liveCvs()).toEqual([]);
    for (const r of steady(60, 0.05)) t.push(r); // now past DYN_MIN_DUR_S, still open
    expect(t.cvs.length).toBe(0); // no dip, so nothing has COMPLETED…
    expect(t.liveCvs().length).toBe(1); // …but the strand can already grade it
    expect(t.liveCvs()[0]).toBeLessThan(0.15); // steady
  });

  it("sees a swell in the open stroke without waiting for a bow change", () => {
    const t = new StrokeTracker();
    const n = 140;
    for (let i = 0; i < n; i++) t.push(0.01 + 0.07 * Math.sin((Math.PI * i) / n));
    expect(t.cvs.length).toBe(0); // the stroke never ended
    expect(t.liveCvs()[0]).toBeGreaterThan(0.15); // and the bulge is caught anyway
  });

  it("closes a dipless stroke at the duration ceiling", () => {
    const t = new StrokeTracker();
    // A legato drone: no dip ever, so only the ceiling can close a stroke.
    for (const r of steady(Math.ceil((DYN_MAX_STROKE_S / HOP_S) * 2.2), 0.05)) t.push(r);
    expect(t.cvs.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the sounding gate", () => {
  it("sits above the pitch worklet's own silence threshold", () => {
    // Under usePitch's RMS_MIN (0.004) the worklet skips detection and reports
    // clarity 0, which this engine reads as broken sound — a gate below it would
    // score quiet bowing as a scratch. This is the floor the gate cannot cross.
    expect(BOW_RMS_MIN).toBeGreaterThan(0.004);
  });

  it("keeps the stroke floor and the hysteresis floor tied to it", () => {
    // Three absolute thresholds, one capture-level assumption. The level cliff
    // happened because only one of them was named, so they must not drift apart.
    expect(DYN_ENV_MIN).toBe(BOW_RMS_MIN);
    expect(REV_H_FLOOR).toBe(BOW_RMS_MIN / 2);
  });

  it("grades a frame that the old 0.01 gate threw away", () => {
    const quiet = 0.006; // Ken's normal bowing lived around here
    const t = new PitchDefectTracker();
    for (let i = 0; i < PITCH_SEED + 4; i++) t.push(440, 0.99, quiet);
    expect(t.push(440, 0.99, quiet)).toBe(false); // measured, not discarded
  });

  it("segments a quiet stroke instead of reading it as silence", () => {
    const t = new StrokeTracker();
    for (const r of [
      ...Array.from({ length: 120 }, () => 0.006),
      ...Array.from({ length: 10 }, () => 0),
    ])
      t.push(r);
    expect(t.cvs.length).toBe(1);
  });
});

describe("fastRevRate", () => {
  it("is zero on flat and slow-swell envelopes", () => {
    expect(fastRevRate(Array.from({ length: 200 }, () => 0.05))).toBe(0);
    // slow bow-change swell: one dip per ~2s — isolated reversals, gap gate rejects
    const swell = Array.from({ length: 400 }, (_, i) => 0.05 + 0.03 * Math.sin(i / 30));
    expect(fastRevRate(swell)).toBe(0);
  });

  it("counts relentless bounce chatter", () => {
    // reversal every 5 frames (~9.4 Hz zigzag — bounce territory)
    const bounce = Array.from({ length: 300 }, (_, i) => (Math.floor(i / 5) % 2 ? 0.08 : 0.02));
    const rate = fastRevRate(bounce);
    expect(rate).toBeGreaterThan(2); // rev/s — craters continuity at span 2.6
  });
});

describe("score", () => {
  const window = (n: number, over: Partial<Sample> = {}) =>
    Array.from({ length: n }, () => mk(over));

  it("returns null with too little sounding material", () => {
    expect(score(window(6), [], TUNE)).toBeNull();
  });

  it("gives a clean steady window a 90+ bow", () => {
    const m = score(window(REV_MIN_FRAMES + 10), [0.12, 0.13, 0.12], TUNE);
    expect(m).not.toBeNull();
    expect(m!.bow).toBeGreaterThanOrEqual(90);
    expect(m!.cleanliness).toBeCloseTo(1, 1);
  });

  it("craters cleanliness on a scratchy window (breaks), not just mean clarity", () => {
    // mostly clean mean, but 20% of graded frames are broken sound
    const samples = window(150).map((s, i) =>
      i % 5 === 0 ? { ...s, clarity: 0.5, brk: true } : s,
    );
    const m = score(samples, [0.12, 0.12, 0.12], TUNE)!;
    expect(m.cleanliness).toBeLessThan(0.5);
    expect(m.bow).toBeLessThan(50);
  });

  it("punishes uneven strokes via the stroke CVs", () => {
    const even = score(window(150), [0.12, 0.12, 0.12], TUNE)!;
    const uneven = score(window(150), [0.55, 0.6, 0.5], TUNE)!;
    expect(uneven.evenness).toBeLessThan(0.5);
    expect(uneven.bow).toBeLessThan(even.bow - 20);
  });

  it("stays neutral on evenness only while there is nothing to measure", () => {
    const cold = score(window(150), [], TUNE)!;
    expect(cold.evenness).toBe(1);
    expect(cold.warm).toBe(false); // and says so, so the tick isn't filed
    // One stroke's worth of envelope IS a measurement — it must be graded, not
    // handed a free 100. Waiting for three completed strokes is what let a smooth
    // bow coast for up to 20s.
    const warm = score(window(150), [0.9], TUNE)!;
    expect(warm.evenness).toBeLessThan(0.1);
    expect(warm.warm).toBe(true);
  });

  it("reports warm only once the bounce strand has enough window too", () => {
    const short = score(window(REV_MIN_FRAMES - 1), [0.12], TUNE)!;
    expect(short.continuity).toBe(1); // neutral = a free 100
    expect(short.warm).toBe(false);
    expect(score(window(REV_MIN_FRAMES), [0.12], TUNE)!.warm).toBe(true);
    // …unless bounce grading is off, in which case it never had to warm up.
    const noBounce = { roughnessSpan: spanForSensitivity(50), gradeBounce: false };
    expect(score(window(REV_MIN_FRAMES - 1), [0.12], noBounce)!.warm).toBe(true);
  });

  it("punishes pitch defects", () => {
    const samples = window(150).map((s, i) => (i % 4 === 0 ? { ...s, defect: true } : s));
    const m = score(samples, [0.12, 0.12, 0.12], TUNE)!;
    expect(m.pitch).toBeLessThan(0.2);
  });

  it("craters continuity on a bouncing envelope when gradeBounce is on", () => {
    const samples = window(200).map((s, i) => ({
      ...s,
      rms: Math.floor(i / 5) % 2 ? 0.08 : 0.02,
      sounding: true,
    }));
    const on = score(samples, [0.12, 0.12, 0.12], TUNE)!;
    const off = score(samples, [0.12, 0.12, 0.12], { ...TUNE, gradeBounce: false })!;
    expect(on.continuity).toBeLessThan(0.3);
    expect(on.bow).toBeLessThan(off.bow);
  });

  it("keeps continuity neutral while the window is short", () => {
    const samples = window(REV_MIN_FRAMES - 20).map((s, i) => ({
      ...s,
      rms: i % 2 ? 0.08 : 0.02,
    }));
    const m = score(samples, [], TUNE)!;
    expect(m.continuity).toBe(1);
  });

  it("ignores silent frames for tone but keeps them in the envelope", () => {
    const samples = [
      ...window(100),
      ...window(60, { clarity: 0, rms: 0.001, sounding: false, brk: null, defect: null }),
    ];
    const m = score(samples, [0.12, 0.12, 0.12], TUNE)!;
    expect(m.cleanliness).toBeCloseTo(1, 1); // silence didn't tank the tone
  });
});

describe("spanForSensitivity", () => {
  it("maps the slider across the calibrated feasible window", () => {
    expect(spanForSensitivity(50)).toBeCloseTo(2.6, 5); // calibrated default
    expect(spanForSensitivity(0)).toBeCloseTo(3.8, 5);
    expect(spanForSensitivity(100)).toBeCloseTo(1.4, 5);
  });
});

describe("calibrateMic", () => {
  /** A calibration window: `frac` of it is bowing at `bow`, the rest is room at `room`. */
  const win = (bow: number, room: number, frac = 0.6, n = CAL_FRAMES) =>
    Array.from({ length: n }, (_, i) => (i < n * frac ? bow : room));

  it("refuses to guess until it has a full window", () => {
    expect(calibrateMic(win(0.01, 1e-4).slice(0, CAL_FRAMES - 1))).toBeNull();
  });

  it("lifts a quiet player to the level the strands were calibrated at", () => {
    const m = calibrateMic(win(0.008, 1e-4))!;
    expect(m.gain).toBeCloseTo(CAL_TARGET_RMS / 0.008, 5);
    expect(m.bowLevel).toBeCloseTo(0.008, 5);
    expect(m.roomLimited).toBe(false);
  });

  it("leaves a player who is already loud enough alone", () => {
    // Never below 1: attenuating a loud player would only move them back toward the
    // floor, and nothing above the gate cares how far above it sits.
    expect(calibrateMic(win(0.5, 1e-4))!.gain).toBe(1);
  });

  it("returns an absolute gain when the frames were already gained", () => {
    // The same player captured through a x4 gain: the input-referred level is
    // unchanged, so the answer must be too.
    const m = calibrateMic(win(0.008 * 4, 1e-4 * 4), 4)!;
    expect(m.bowLevel).toBeCloseTo(0.008, 5);
    expect(m.gain).toBeCloseTo(CAL_TARGET_RMS / 0.008, 5);
  });

  it("waits rather than calibrating off a window with no bow in it", () => {
    // onescratch_A's first seconds are nearly all silence. A fixed-length window with
    // no confidence check would read that as a very quiet player and amplify the room.
    expect(calibrateMic(win(1.4e-4, 1e-4))).toBeNull();
  });

  it("waits when the mic heard essentially nothing at all", () => {
    // The loud/quiet ratio is fine here — it is the absolute level that is hopeless.
    expect(calibrateMic(win(1e-5, 1e-9))).toBeNull();
  });

  it("holds the room under the gate rather than lifting the bow all the way", () => {
    // A noisy room: lifting this player to CAL_TARGET_RMS would take x100, which would
    // put the room floor over the gate — where silence, having no periodic pitch,
    // would be graded as broken sound. Cap at the room instead, and say so.
    const m = calibrateMic(win(0.002, 1e-4))!;
    expect(m.roomLimited).toBe(true);
    expect(m.gain).toBeCloseTo(BOW_RMS_MIN / CAL_NOISE_MARGIN / 1e-4, 5);
    expect(m.roomLevel * m.gain).toBeLessThan(BOW_RMS_MIN);
    expect(m.gain).toBeLessThan(CAL_TARGET_RMS / 0.002);
  });

  it("never exceeds the ceiling", () => {
    expect(calibrateMic(win(0.0006, 0))!.gain).toBe(CAL_MAX_GAIN);
  });

  it("is scale-invariant in the sense the gain exists to provide", () => {
    // The same bowing captured 18 dB quieter must land on the same post-gain level —
    // that equality IS the fix: every strand downstream is a ratio, so once the
    // operating point matches, the score does too. (18 dB, not more, because past
    // CAL_MAX_GAIN the ceiling binds and invariance stops — deliberately: a player
    // that far down is still lifted ~20 dB clear of the gate, just not to target.)
    const loud = calibrateMic(win(0.1, 1e-3))!;
    const quiet = calibrateMic(win(0.1 / 8, 1e-3 / 8))!;
    expect(quiet.bowLevel * quiet.gain).toBeCloseTo(loud.bowLevel * loud.gain, 5);
  });
});
