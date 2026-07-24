import { describe, expect, it } from "vitest";
import {
  dynamicGain,
  gridFor,
  scheduleEventsFrom,
  vibratoDepthFor,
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

  it("a chord's vibrato barely moves; a solo line keeps its expressive depth", () => {
    expect(vibratoDepthFor(true)).toBeLessThanOrEqual(3);
    expect(vibratoDepthFor(false)).toBe(9);
  });
});
