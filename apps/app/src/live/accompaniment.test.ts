import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ACCOMPANIMENT, needsHeadphones, startAccompaniment } from "./accompaniment.ts";
import { ACCOMPANIMENT_DEFAULT_ON } from "./accompanimentParts.ts";
import type { PlayTimeline } from "./timeline.ts";

// The clicks route through the ring/silent gate, which probes real media elements —
// irrelevant here, so send them straight to the destination (as melodyClock.test does).
vi.mock("../audio/silentGate.ts", () => ({
  gatedDestination: (ctx: { destination: unknown }) => ctx.destination,
}));

const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
});

const node = () => ({
  connect(dest: unknown) {
    return dest;
  },
  disconnect() {},
  start() {},
  stop() {},
  type: "",
  buffer: null as unknown,
  gain: param(),
  frequency: param(),
  detune: param(),
  Q: param(),
});

/** A FakeCtx that counts the oscillators built — one per scheduled click. WE advance
 *  `currentTime`, so how much has been scheduled is a direct read of how far the pump
 *  has streamed. */
class FakeCtx {
  state = "running";
  sampleRate = 48000;
  currentTime = 0;
  oscillators = 0;
  destination = node();
  createGain = node;
  createBiquadFilter = node;
  createBufferSource = node;
  createBuffer(_ch: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  createOscillator = () => {
    this.oscillators++;
    return node();
  };
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

function metronomeTimeline(beats: number): PlayTimeline {
  return {
    title: "Long",
    bpm: 120,
    notes: [],
    totalBeats: beats,
    beatsPerMeasure: 4,
    pickupBeats: 0,
    segments: [[0, beats]],
  };
}

describe("accompaniment options", () => {
  it("defaults to metronome only (speaker-safe)", () => {
    expect(DEFAULT_ACCOMPANIMENT).toEqual({
      metronome: true,
      melody: false,
      accompaniment: ACCOMPANIMENT_DEFAULT_ON,
    });
    // The multi-part accompaniment defaults OFF (headphone-gated — see the knob).
    expect(ACCOMPANIMENT_DEFAULT_ON).toBe(false);
  });

  it("metronome alone does not need headphones", () => {
    expect(needsHeadphones({ metronome: true, melody: false, accompaniment: false })).toBe(false);
  });

  it("the melody guide needs headphones (mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: true, accompaniment: false })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: true, accompaniment: false })).toBe(true);
  });

  it("the multi-part accompaniment needs headphones too (same mic-bleed guard)", () => {
    expect(needsHeadphones({ metronome: true, melody: false, accompaniment: true })).toBe(true);
    expect(needsHeadphones({ metronome: false, melody: false, accompaniment: true })).toBe(true);
  });
});

describe("scheduling streams off one look-ahead pump", () => {
  afterEach(() => vi.useRealTimers());

  it("does not build the whole take's metronome inside the Play tap", async () => {
    vi.useFakeTimers();
    const ctx = new FakeCtx();
    // 200 beats + a 4-beat count-in = 204 clicks; at 120 bpm the take runs ~102 s.
    await startAccompaniment(metronomeTimeline(200), {
      bpm: 120,
      a4: 440,
      countInBeats: 4,
      options: { metronome: true, melody: false, accompaniment: false },
      ctx: ctx as unknown as AudioContext,
    });
    // At the tap (currentTime 0) only the first ~0.5 s window is scheduled, not all 204.
    expect(ctx.oscillators).toBeLessThan(10);
    // As the clock runs on, the rest stream in off the interval.
    ctx.currentTime = 200; // past the end of the take
    vi.advanceTimersByTime(100);
    expect(ctx.oscillators).toBeGreaterThan(200);
    expect(ctx.oscillators).toBeLessThanOrEqual(204);
  });

  it("clears the pump on dispose so no more clicks are scheduled", async () => {
    vi.useFakeTimers();
    const ctx = new FakeCtx();
    const handle = await startAccompaniment(metronomeTimeline(200), {
      bpm: 120,
      a4: 440,
      countInBeats: 4,
      options: { metronome: true, melody: false, accompaniment: false },
      ctx: ctx as unknown as AudioContext,
    });
    const afterTap = ctx.oscillators;
    handle.dispose();
    ctx.currentTime = 200;
    vi.advanceTimersByTime(500);
    expect(ctx.oscillators).toBe(afterTap); // nothing more scheduled after dispose
  });
});
