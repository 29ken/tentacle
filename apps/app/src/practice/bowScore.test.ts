import { describe, expect, it } from "vitest";
import {
  AttackGuard,
  BOW_GATE_MIN,
  BOW_RMS_MIN,
  NOISE_MULT,
  noiseGate,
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

describe("noiseGate", () => {
  const room = (level: number, n = 70) => Array.from({ length: n }, () => level);

  it("drops the gate onto a quiet room instead of the calibrated default", () => {
    // The band where the gate actually tracks the room is narrow — bounded above by
    // BOW_RMS_MIN and below by BOW_GATE_MIN, so ~6 dB. Outside it the clamps win.
    const g = noiseGate(room(0.0018));
    expect(g).toBeLessThan(BOW_RMS_MIN); // the whole point: a quiet capture is gradeable
    expect(g).toBeGreaterThan(BOW_GATE_MIN);
    expect(g).toBeCloseTo(0.0018 * NOISE_MULT, 6);
  });

  it("never gates below the pitch worklet's own silence threshold", () => {
    // Under usePitch's RMS_MIN the worklet reports clarity 0, which this engine
    // reads as broken sound — gating below it would score quiet bowing as scratch.
    expect(noiseGate(room(0.00001))).toBe(BOW_GATE_MIN);
    expect(noiseGate(room(0.0004))).toBe(BOW_GATE_MIN); // 0.0004x4 would be 0.0016
    expect(BOW_GATE_MIN).toBeGreaterThan(0.004);
  });

  it("never raises the gate above the calibrated default", () => {
    // If the player is already bowing when the take starts, the "room" reads loud.
    // The clamp pins the gate and the take behaves exactly as it did before.
    expect(noiseGate(room(0.09))).toBe(BOW_RMS_MIN);
  });

  it("falls back to the default when there is no room sample", () => {
    expect(noiseGate([])).toBe(BOW_RMS_MIN);
    expect(noiseGate([0.0001, 0.0001])).toBe(BOW_RMS_MIN); // too few frames to trust
  });

  it("is unmoved by a stray loud frame in the room sample", () => {
    const withClank = [...room(0.0018, 69), 0.4]; // a chair scrape during calibration
    expect(noiseGate(withClank)).toBeCloseTo(noiseGate(room(0.0018)), 6);
  });
});

describe("gate-aware thresholds", () => {
  it("lets a quiet take clear the pitch tracker at its own gate", () => {
    const quiet = 0.006; // under BOW_RMS_MIN, over BOW_GATE_MIN
    const dflt = new PitchDefectTracker();
    const gated = new PitchDefectTracker(BOW_GATE_MIN);
    for (let i = 0; i < PITCH_SEED + 4; i++) {
      dflt.push(440, 0.99, quiet);
      gated.push(440, 0.99, quiet);
    }
    // The default gate throws every one of these frames away…
    expect(dflt.push(440, 0.99, quiet)).toBeNull();
    // …while a take calibrated to a quiet room measures them.
    expect(gated.push(440, 0.99, quiet)).toBe(false);
  });

  it("segments strokes at a quiet take's own envelope floor", () => {
    const quiet = 0.006;
    const seq = [
      ...Array.from({ length: 120 }, () => quiet),
      ...Array.from({ length: 10 }, () => 0),
    ];
    const dflt = new StrokeTracker();
    const gated = new StrokeTracker(BOW_GATE_MIN);
    for (const r of seq) {
      dflt.push(r);
      gated.push(r);
    }
    expect(dflt.cvs.length).toBe(0); // the whole stroke read as silence
    expect(gated.cvs.length).toBe(1); // graded as the stroke it is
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
