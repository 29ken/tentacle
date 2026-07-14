import { describe, expect, it } from "vitest";
import {
  detectOnsets,
  matchOnsetTimings,
  matchWindowMs,
  type Onset,
  type RawFrame,
} from "./onsets.ts";
import { summarizeTiming } from "./liveMetrics.ts";
import type { PlayTimeline, TimelineNote } from "./timeline.ts";

/** Analysis hop length in beats — ~21 ms at 120 bpm, like the real pipeline. */
const HOP = 0.04;

/** `n` frames starting at `beat0`, one per hop. hz=0 → unvoiced. */
function seg(
  beat0: number,
  n: number,
  { hz = 0, rms = 0.001, cents = 0 }: { hz?: number; rms?: number; cents?: number } = {},
): RawFrame[] {
  const out: RawFrame[] = [];
  for (let i = 0; i < n; i++) {
    const fHz = hz > 0 ? hz * Math.pow(2, cents / 1200) : 0;
    out.push({
      beat: beat0 + i * HOP,
      hz: fHz,
      clarity: hz > 0 ? 0.95 : 0,
      rms,
      voiced: hz > 0,
    });
  }
  return out;
}

const silence = (beat0: number, n: number) => seg(beat0, n, { rms: 0.001 });
const note = (beat0: number, n: number, hz: number, rms = 0.05) => seg(beat0, n, { hz, rms });

describe("detectOnsets", () => {
  it("marks a note starting after silence (attack)", () => {
    const frames = [...silence(0, 10), ...note(0.4, 30, 440)];
    const onsets = detectOnsets(frames);
    expect(onsets).toHaveLength(1);
    expect(onsets[0].beat).toBeCloseTo(0.4, 5);
    expect(onsets[0].hz).toBeCloseTo(440, 0);
  });

  it("marks a legato pitch change (no gap, no rms dip)", () => {
    const frames = [...note(0, 25, 440), ...note(1, 25, 494)]; // A4 → B4, ~200¢
    const onsets = detectOnsets(frames);
    expect(onsets).toHaveLength(2);
    expect(onsets[1].beat).toBeCloseTo(1, 5);
    expect(onsets[1].hz).toBeCloseTo(494, 0);
  });

  it("marks a bow re-attack on a REPEATED note (rms dip-and-rise, same pitch)", () => {
    // The pitch-based cues are blind to this — the whole point of the rms track.
    const frames = [
      ...note(0, 25, 440),
      ...seg(1, 3, { rms: 0.015 }), // bow change: brief aperiodic dip, not silence
      ...note(1.12, 25, 440),
    ];
    const onsets = detectOnsets(frames);
    expect(onsets).toHaveLength(2);
    expect(onsets[1].beat).toBeCloseTo(1.12, 5);
    expect(onsets[1].hz).toBeCloseTo(440, 0);
  });

  it("does not fire on vibrato", () => {
    const frames: RawFrame[] = [];
    for (let i = 0; i < 60; i++) {
      frames.push(
        ...seg(i * HOP, 1, { hz: 440, rms: 0.05, cents: 25 * Math.sin(i / 2) }),
      );
    }
    expect(detectOnsets(frames)).toHaveLength(1); // just the initial attack
  });

  it("ignores a lone wrong-pitch glitch frame", () => {
    const frames = [...note(0, 20, 440), ...note(0.8, 1, 660), ...note(0.84, 20, 440)];
    expect(detectOnsets(frames)).toHaveLength(1);
  });

  it("stays armed through a soft swell (hysteresis band)", () => {
    const frames = [
      ...silence(0, 8),
      ...seg(0.32, 2, { rms: 0.005 }), // swell through the band must not disarm
      ...note(0.4, 25, 440),
    ];
    const onsets = detectOnsets(frames);
    expect(onsets).toHaveLength(1);
    expect(onsets[0].beat).toBeCloseTo(0.4, 5);
  });
});

/** Quarter-note timeline at 120 bpm (500 ms/beat). "rest" entries are rests. */
function timelineOf(names: (string | { name: string; hz: number })[]): PlayTimeline {
  const notes: TimelineNote[] = names.map((n, i) => {
    const isRest = n === "rest";
    const hz = typeof n === "object" ? n.hz : 0;
    return {
      name: isRest ? "rest" : typeof n === "object" ? n.name : n,
      display: isRest ? "—" : typeof n === "object" ? n.name : n,
      beatStart: i,
      durationBeats: 1,
      isRest,
      ...(hz > 0 ? { targetHz440: hz } : {}),
    };
  });
  return {
    title: "t",
    bpm: 120,
    notes,
    totalBeats: names.length,
    beatsPerMeasure: 4,
    pickupBeats: 0,
  };
}

