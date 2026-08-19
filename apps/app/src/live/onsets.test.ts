import { describe, expect, it } from "vitest";
import {
  CUE_DELAY_MS,
  MAX_CLOCK_CORRECTION_MS,
  REFERENCE_CLICK_OFFSET_MS,
  clockCorrectionMs,
  detectOnsets,
  matchOnsetTimings,
  matchWindowMs,
  measureClickOffsetMs,
  type Onset,
  type OnsetCue,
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
    // The onset is the envelope's TURNING POINT (beat 1.04 here), not where the
    // rise finally clears riseRatio: a real bow change climbs back slowly, so
    // the crossing can trail the bow by most of a beat.
    const frames = [
      ...note(0, 25, 440),
      ...seg(1, 1, { rms: 0.02 }), // bow change: brief aperiodic dip, not silence
      ...seg(1.04, 1, { rms: 0.012 }), // ← the turn
      ...seg(1.08, 1, { rms: 0.02 }),
      ...note(1.12, 25, 440),
    ];
    const onsets = detectOnsets(frames);
    expect(onsets).toHaveLength(2);
    expect(onsets[1].cue).toBe("reattack");
    expect(onsets[1].beat).toBeCloseTo(1.04, 5);
    expect(onsets[1].hz).toBeCloseTo(440, 0);
  });

  it("tags each onset with the cue that fired it", () => {
    const attack = detectOnsets([...silence(0, 10), ...note(0.4, 30, 440)]);
    expect(attack.map((o) => o.cue)).toEqual(["attack"]);
    const legato = detectOnsets([...note(0, 25, 440), ...note(1, 25, 494)]);
    expect(legato.map((o) => o.cue)).toEqual(["attack", "pitch"]);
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

/** An onset as the DETECTOR emits it: `beat` is where the cue fired, which sits
 *  CUE_DELAY_MS from the note's real start. Tests below build the detector's
 *  view of a take played a known amount off, then assert that amount comes back. */
const on = (beat: number, hz: number, cue: OnsetCue): Onset => ({ beat, hz, cue });
/** The cue's lag expressed in beats at this suite's 120 bpm (500 ms/beat). */
const lag = (cue: OnsetCue) => CUE_DELAY_MS[cue] / 500;

describe("matchOnsetTimings", () => {
  it("times an on-time take at ~0 whichever cue fired", () => {
    // Every note played dead on its beat: the attack cue stamps it 70 ms early,
    // the pitch cue 45 ms late. Uncorrected that alone reads as a sloppy take.
    const tl = timelineOf([A4, B4, C5]);
    const onsets: Onset[] = [
      on(0 + lag("attack"), 440, "attack"),
      on(1 + lag("pitch"), 494, "pitch"),
      on(2 + lag("reattack"), 523, "reattack"),
    ];
    expect(matchOnsetTimings(tl, 440, onsets)).toEqual([0, 0, 0]);
  });

  it("debiases each cue by its own detection lag", () => {
    // The SAME instant read by three cues must yield the same verdict — the
    // whole point of CUE_DELAY_MS. Raw, these three differ by 115 ms.
    const tl = timelineOf([A4, B4, C5]);
    const cues: OnsetCue[] = ["attack", "pitch", "reattack"];
    const hz = [440, 494, 523];
    const onsets = cues.map((c, i) => on(i + 0.2 + lag(c), hz[i], c));
    expect(matchOnsetTimings(tl, 440, onsets)).toEqual([100, 100, 100]);
  });

  it("measures REPEATED notes played late — invisible to pitch carryover", () => {
    const tl = timelineOf([A4, A4, A4, A4]);
    const onsets: Onset[] = [0, 1, 2, 3].map((b, i) => {
      const cue: OnsetCue = i === 0 ? "attack" : "reattack"; // bow changes, one pitch
      return on(b + 0.25 + lag(cue), 440, cue);
    });
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t).toEqual([125, 125, 125, 125]); // +0.25 beat at 500 ms/beat
  });

  it("measures an early entry after a rest as negative", () => {
    const tl = timelineOf([A4, "rest", B4]);
    const onsets: Onset[] = [
      on(0 + lag("attack"), 440, "attack"),
      // came in 0.3 beat before the written beat 2 — an entry after silence, so
      // the attack cue, which fires early and must not be read as "even earlier".
      on(1.7 + lag("attack"), 494, "attack"),
    ];
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t[0]).toBe(0);
    expect(t[1]).toBeNull(); // the rest
    expect(t[2]).toBe(-150);
  });

  it("never lets one onset serve two notes (monotone consumption)", () => {
    const tl = timelineOf([A4, A4]);
    const onsets: Onset[] = [
      on(0.35, 440, "reattack"), // one dragged onset inside BOTH notes' windows
      on(1.4, 440, "reattack"),
    ];
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t[0]).toBe(200);
    expect(t[1]).toBe(225); // must take the SECOND onset, not reuse the first
  });

  it("skips an onset whose pitch is another note entirely", () => {
    const tl = timelineOf([A4]);
    const onsets: Onset[] = [on(0.1, 660, "pitch")]; // ~700¢ off — not this note
    expect(matchOnsetTimings(tl, 440, onsets)).toEqual([null]);
  });

  it("shares one onset across chord siblings at the same beat", () => {
    const tl = timelineOf([A4, C5]);
    tl.notes[1].beatStart = 0; // double stop: both start on beat 0
    // Pitch never settled (hz 0) → time-only; played 100 ms late.
    const onsets: Onset[] = [on(0.2 + lag("attack"), 0, "attack")];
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
    const onsets: Onset[] = Array.from({ length: 16 }, (_, i) =>
      on(i * 0.96 + lag("pitch"), 440, "pitch"),
    );
    const t = matchOnsetTimings(tl, 440, onsets);
    expect(t.every((x) => x != null)).toBe(true);
    expect(t[15]).toBe(-300); // 15 beats × 0.04 × 500 ms
    const r = summarizeTiming(t, tl.notes.map((n) => n.beatStart))!;
    expect(r.trendMsPerBeat).toBeLessThanOrEqual(-15);
    expect(r.earlyCount).toBeGreaterThan(5);
    expect(r.lateCount).toBe(0);
  });
});

