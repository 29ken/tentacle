import { describe, expect, it } from "vitest";
import {
  chordVoiceScale,
  durationLoudnessGain,
  dynamicGain,
  gridFor,
  scheduleEventsFrom,
  SYNTH_FALLBACK_MATCH,
  vibratoDepthFor,
  vibratoOnsetSec,
  voiceDetunes,
  voiceEnvelope,
} from "./melodyPlayer.ts";
import type { SampleGrid } from "./sampler.ts";
import { buildPlayPlan, type PlayTimeline, type TimelineNote } from "./timeline.ts";

function note(beatStart: number, durationBeats: number, isRest = false): TimelineNote {
  return {
    name: isRest ? "rest" : "A4",
    display: isRest ? "—" : "A4",
    beatStart,
    durationBeats,
    isRest,
  };
}

function timeline(notes: TimelineNote[], segments?: [number, number][]): PlayTimeline {
  const totalBeats = notes.reduce((m, n) => Math.max(m, n.beatStart + n.durationBeats), 0);
  return { title: "T", bpm: 120, notes, totalBeats, beatsPerMeasure: 4, pickupBeats: 0, segments };
}

// [A4 1 beat] [rest 1] [A4 2 beats] [A4 1 beat]  → totalBeats 5
const NOTES = [note(0, 1), note(1, 1, true), note(2, 2), note(4, 1)];

describe("buildPlayPlan", () => {
  it("no segments: non-rest notes straight through, playBeat == notationBeat", () => {
    expect(buildPlayPlan(timeline(NOTES))).toEqual([
      { index: 0, playBeat: 0, notationBeat: 0, durationBeats: 1 },
      { index: 2, playBeat: 2, notationBeat: 2, durationBeats: 2 },
      { index: 3, playBeat: 4, notationBeat: 4, durationBeats: 1 },
    ]);
  });

  it("repeats: a span replays earlier notes later on the clock, keeping their notation beat", () => {
    // Play beats [0,2) then [0,5): the first note sounds again, and the cursor
    // (notationBeat) jumps back to 0 on the repeat.
    const plan = buildPlayPlan(timeline(NOTES, [[0, 2], [0, 5]]));
    expect(plan).toEqual([
      { index: 0, playBeat: 0, notationBeat: 0, durationBeats: 1 }, // first pass
      { index: 0, playBeat: 2, notationBeat: 0, durationBeats: 1 }, // repeat: back to beat 0
      { index: 2, playBeat: 4, notationBeat: 2, durationBeats: 2 },
      { index: 3, playBeat: 6, notationBeat: 4, durationBeats: 1 },
    ]);
  });
});

describe("scheduleEventsFrom (seek scheduling on the performance clock)", () => {
  const plan = buildPlayPlan(timeline(NOTES));

  it("from the top: every note at its own offset, full length", () => {
    expect(scheduleEventsFrom(plan, 0)).toEqual([
      { index: 0, offsetBeats: 0, durationBeats: 1 },
      { index: 2, offsetBeats: 2, durationBeats: 2 },
      { index: 3, offsetBeats: 4, durationBeats: 1 },
    ]);
  });

  it("seeking to a note boundary drops everything already played", () => {
    expect(scheduleEventsFrom(plan, 2)).toEqual([
      { index: 2, offsetBeats: 0, durationBeats: 2 },
      { index: 3, offsetBeats: 2, durationBeats: 1 },
    ]);
  });

  it("seeking mid-note plays its remainder immediately", () => {
    expect(scheduleEventsFrom(plan, 3)).toEqual([
      { index: 2, offsetBeats: 0, durationBeats: 1 }, // half of the 2-beat note left
      { index: 3, offsetBeats: 1, durationBeats: 1 },
    ]);
  });

  it("seeking past the end schedules nothing", () => {
    expect(scheduleEventsFrom(plan, 5)).toEqual([]);
  });
});

