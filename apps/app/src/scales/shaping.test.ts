import { describe, expect, it } from "vitest";
import {
  DEFAULT_SHAPING,
  isPlainShaping,
  sequenceIndices,
  sequenceRun,
  shapeSlots,
  shapedBeats,
  shapingKey,
  shapingSummary,
  type ExerciseShaping,
} from "./shaping.ts";
import { buildExercise } from "./exercises.ts";
import { exerciseToMusicXml, divisionsFor, timedSlotsToMusicXml } from "./scaleMusicXml.ts";
import { buildScale, rootByName, scaleTypeById } from "./scales.ts";
import { timedSlotsToTimeline } from "../live/timeline.ts";

const C = rootByName("C");
const MAJOR = scaleTypeById("ionian");
const MELODIC = scaleTypeById("melodic-minor");

/** A one-octave C major run as plain note slots. */
const runSlots = () =>
  buildExercise("scales", { root: C, type: MAJOR, startOctave: 4, octaves: 1, direction: "up" });

/** Sum every `<duration>` in each measure of a document, in divisions. */
function measureDurations(xml: string): number[] {
  return [...xml.matchAll(/<measure [^>]*>([\s\S]*?)<\/measure>/g)].map(([, body]) => {
    // A `<chord/>` note stacks on the previous one and does not advance time.
    const notes = [...body.matchAll(/<note>([\s\S]*?)<\/note>/g)];
    return notes.reduce((total, [, note]) => {
      if (note.includes("<chord/>")) return total;
      return total + Number(/<duration>(\d+)<\/duration>/.exec(note)?.[1] ?? 0);
    }, 0);
  });
}

describe("shaping defaults", () => {
  it("treats an absent shaping as the plain drill", () => {
    expect(isPlainShaping(undefined)).toBe(true);
    expect(isPlainShaping({})).toBe(true);
    expect(isPlainShaping(DEFAULT_SHAPING)).toBe(true);
    expect(isPlainShaping({ subdivision: 2 })).toBe(false);
  });

  it("keys and summarises a plain shaping as nothing at all", () => {
    // Both feed content addressing and titles — an empty shaping must be invisible
    // so sheets saved before this layer keep their ids and names.
    expect(shapingKey(undefined)).toBe("");
    expect(shapingKey({})).toBe("");
    expect(shapingSummary(undefined)).toBe("");
    expect(shapingKey({ slur: 4 })).not.toBe("");
    expect(shapingSummary({ slur: 4, subdivision: 2 })).toBe("eighths, slurred 4");
  });
});

describe("sequenceIndices", () => {
  it("leaves a straight run alone", () => {
    expect(sequenceIndices("straight", 5)).toEqual([0, 1, 2, 3, 4]);
  });

  it("doubles every note for pairs", () => {
    expect(sequenceIndices("pairs", 3)).toEqual([0, 0, 1, 1, 2, 2]);
  });

  it("walks broken thirds and lands on the top", () => {
    // The last pair IS the landing — repeating it bowed the top note twice.
    expect(sequenceIndices("thirds", 5)).toEqual([0, 2, 1, 3, 2, 4]);
  });

  it("walks fours and lands on the top", () => {
    expect(sequenceIndices("fours", 5)).toEqual([0, 1, 2, 3, 1, 2, 3, 4]);
  });

  it("never repeats the top note, in either direction", () => {
    // Up and down, the mirror turns a doubled top into a triple: the ascent ended
    // on it twice and the descent opened on it again.
    for (const id of ["thirds", "turns", "fours"] as const) {
      for (const n of [4, 5, 6, 8]) {
        const idx = sequenceIndices(id, n);
        expect(idx[idx.length - 1]).toBe(n - 1);        // still lands on the top
        expect(idx[idx.length - 2]).not.toBe(n - 1);    // but only once
      }
    }
  });

  it("turns 1-2-3-1 per degree", () => {
    expect(sequenceIndices("turns", 4)).toEqual([0, 1, 2, 0, 1, 2, 3, 1, 3]);
  });

  it("falls back to straight when the run is shorter than the pattern", () => {
    // A three-note foundation rung cannot hold a four-note group; emitting just the
    // landing note would be an "exercise" of one note.
    expect(sequenceIndices("fours", 3)).toEqual([0, 1, 2]);
  });
});