const A4 = { name: "A4", hz: 440 };
const B4 = { name: "B4", hz: 493.88 };
const C5 = { name: "C5", hz: 523.25 };

describe("matchOnsetTimings", () => {
  it("times every note of an on-time take at ~0", () => {
    const tl = timelineOf([A4, B4, C5]);
    const onsets: Onset[] = [
      { beat: 0.02, hz: 440 },
      { beat: 1.01, hz: 494 },
      { beat: 2.03, hz: 523 },
    ];
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t.map((x) => x != null && Math.abs(x) < 30)).toEqual([true, true, true]);
  });

  it("measures REPEATED notes played late — invisible to pitch carryover", () => {
    const tl = timelineOf([A4, A4, A4, A4]);
    const onsets: Onset[] = [0, 1, 2, 3].map((b) => ({ beat: b + 0.25, hz: 440 }));
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t).toEqual([125, 125, 125, 125]); // +0.25 beat at 500 ms/beat
  });

  it("measures an early entry after a rest as negative", () => {
    const tl = timelineOf([A4, "rest", B4]);
    const onsets: Onset[] = [
      { beat: 0, hz: 440 },
      { beat: 1.7, hz: 494 }, // came in 0.3 beat before the written beat 2
    ];
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t[0]).toBe(0);
    expect(t[1]).toBeNull(); // the rest
    expect(t[2]).toBe(-150);
  });

  it("never lets one onset serve two notes (monotone consumption)", () => {
    const tl = timelineOf([A4, A4]);
    const onsets: Onset[] = [
      { beat: 0.3, hz: 440 }, // one dragged onset near both windows
      { beat: 1.4, hz: 440 },
    ];
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t[0]).toBe(150);
    expect(t[1]).toBe(200); // must take the SECOND onset, not reuse the first
  });

  it("skips an onset whose pitch is another note entirely", () => {
    const tl = timelineOf([A4]);
    const onsets: Onset[] = [{ beat: 0.1, hz: 660 }]; // ~700¢ off — not this note
    expect(matchOnsetTimings(tl, 440, onsets)).toEqual([null]);
  });

  it("shares one onset across chord siblings at the same beat", () => {
    const tl = timelineOf([A4, C5]);
    tl.notes[1].beatStart = 0; // double stop: both start on beat 0
    const onsets: Onset[] = [{ beat: 0.2, hz: 0 }]; // pitch never settled → time-only
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t[0]).toBe(100);
    expect(t[1]).toBe(100);
  });

  it("caps the search window for long notes", () => {
    expect(matchWindowMs(4000)).toBe(700);
    expect(matchWindowMs(100)).toBe(120);
  });

  it("follows a steadily rushing player past any fixed window", () => {
    // 16 quarters, each played 4% faster than the click: cumulative drift
    // reaches −320 ms — beyond the ±375 ms window only if it were centred on
    // the raw grid the whole way. The drift-tracking centre must keep matching
    // and report absolute offsets that keep growing (→ trend = rushing).
    const tl = timelineOf(Array.from({ length: 16 }, () => A4));
    const onsets: Onset[] = Array.from({ length: 16 }, (_, i) => ({
      beat: i * 0.96,
      hz: 440,
    }));
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t.every((x) => x != null)).toBe(true);
    expect(t[15]).toBe(-300); // 15 beats × 0.04 × 500 ms
    const r = summarizeTiming(t, tl.notes.map((n) => n.beatStart))!;
    expect(r.trendMsPerBeat).toBeLessThanOrEqual(-15);
    expect(r.earlyCount).toBeGreaterThan(5);
    expect(r.lateCount).toBe(0);
  });
});

describe("summarizeTiming drift trend", () => {
  it("reports a dragging take's slope in ms/beat", () => {
    // 12 quarter notes drifting +20 ms per beat: 0, 20, … 220.
    const timings = Array.from({ length: 12 }, (_, i) => i * 20);
    const beats = timings.map((_, i) => i);
    const r = summarizeTiming(timings, beats)!;
    expect(r.trendMsPerBeat).toBe(20);
    expect(r.lateCount).toBeGreaterThan(0);
  });

  it("stays null for steady scatter and when beats are not supplied", () => {
    // Alternating well past TIMING_OFF_MS (120) so a summary is produced, but with
    // no net direction — the trend must not read it as rushing or dragging.
    const timings = [150, -150, -150, 150, 150, -150, -150, 150];
    const beats = timings.map((_, i) => i);
    expect(summarizeTiming(timings, beats)!.trendMsPerBeat).toBeNull();
    expect(summarizeTiming(timings)!.trendMsPerBeat).toBeNull();
  });
});