describe("voiceEnvelope (on-the-beat attack)", () => {
  it("reaches speaking level within 15 ms at any duration", () => {
    for (const dur of [0.06, 0.2, 0.5, 1, 4]) {
      expect(voiceEnvelope(dur).speak).toBeLessThanOrEqual(0.015);
    }
  });

  it("long notes: fast speak, then a slower bloom and a short tail so the line holds", () => {
    const env = voiceEnvelope(2);
    expect(env).toEqual({ speak: 0.015, bloom: 0.08, release: 0.1 });
  });

  it("stages stay ordered and inside even the shortest note", () => {
    const dur = 0.06; // the scheduler's minimum sounding length
    const env = voiceEnvelope(dur);
    expect(env.speak).toBeLessThanOrEqual(env.bloom);
    expect(env.bloom + env.release).toBeLessThanOrEqual(dur);
  });

  it("legato keeps the shortest tail so a slurred line holds fuller than a normal one", () => {
    const dur = 1;
    // A shorter release tail = the note stays at full level longer = more connected.
    expect(voiceEnvelope(dur, "legato").release).toBeLessThan(
      voiceEnvelope(dur, "normal").release,
    );
  });

  it("every articulation's stages fit inside even the shortest note", () => {
    const dur = 0.06;
    for (const a of ["staccato", "legato", "normal"] as const) {
      const env = voiceEnvelope(dur, a);
      expect(env.bloom + env.release).toBeLessThanOrEqual(dur);
    }
  });
});

describe("dynamicGain", () => {
  it("leaves an unmarked note at the level it always played at", () => {
    expect(dynamicGain(undefined)).toBe(1);
    expect(dynamicGain(0)).toBe(1);
  });

  it("makes piano quieter and forte louder than an unmarked note", () => {
    const p = dynamicGain(0.35); // music21's scalar for "p"
    const f = dynamicGain(0.7); //  … and for "f"
    expect(p).toBeLessThan(1);
    expect(f).toBeGreaterThan(1);
    expect(p).toBeLessThan(f);
  });

  it("keeps even a pianissimo audible rather than silent", () => {
    // A raw scalar would drop pp to .15 of the level — effectively inaudible under the
    // limiter. The curve has to compress that.
    expect(dynamicGain(0.15)).toBeGreaterThan(0.4);
  });

  it("keeps a fortissimo from blowing out the mix", () => {
    expect(dynamicGain(0.85)).toBeLessThan(1.5);
  });
});

describe("gridFor", () => {
  const piano = { hz: [440], buffers: [] } as unknown as SampleGrid;
  const bank = { piano };

  it("does NOT sample a note that names no instrument", () => {
    // The regression this guards: a generated scale/drill carries no instrument, and
    // defaulting it to piano turned violin scale practice into a piano.
    expect(gridFor(bank, undefined)).toBeNull();
  });

  it("samples a note that does name one", () => {
    expect(gridFor(bank, "piano")).toBe(piano);
  });

  it("falls back to the synth when that instrument's samples never loaded", () => {
    expect(gridFor({ piano: null }, "piano")).toBeNull();
    expect(gridFor(bank, "violin")).toBeNull();
    expect(gridFor(undefined, "piano")).toBeNull();
  });

  it("never samples a violin double stop — baked sample vibrato makes the interval wobble", () => {
    const violin = { hz: [440], buffers: [] } as unknown as SampleGrid;
    const both = { piano, violin };
    expect(gridFor(both, "violin", 2)).toBeNull(); // dyad → pure synth
    expect(gridFor(both, "violin", 1)).toBe(violin); // melody stays sampled
    expect(gridFor(both, "piano", 2)).toBe(piano); // piano renders are steady — chords stay sampled
  });
});

describe("chord voices are a beat-free tuning reference", () => {
  it("a chord member is one pure saw; a solo note keeps the ±4c chorus pair", () => {
    // Two saws ±4c apart guarantee ~2–4 Hz beating at an octave's coincident partial,
    // which a string player hears as the octave being out of tune.
    expect(voiceDetunes(true)).toEqual([0]);
    expect(voiceDetunes(false)).toEqual([-4, 4]);
  });

  it("a chord vibrates with real, tasteful depth — coherent motion keeps the interval exact", () => {
    // The earlier over-correction (3c) read as lifeless; because chord voices share one LFO
    // rate and start together they shift by the identical cents, so the interval is preserved
    // at any depth (measured ±0.5c at 8c) — no reason to starve the dyad of vibrato.
    expect(vibratoDepthFor(true)).toBeGreaterThanOrEqual(7);
    expect(vibratoDepthFor(true)).toBeLessThanOrEqual(vibratoDepthFor(false));
    expect(vibratoDepthFor(false)).toBe(9);
  });
});

describe("vibratoOnsetSec (vibrato speaks through the note, not only at its end)", () => {
  it("establishes within ~150 ms even on a long note", () => {
    expect(vibratoOnsetSec(2)).toBeLessThanOrEqual(0.18);
  });

  it("a quarter note reaches full vibrato well before its end", () => {
    // 0.75 s note: full vibrato by ≤0.19 s → present for its whole middle and tail, not just
    // the final 32nd (the "lower voice only audible at the very end" report).
    expect(vibratoOnsetSec(0.75)).toBeLessThan(0.75 * 0.4);
  });
});