describe("measureClickOffsetMs", () => {
  const BEAT_MS = 500;
  /** A count-in whose clicks land `offBeats` from their scheduled beats. */
  function countIn(offBeats: number, beats = [-4, -3, -2, -1]): RawFrame[] {
    const out: RawFrame[] = [];
    for (let b = -4.4; b < -0.15; b += HOP) {
      const click = beats.some((k) => Math.abs(b - (k + offBeats)) < 0.06);
      out.push(...seg(b, 1, { rms: click ? 0.0015 : 0.0001 }));
    }
    return out;
  }

  it("reads the clicks' offset off the grading clock", () => {
    // Clicks heard 0.1 beat (50 ms) after they were scheduled.
    const got = measureClickOffsetMs(countIn(0.1), 4, BEAT_MS);
    expect(got).not.toBeNull();
    expect(Math.abs(got! - 50)).toBeLessThan(15);
  });

  it("returns null when the mic never heard them (headphones)", () => {
    const silent: RawFrame[] = [];
    for (let b = -4.4; b < -0.15; b += HOP) silent.push(...seg(b, 1, { rms: 0.0001 }));
    expect(measureClickOffsetMs(silent, 4, BEAT_MS)).toBeNull();
  });

  it("needs more than a couple of clicks to speak", () => {
    expect(measureClickOffsetMs(countIn(0.1, [-2, -1]), 4, BEAT_MS)).toBeNull();
  });

  it("ignores a long sound over the count-in (the player warming up)", () => {
    // One click plus a continuous bow through the whole count-in: the run is far
    // longer than a window, so it must not be mistaken for the click grid.
    const frames: RawFrame[] = [];
    for (let b = -4.4; b < -0.15; b += HOP) frames.push(...seg(b, 1, { rms: 0.02 }));
    expect(measureClickOffsetMs(frames, 4, BEAT_MS)).toBeNull();
  });

  it("corrects only the DEVIATION from the calibration reference", () => {
    // The device the cue constants were fitted on changes nothing…
    expect(clockCorrectionMs(REFERENCE_CLICK_OFFSET_MS)).toBe(0);
    // …a route 100 ms further out has those 100 ms taken off its player…
    expect(clockCorrectionMs(REFERENCE_CLICK_OFFSET_MS + 100)).toBe(100);
    // …a take that heard nothing keeps the constants alone…
    expect(clockCorrectionMs(null)).toBe(0);
    // …and a wild measurement is capped rather than trusted.
    expect(clockCorrectionMs(REFERENCE_CLICK_OFFSET_MS + 900)).toBe(MAX_CLOCK_CORRECTION_MS);
  });

  it("takes the measured clock off every note's timing", () => {
    // A device 100 ms slower than the reference: an on-time take reads +100 raw.
    const tl = timelineOf([A4, B4, C5]);
    const onsets: Onset[] = [0, 1, 2].map((b) =>
      on(b + lag("pitch") + 100 / 500, [440, 494, 523][b], "pitch"),
    );
    expect(matchOnsetTimings(tl, 440, onsets)).toEqual([100, 100, 100]);
    expect(matchOnsetTimings(tl, 440, onsets, 100)).toEqual([0, 0, 0]);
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