describe("sequenceRun", () => {
  it("reproduces buildScale exactly for a straight up-and-down run", () => {
    const up = buildScale(C, MAJOR, 4, 1, "up");
    const updown = buildScale(C, MAJOR, 4, 1, "updown");
    expect(sequenceRun(up, updown, "straight").map((n) => n.display)).toEqual(
      updown.map((n) => n.display),
    );
  });

  it("descends melodic minor through its natural form, not the reversed ascent", () => {
    // The regression this function exists for: melodic minor's 6th and 7th revert on
    // the way down, so mirroring the ASCENDING notes would print the wrong scale.
    const up = buildScale(C, MELODIC, 4, 1, "up");
    const updown = buildScale(C, MELODIC, 4, 1, "updown");
    const run = sequenceRun(up, updown, "straight");
    expect(run.map((n) => n.display)).toEqual(updown.map((n) => n.display));
    // A6/B natural going up; A♭/B♭ coming down.
    expect(run.map((n) => n.midi)).not.toEqual([
      ...up.map((n) => n.midi),
      ...up.slice(0, -1).reverse().map((n) => n.midi),
    ]);
  });

  it("mirrors a sequenced pattern on the way back down", () => {
    const up = buildScale(C, MAJOR, 4, 1, "up");
    const updown = buildScale(C, MAJOR, 4, 1, "updown");
    const run = sequenceRun(up, updown, "pairs");
    expect(run[0].display).toBe(up[0].display);
    expect(run[run.length - 1].display).toBe(up[0].display); // ends back on the tonic
    // The turn is played once, not twice: the ascent's whole trailing group on the
    // top note is what the descent picks up from.
    expect(run.length).toBe(sequenceIndices("pairs", up.length).length * 2 - 2);
  });

  it("turns on the top note without repeating the whole group there", () => {
    // "Each note twice" bows every degree twice, so the ascent ENDS on the top note
    // twice. Dropping a single index at the turn left it sounding three times running
    // — an extra note on the page, in the timeline, and in the XML the server grades.
    const up = buildScale(C, MAJOR, 4, 2, "up");
    const updown = buildScale(C, MAJOR, 4, 2, "updown");
    const top = up[up.length - 1].midi;
    for (const id of ["straight", "pairs", "thirds", "turns", "fours"] as const) {
      const run = sequenceRun(up, updown, id);
      let longest = 0;
      let streak = 0;
      for (const note of run) {
        streak = note.midi === top ? streak + 1 : 0;
        longest = Math.max(longest, streak);
      }
      // Every other pattern bows the top note once at the turn; "in pairs" bows it
      // twice, because bowing each note twice is the whole drill.
      expect({ id, longest }).toEqual({ id, longest: id === "pairs" ? 2 : 1 });
    }
  });
});

describe("shapeSlots", () => {
  it("gives an unshaped exercise one beat per note", () => {
    const timed = shapeSlots(runSlots());
    expect(timed.every((s) => s.beats === 1)).toBe(true);
    expect(timed).toHaveLength(runSlots().length);
  });

  it("halves the duration in eighths and marks triplets", () => {
    expect(shapeSlots(runSlots(), { subdivision: 2 }).every((s) => s.beats === 0.5)).toBe(true);
    const triplets = shapeSlots(runSlots(), { subdivision: 3 });
    expect(triplets.every((s) => s.tuplet === 3)).toBe(true);
    expect(shapedBeats(triplets)).toBeCloseTo(runSlots().length / 3, 6);
  });

  it("slurs in groups and leaves a short tail on its own bow", () => {
    const timed = shapeSlots(runSlots(), { slur: 4 });
    const starts = timed.filter((s) => s.slur === "start").length;
    const stops = timed.filter((s) => s.slur === "stop").length;
    expect(starts).toBe(stops);
    expect(starts).toBe(Math.floor(runSlots().length / 4));
  });

  it("writes a rhythm ladder out, each rung starting on a downbeat", () => {
    const timed = shapeSlots(runSlots(), { subdivision: 4, ladder: true });
    // Four rungs: quarters, eighths, triplets, sixteenths.
    const total = shapedBeats(timed);
    expect(total).toBeGreaterThan(shapedBeats(shapeSlots(runSlots())));
    // Every rung but the last is padded to a whole bar, so the total is only ragged
    // by whatever the final (sixteenth) rung leaves over.
    expect(timed.some((s) => s.beats === 1)).toBe(true);
    expect(timed.some((s) => s.beats === 0.25)).toBe(true);
  });

  it("puts a bar of rest after the music when asked", () => {
    const plain = shapedBeats(shapeSlots(runSlots()));
    const withRest = shapedBeats(shapeSlots(runSlots(), { restBar: true }));
    expect(withRest - Math.ceil(plain / 4) * 4).toBe(4);
  });
});