describe("durationLoudnessGain (even perceived loudness across note lengths)", () => {
  it("boosts a short note and leaves a long one alone", () => {
    // A 0.12–0.2 s synth note renders 3.5–4 dB quieter than a held one; the boost closes it.
    expect(durationLoudnessGain(0.15)).toBeGreaterThan(1.4); // ≈ +3.5 dB
    expect(durationLoudnessGain(1.6)).toBeLessThan(1.05); // held note ≈ unchanged
  });

  it("is monotonic — the shorter the note, the bigger the boost, and it never runs away", () => {
    expect(durationLoudnessGain(0.1)).toBeGreaterThan(durationLoudnessGain(0.3));
    expect(durationLoudnessGain(0.3)).toBeGreaterThan(durationLoudnessGain(0.8));
    expect(durationLoudnessGain(0)).toBeLessThanOrEqual(1.7); // capped
  });
});

describe("chordVoiceScale (a double stop sits at single-note loudness)", () => {
  it("leaves a single note completely alone", () => {
    // Load-bearing: a melody, a scale and a drill are all monophonic, so this rule must be a
    // no-op for them at every length — otherwise "fix the chords" quietly re-levels the app.
    for (const dur of [0.08, 0.25, 0.5, 1, 4]) expect(chordVoiceScale(1, dur)).toBe(1);
  });

  it("ducks a chord further than equal power does", () => {
    // 1/√n equalizes ENERGY, but the ear sums loudness across critical bands, so an
    // equal-power dyad measured up to 3 dB louder than a single note. n^-0.7 is the
    // measured centre; it must therefore sit below 1/√n.
    expect(chordVoiceScale(2, 1)).toBeLessThan(1 / Math.sqrt(2));
    expect(chordVoiceScale(3, 1)).toBeLessThan(1 / Math.sqrt(3));
  });

  it("ducks a bigger chord more", () => {
    expect(chordVoiceScale(3, 1)).toBeLessThan(chordVoiceScale(2, 1));
    expect(chordVoiceScale(2, 1)).toBeLessThan(chordVoiceScale(1, 1));
  });

  it("hands a short note ONE duration boost to split instead of one per voice", () => {
    // durationLoudnessGain lifts short notes; charged per voice it compounded, which is why
    // short chords were the worst offenders. A short dyad must therefore be ducked more than
    // a long one, while a long note (no boost left to share) sits at the bare exponent.
    expect(chordVoiceScale(2, 0.15)).toBeLessThan(chordVoiceScale(2, 1.5));
    expect(chordVoiceScale(2, 4)).toBeCloseTo(Math.pow(2, -0.7), 2);
  });

  it("never inverts — a chord voice is quieter than the note's level, never louder", () => {
    for (const n of [2, 3, 4, 6]) {
      for (const dur of [0.06, 0.2, 1, 3]) {
        expect(chordVoiceScale(n, dur)).toBeGreaterThan(0);
        expect(chordVoiceScale(n, dur)).toBeLessThan(1);
      }
    }
  });
});

describe("SYNTH_FALLBACK_MATCH (the synth stand-in matches the recordings)", () => {
  it("is a large attenuation — the synth measured 9–15 dB over the samples", () => {
    // −12 dB. If this ever drifts back toward 1, violin double stops jump out of the line
    // again, which is the whole bug.
    expect(20 * Math.log10(SYNTH_FALLBACK_MATCH)).toBeGreaterThan(-15);
    expect(20 * Math.log10(SYNTH_FALLBACK_MATCH)).toBeLessThan(-9);
  });

  it("applies exactly where gridFor refuses a sampled dyad", () => {
    // The case that made Ken's double stops loud: the violin grid loaded fine (so the piece's
    // single notes ARE recordings), but gridFor sends the dyad to the synth anyway.
    const grid = { hz: [440], buffers: [], gains: [1] } as unknown as SampleGrid;
    const bank = { violin: grid };
    expect(gridFor(bank, "violin", 1)).toBe(grid); // single note → recording
    expect(gridFor(bank, "violin", 2)).toBeNull(); // double stop → synth, needs the match
    expect(bank.violin).toBeTruthy(); // …and the piece is still "sampled", so it gets it
  });
});
