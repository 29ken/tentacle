/**
 * The transport clock through a repeat.
 *
 * The bug this pins down: the elapsed time used to be *inferred from which note was
 * sounding* (the UI read the note's notation beat). So on a repeat it followed the cursor
 * BACKWARDS — the cursor belongs back at the repeated bar, the clock does not — and it only
 * moved at note onsets, stepping in note-sized jerks instead of running smoothly.
 *
 * `onTime` now reads the audio clock instead, so it must be monotonic and cover the whole
 * PERFORMANCE (a piece whose first half repeats plays longer than it is written) while
 * `onIndex` still rewinds to the repeated notes.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { playMelody } from "./melodyPlayer.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";

// The melody player's output is routed through the ring/silent gate, which probes real
// media elements — irrelevant here, so route straight to the destination.
vi.mock("../audio/silentGate.ts", () => ({
  gatedDestination: (ctx: { destination: unknown }) => ctx.destination,
}));

/** An AudioParam-shaped stub: the player only ever writes to these. */
const param = () => ({
  value: 0,
  setValueAtTime() {},
  linearRampToValueAtTime() {},
  exponentialRampToValueAtTime() {},
});

/** One stub node standing in for every node type the player builds. */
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
  threshold: param(),
  knee: param(),
  ratio: param(),
  attack: param(),
  release: param(),
});

class FakeCtx {
  state = "running";
  sampleRate = 48000;
  currentTime = 0; // WE advance this — the clock under test reads it
  destination = node();
  createGain = node;
  createBiquadFilter = node;
  createOscillator = node;
  createBufferSource = node;
  createDynamicsCompressor = node;
  createBuffer(_ch: number, len: number) {
    return { getChannelData: () => new Float32Array(len) };
  }
  resume() {
    return Promise.resolve();
  }
  close() {
    return Promise.resolve();
  }
}

// Manual requestAnimationFrame so the clock is driven deterministically, not by wall time.
let frames: Array<() => void> = [];
const pumpFrames = () => {
  const due = frames;
  frames = [];
  for (const cb of due) cb();
};

beforeEach(() => {
  vi.useFakeTimers();
  frames = [];
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    frames.push(cb);
    return frames.length;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function note(beatStart: number): TimelineNote {
  return {
    name: "A4",
    display: "A4",
    beatStart,
    durationBeats: 1,
    isRest: false,
    targetHz440: 440,
  };
}

/** 4 written beats at 60 bpm (1 s/beat), the whole thing played TWICE = 8 s of music. */
const repeated: PlayTimeline = {
  title: "Repeat",
  bpm: 60,
  notes: [note(0), note(1), note(2), note(3)],
  totalBeats: 4,
  beatsPerMeasure: 4,
  pickupBeats: 0,
  segments: [
    [0, 4],
    [0, 4],
  ],
};

/** Play it through, sampling the clock; returns every reported time, note index and
 *  cursor beat. */
function playThrough(startSec?: number) {
  const ctx = new FakeCtx() as unknown as AudioContext;
  const times: number[] = [];
  const indices: number[] = [];
  const beats: number[] = [];
  playMelody(repeated, {
    ctx,
    a4: 440,
    startSec,
    onTime: (s) => times.push(s),
    onIndex: (i) => indices.push(i),
    onBeat: (b) => beats.push(b),
  });
  // Advance the audio clock and the timers together, pumping animation frames as we go.
  for (let ms = 0; ms <= 9500; ms += 50) {
    (ctx as unknown as FakeCtx).currentTime = ms / 1000;
    pumpFrames();
    vi.advanceTimersByTime(50);
  }
  pumpFrames();
  return { times, indices, beats };
}

describe("playback clock through a repeat", () => {
  it("never runs backwards when the music repeats", () => {
    const { times } = playThrough();
    expect(times.length).toBeGreaterThan(20); // it ticks continuously, not once per note
    for (let i = 1; i < times.length; i++) {
      expect(times[i]).toBeGreaterThanOrEqual(times[i - 1]);
    }
  });

  it("counts the whole PERFORMANCE, not the written length", () => {
    const { times } = playThrough();
    // The written score is 4 beats = 4 s; played twice it runs 8 s. The old note-derived
    // clock could never exceed the written length — it reset to 0 on the repeat.
    expect(Math.max(...times)).toBeCloseTo(8, 1);
    expect(times.some((t) => t > 4.5)).toBe(true);
  });

  it("advances smoothly between notes, not only on note onsets", () => {
    const { times } = playThrough();
    // Notes land 1 s apart; a note-driven clock would only ever report ~8 distinct values.
    const distinct = new Set(times.map((t) => t.toFixed(2)));
    expect(distinct.size).toBeGreaterThan(30);
    // …and no single step may be as coarse as a note.
    const steps = times.slice(1).map((t, i) => t - times[i]);
    expect(Math.max(...steps)).toBeLessThan(0.5);
  });

  it("still sends the CURSOR back to the repeated bar", () => {
    const { indices } = playThrough();
    // The clock moves on; the score cursor is what rewinds (index 0 sounds twice).
    expect(indices).toEqual([0, 1, 2, 3, 0, 1, 2, 3]);
  });

  it("moves the cursor beat THROUGH a note, not just at its onsets", () => {
    // What a tie hangs on. Two written noteheads sound as ONE merged note (the score
    // pipeline strips ties before this ever sees them), so a beat reported per note can
    // only ever name the first head and the cursor parks there for the whole sustain. A
    // beat that keeps counting between onsets is what lets the viewer walk it onto the
    // second head, which the score still has an entry for.
    const { beats } = playThrough();
    const distinct = new Set(beats.map((b) => b.toFixed(2)));
    expect(distinct.size).toBeGreaterThan(30); // not the 8 values the note list can offer
    expect(beats.filter((b) => b > 0.05 && b < 0.95).length).toBeGreaterThan(5); // mid-note
  });

  it("rewinds the cursor beat at the repeat while the clock runs on", () => {
    const { times, beats } = playThrough();
    // The cursor beat is a NOTATION beat: it never leaves the written 4 bars…
    expect(Math.max(...beats)).toBeLessThan(4.2);
    // …and drops back when the repeat starts again, where the elapsed time cannot.
    expect(beats.some((b, i) => i > 0 && b < beats[i - 1] - 0.5)).toBe(true);
    expect(Math.max(...times)).toBeCloseTo(8, 1);
  });

  it("reports the cursor inside the REPEATED bars after a seek into the second pass", () => {
    const { beats } = playThrough(5); // 1 s into the repeat
    expect(beats[0]).toBeCloseTo(1, 1); // the written beat 1, not performance beat 5
    expect(Math.max(...beats)).toBeLessThan(4.2);
  });

  it("seeks by time INTO the second pass, not back to the first", () => {
    // 5 s in = 1 s into the repeat. Seeking by notation beat could only restart the first
    // pass (and the clock would lurch back to 1 s); on the performance clock it resumes at 5.
    const { times, indices } = playThrough(5);
    expect(times[0]).toBeCloseTo(5, 2);
    expect(indices[0]).toBe(1); // the repeat's second note, not the first pass's
    expect(indices).toEqual([1, 2, 3]); // and it plays out the repeat only
  });
});