describe("MusicXML — the unshaped path is unchanged", () => {
  it("still emits divisions 1 and quarter notes", () => {
    // The section's documents are content-addressed and carry players' annotations.
    // An unshaped exercise must engrave to exactly what it always did.
    const xml = exerciseToMusicXml(runSlots(), 80, "C Major");
    expect(xml).toContain("<divisions>1</divisions>");
    expect(xml).toContain("<duration>1</duration><type>quarter</type>");
    expect(xml).not.toContain("<beam");
    expect(xml).not.toContain("<slur");
    expect(xml).not.toContain("<time-modification>");
    expect(xml).toContain('<bar-style>light-heavy</bar-style></barline>');
  });

  it("computes divisions from the durations actually present", () => {
    expect(divisionsFor([{ pitches: [], beats: 1 }])).toBe(1);
    expect(divisionsFor([{ pitches: [], beats: 0.5 }])).toBe(2);
    expect(divisionsFor([{ pitches: [], beats: 1 / 3 }])).toBe(3);
    expect(divisionsFor([{ pitches: [], beats: 0.25 }, { pitches: [], beats: 1 / 3 }])).toBe(12);
  });
});

describe("MusicXML — shaped", () => {
  it("fills every bar exactly, whatever the subdivision", () => {
    for (const subdivision of [1, 2, 3, 4] as const) {
      const timed = shapeSlots(runSlots(), { subdivision });
      const xml = timedSlotsToMusicXml(timed, 80, "C Major");
      const divisions = Number(/<divisions>(\d+)<\/divisions>/.exec(xml)?.[1]);
      const full = 4 * divisions;
      for (const total of measureDurations(xml)) expect(total).toBe(full);
    }
  });

  it("fills every bar of a rhythm ladder, which mixes all four durations at once", () => {
    // The case that caught the divisions bug: one document holding quarters,
    // eighths, triplets AND sixteenths needs divisions to be their common multiple.
    const timed = shapeSlots(runSlots(), { subdivision: 4, ladder: true });
    const xml = timedSlotsToMusicXml(timed, 80, "C Major");
    const divisions = Number(/<divisions>(\d+)<\/divisions>/.exec(xml)?.[1]);
    expect(divisions).toBe(12);
    for (const total of measureDurations(xml)) expect(total).toBe(4 * divisions);
  });

  it("beams eighths within the beat", () => {
    const xml = timedSlotsToMusicXml(shapeSlots(runSlots(), { subdivision: 2 }), 80, "C");
    expect(xml).toContain('<beam number="1">begin</beam>');
    expect(xml).toContain('<beam number="1">end</beam>');
    // Two eighths to a beat, so a beat is begin+end with nothing continuing.
    expect(xml).not.toContain('<beam number="1">continue</beam>');
  });

  it("double-beams sixteenths", () => {
    const xml = timedSlotsToMusicXml(shapeSlots(runSlots(), { subdivision: 4 }), 80, "C");
    expect(xml).toContain('<beam number="2">begin</beam>');
    expect(xml).toContain('<beam number="1">continue</beam>');
  });

  it("marks triplets with a time-modification and a bracket", () => {
    const xml = timedSlotsToMusicXml(shapeSlots(runSlots(), { subdivision: 3 }), 80, "C");
    expect(xml).toContain(
      "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>",
    );
    expect(xml).toContain('<tuplet type="start" number="1"/>');
    expect(xml).toContain('<tuplet type="stop" number="1"/>');
    // Written as eighths even though each lasts a third of a beat.
    expect(xml).toContain("<type>eighth</type>");
  });

  it("writes slurs as start/stop pairs", () => {
    const xml = timedSlotsToMusicXml(shapeSlots(runSlots(), { slur: 4 }), 80, "C");
    const starts = [...xml.matchAll(/<slur type="start"/g)].length;
    const stops = [...xml.matchAll(/<slur type="stop"/g)].length;
    expect(starts).toBeGreaterThan(0);
    expect(starts).toBe(stops);
  });

  it("brackets repeats instead of writing the passes out", () => {
    const timed = shapeSlots(runSlots());
    const once = timedSlotsToMusicXml(timed, 80, "C");
    const four = timedSlotsToMusicXml(timed, 80, "C", 0, true, 4);
    expect(four).toContain('<repeat direction="forward"/>');
    expect(four).toContain('<repeat direction="backward" times="4"/>');
    // Same number of measures — a repeat is a barline, not four copies.
    expect(measureDurations(four)).toHaveLength(measureDurations(once).length);
  });

  it("puts staccato dots on the notes", () => {
    const xml = timedSlotsToMusicXml(shapeSlots(runSlots(), { articulation: "staccato" }), 80, "C");
    expect(xml).toContain("<articulations><staccato/></articulations>");
  });
});

describe("timeline", () => {
  it("follows the written rhythm", () => {
    const timed = shapeSlots(runSlots(), { subdivision: 2 });
    const tl = timedSlotsToTimeline("C", 80, timed);
    expect(tl.notes.every((n) => n.durationBeats === 0.5)).toBe(true);
    expect(tl.notes[1].beatStart).toBe(0.5);
    expect(tl.totalBeats).toBeCloseTo(runSlots().length / 2, 6);
  });

  it("sounds rest bars as rests, not notes", () => {
    const tl = timedSlotsToTimeline("C", 80, shapeSlots(runSlots(), { restBar: true }));
    expect(tl.notes.filter((n) => n.isRest).length).toBeGreaterThanOrEqual(4);
  });

  it("replays a repeated exercise via segments", () => {
    const tl = timedSlotsToTimeline("C", 80, shapeSlots(runSlots()), 3);
    expect(tl.segments).toHaveLength(3);
    expect(tl.segments?.[0]).toEqual([0, tl.totalBeats]);
  });

  it("bows a slurred note legato", () => {
    const tl = timedSlotsToTimeline("C", 80, shapeSlots(runSlots(), { slur: 4 }));
    expect(tl.notes.some((n) => n.articulation === "legato")).toBe(true);
  });
});

describe("shaping reaches the whole exercise", () => {
  it("changes the note order through the generator", () => {
    const straight = buildExercise("scales", {
      root: C,
      type: MAJOR,
      startOctave: 4,
      octaves: 1,
      direction: "up",
    });
    const thirds = buildExercise("scales", {
      root: C,
      type: MAJOR,
      startOctave: 4,
      octaves: 1,
      direction: "up",
      sequence: "thirds",
    });
    expect(thirds.length).toBeGreaterThan(straight.length);
    expect(thirds[1].pitches[0].midi).toBe(straight[2].pitches[0].midi); // 1-3-…
  });

  it("leaves the derived families alone", () => {
    // Broken thirds ARE a pattern over the scale; re-ordering them a second time
    // would not describe anything a player does.
    const shaping: ExerciseShaping = { sequence: "thirds" };
    const params = { root: C, type: MAJOR, startOctave: 4, octaves: 1, direction: "up" as const };
    expect(buildExercise("brokenThirds", { ...params, sequence: shaping.sequence })).toEqual(
      buildExercise("brokenThirds", params),
    );
  });
});
