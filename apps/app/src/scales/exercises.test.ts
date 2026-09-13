import { describe, expect, it } from "vitest";
import { rootByName, scaleTypeById } from "./scales.ts";
import {
  buildBariolage,
  buildBrokenThirds,
  buildDoubleStops,
  buildExercise,
  buildPulse,
  buildShiftReturn,
  exerciseLabel,
  exerciseSpecKey,
  isPolyphonic,
  slotNotes,
  type ExerciseParams,
} from "./exercises.ts";
import { defaultPedal } from "./options.ts";
import { exerciseToMusicXml } from "./scaleMusicXml.ts";
import { exerciseToTimeline } from "../live/timeline.ts";
import { midiFromName } from "../pitch/notes.ts";

const D = rootByName("D");
const C = rootByName("C");
const MAJOR = scaleTypeById("ionian");

const hiMidi = (slots: { pitches: { midi: number }[] }[]): number =>
  Math.max(...slots.flatMap((s) => s.pitches.map((p) => p.midi)));

function strip(display: string): string {
  return display.replace(/♯/g, "#").replace(/♭/g, "b");
}
/** [lower.display, upper.display] for each slot. */
function dyads(slots: { pitches: { display: string }[] }[]): string[][] {
  return slots.map((s) => s.pitches.map((p) => p.display));
}
/** Semitone gap between the two pitches of each dyad. */
function gaps(slots: { pitches: { midi: number }[] }[]): number[] {
  return slots.map((s) => s.pitches[1].midi - s.pitches[0].midi);
}

describe("buildDoubleStops", () => {
  it("D major in 3rds pairs each degree with a diatonic third above", () => {
    const slots = buildDoubleStops(D, MAJOR, 4, 1, "thirds");
    expect(slots).toHaveLength(8); // one dyad per base-scale degree incl. top tonic
    expect(dyads(slots).slice(0, 3)).toEqual([
      ["D4", "F♯4"],
      ["E4", "G4"],
      ["F♯4", "A4"],
    ]);
    // Every dyad is a major or minor third (3 or 4 semitones).
    for (const g of gaps(slots)) expect([3, 4]).toContain(g);
  });

  it("in 6ths pairs a diatonic sixth apart (8–9 semitones)", () => {
    const slots = buildDoubleStops(D, MAJOR, 4, 1, "sixths");
    expect(dyads(slots)[0]).toEqual(["D4", "B4"]);
    for (const g of gaps(slots)) expect([8, 9]).toContain(g);
  });

  it("in octaves stacks the same letter one octave up (always 12 semitones)", () => {
    const slots = buildDoubleStops(D, MAJOR, 4, 1, "octaves");
    expect(dyads(slots)[0]).toEqual(["D4", "D5"]);
    for (const g of gaps(slots)) expect(g).toBe(12);
    // Both voices share a letter.
    for (const s of slots) expect(s.pitches[0].step).toBe(s.pitches[1].step);
  });

  it("every pitch's display agrees with its MIDI", () => {
    const slots = buildDoubleStops(rootByName("E♭"), scaleTypeById("aeolian"), 4, 1, "thirds");
    for (const n of slotNotes(slots)) expect(midiFromName(strip(n.display))).toBe(n.midi);
  });

  it("up & down mirrors the run without repeating the top dyad", () => {
    const up = buildDoubleStops(D, MAJOR, 4, 1, "thirds");
    const updown = buildDoubleStops(D, MAJOR, 4, 1, "thirds", "updown");
    expect(updown).toHaveLength(up.length * 2 - 1);
    expect(dyads(updown)[updown.length - 1]).toEqual(dyads(up)[0]); // ends back at the start
  });
});

describe("playable-range clamp (maxMidi)", () => {
  it("truncates double stops whose upper voice runs past the instrument top", () => {
    const cap = 79; // ~G5
    const capped = buildDoubleStops(D, MAJOR, 4, 3, "octaves", "up", cap);
    expect(capped.length).toBeGreaterThan(0);
    expect(hiMidi(capped)).toBeLessThanOrEqual(cap);
    // Without a cap the same drill notes higher than the cap (so the clamp did work).
    expect(hiMidi(buildDoubleStops(D, MAJOR, 4, 3, "octaves"))).toBeGreaterThan(cap);
  });

  it("truncates broken thirds past the top", () => {
    const cap = 79;
    const capped = buildBrokenThirds(D, MAJOR, 4, 3, "up", cap);
    expect(capped.length).toBeGreaterThan(0);
    expect(hiMidi(capped)).toBeLessThanOrEqual(cap);
  });

  it("is a no-op when the cap is above the whole drill", () => {
    expect(buildDoubleStops(D, MAJOR, 4, 2, "thirds", "up", 200)).toEqual(
      buildDoubleStops(D, MAJOR, 4, 2, "thirds"),
    );
  });

  it("buildExercise threads maxMidi to double stops", () => {
    const cap = 79;
    const slots = buildExercise("doubleStops", {
      root: D, type: MAJOR, startOctave: 4, octaves: 3, direction: "up", interval: "octaves", maxMidi: cap,
    } as ExerciseParams);
    expect(hiMidi(slots)).toBeLessThanOrEqual(cap);
  });
});

describe("buildBrokenThirds", () => {
  it("plays C major as 1-3-2-4… melodically, landing on the top tonic", () => {
    const slots = buildBrokenThirds(C, MAJOR, 4, 1);
    expect(slots.every((s) => s.pitches.length === 1)).toBe(true); // monophonic
    expect(slotNotes(slots).map((n) => n.display)).toEqual([
      "C4", "E4", "D4", "F4", "E4", "G4", "F4", "A4",
      "G4", "B4", "A4", "C5", "B4", "D5", "C5",
    ]);
  });
});

describe("buildShiftReturn", () => {
  it("returns to the tonic between every shift", () => {
    const slots = buildShiftReturn(C, MAJOR, 4, 1);
    expect(slotNotes(slots).map((n) => n.display)).toEqual([
      "C4", "D4", "C4", "E4", "C4", "F4", "C4", "G4", "C4", "A4", "C4", "B4", "C4", "C5",
    ]);
    // Every even slot is the tonic (the intonation check after each shift).
    expect(slots.filter((_, i) => i % 2 === 0).every((s) => s.pitches[0].display === "C4")).toBe(true);
  });
});

describe("buildBariolage", () => {
  it("alternates a fixed open-string pedal with the moving line", () => {
    const pedalA = 69; // open A on a violin
    const slots = buildBariolage(D, MAJOR, 4, 1, pedalA);
    const names = slotNotes(slots).map((n) => n.display);
    expect(names.slice(0, 6)).toEqual(["A4", "D4", "A4", "E4", "A4", "F♯4"]);
    // Every even slot is the pedal.
    expect(slots.filter((_, i) => i % 2 === 0).every((s) => s.pitches[0].midi === pedalA)).toBe(true);
  });
});

describe("defaultPedal", () => {
  const violin = [{ midi: 55 }, { midi: 62 }, { midi: 69 }, { midi: 76 }]; // G D A E

  it("picks the highest open string that belongs to the key", () => {
    expect(defaultPedal(violin, D)).toBe(69); // A: the dominant of D
    expect(defaultPedal(violin, rootByName("G"))).toBe(62); // D: the dominant of G
  });

  it("still answers with an OPEN string when the key has none", () => {
    // The sheet builder used to leave this undefined and let the generator fall back
    // to the scale's tonic — a stopped note in the same hand position, so a B♭
    // bariolage contained no string crossing at all.
    const pedal = defaultPedal(violin, rootByName("B♭"));
    expect(violin.some((s) => s.midi === pedal)).toBe(true);
  });
});

describe("buildPulse", () => {
  it("alternates the tonic with the fifth above — two open strings, no left hand", () => {
    const slots = buildPulse(D, MAJOR, 4, 8);
    expect(slots).toHaveLength(8);
    const midis = slots.map((s) => s.pitches[0].midi);
    expect(midis[0]).toBe(midiFromName("D4"));
    expect(midis[1]).toBe(midiFromName("A4")); // a fifth up = the next open string
    expect(midis).toEqual([62, 69, 62, 69, 62, 69, 62, 69]);
  });

  it("keeps a pitch change on every beat so the aligner can place onsets", () => {
    const midis = buildPulse(D, MAJOR, 4, 6).map((s) => s.pitches[0].midi);
    for (let i = 1; i < midis.length; i++) expect(midis[i]).not.toBe(midis[i - 1]);
  });

  it("flips to the fifth BELOW when the upper fifth runs past the instrument", () => {
    // Starting on the top string: D5 + a fifth = A5, above this ceiling -> go down.
    const slots = buildPulse(D, MAJOR, 5, 4, midiFromName("A5") - 1);
    const midis = slots.map((s) => s.pitches[0].midi);
    expect(midis[0]).toBe(midiFromName("D5"));
    expect(midis[1]).toBe(midiFromName("G4")); // a fifth below instead
  });

  it("is monophonic, so it grades on the on-device engine", () => {
    expect(buildPulse(D, MAJOR, 4, 4).every((s) => s.pitches.length === 1)).toBe(true);
    expect(isPolyphonic("pulse")).toBe(false);
  });
});

describe("buildExercise + exerciseLabel", () => {
  const base: ExerciseParams = {
    root: D,
    type: MAJOR,
    startOctave: 4,
    octaves: 1,
    direction: "up",
    interval: "thirds",
    shiftPattern: "shiftReturn",
    pedalMidi: 69,
  };

  it("dispatches scales/arpeggios to single-note slots", () => {
    const slots = buildExercise("scales", base);
    expect(slots.every((s) => s.pitches.length === 1)).toBe(true);
  });

  it("dispatches double stops to two-pitch slots", () => {
    expect(buildExercise("doubleStops", base).every((s) => s.pitches.length === 2)).toBe(true);
  });

  it("one-finger shifting is a plain scale; shift & return is not", () => {
    const oneFinger = buildExercise("shifting", { ...base, shiftPattern: "oneFinger" });
    expect(slotNotes(oneFinger).map((n) => n.display)).toEqual(
      slotNotes(buildExercise("scales", base)).map((n) => n.display),
    );
    expect(buildExercise("shifting", base).length).not.toBe(oneFinger.length);
  });

  it("labels each family readably", () => {
    expect(exerciseLabel("scales", base)).toBe("D Major (Ionian)");
    expect(exerciseLabel("doubleStops", base)).toBe("D Major (Ionian) double stops in 3rds");
    expect(exerciseLabel("brokenThirds", base)).toBe("D Major (Ionian) broken 3rds");
    expect(exerciseLabel("shifting", base)).toBe("D Major (Ionian) shift & return");
    expect(exerciseLabel("stringCrossing", base)).toBe("D Major (Ionian) string crossing");
  });

  it("only double stops are polyphonic", () => {
    expect(isPolyphonic("doubleStops")).toBe(true);
    expect(isPolyphonic("scales")).toBe(false);
    expect(isPolyphonic("brokenThirds")).toBe(false);
  });
});

describe("exerciseToMusicXml (chords)", () => {
  it("stacks a double stop's upper voice with <chord/>", () => {
    const slots = buildDoubleStops(D, MAJOR, 4, 1, "thirds");
    const xml = exerciseToMusicXml(slots, 80, "D 3rds", 2);
    expect((xml.match(/<pitch>/g) || []).length).toBe(16); // 8 dyads × 2 pitches
    expect((xml.match(/<chord\/>/g) || []).length).toBe(8); // one per dyad's upper voice
    expect(xml).toContain("<fifths>2</fifths>");
  });

  it("a single-note family writes no chords", () => {
    const xml = exerciseToMusicXml(buildBrokenThirds(C, MAJOR, 4, 1), 80, "C broken 3rds");
    expect(xml).not.toContain("<chord/>");
  });
});

describe("exerciseToTimeline (chords)", () => {
  it("carries every double-stop pitch in chordHzs440, lowest as the target", () => {
    const tl = exerciseToTimeline("D 3rds", 80, buildDoubleStops(D, MAJOR, 4, 1, "thirds"));
    expect(tl.notes[0].chordHzs440).toHaveLength(2);
    // The scorer's single target is the lower voice.
    expect(tl.notes[0].targetHz440).toBe(tl.notes[0].chordHzs440![0]);
    expect(tl.notes[0].display).toBe("D4+F♯4");
  });

  it("leaves single-note families without a chord set", () => {
    const tl = exerciseToTimeline("C scale", 80, buildExercise("scales", {
      root: C, type: MAJOR, startOctave: 4, octaves: 1, direction: "up",
    }));
    expect(tl.notes.every((n) => n.chordHzs440 === undefined)).toBe(true);
  });
});

describe("exerciseSpecKey", () => {
  const A = rootByName("A");
  const spec = (over: Partial<ExerciseParams> = {}): ExerciseParams => ({
    root: A, type: MAJOR, startOctave: 4, octaves: 1, direction: "up", ...over,
  });

  it("separates drills the display label cannot tell apart", () => {
    // The one that cost a sheet: A major one octave from A4 and A major three octaves
    // from A3 read identically on screen, so anything keyed on the label filed the
    // second take's notation over the first's, and history then annotated an eight-note
    // run onto a twenty-two-note page an octave below what was actually played.
    const oneOctave = spec();
    const threeOctaves = spec({ octaves: 3, startOctave: 3 });
    expect(exerciseLabel("scales", oneOctave)).toBe(exerciseLabel("scales", threeOctaves));
    expect(exerciseSpecKey("scales", oneOctave)).not.toBe(exerciseSpecKey("scales", threeOctaves));
  });

  it("changes with every field that changes the notes", () => {
    const base = exerciseSpecKey("scales", spec());
    const differs = [
      exerciseSpecKey("arpeggios", spec()),
      exerciseSpecKey("scales", spec({ root: D })),
      exerciseSpecKey("scales", spec({ type: scaleTypeById("melodic-minor") })),
      exerciseSpecKey("scales", spec({ octaves: 2 })),
      exerciseSpecKey("scales", spec({ startOctave: 5 })),
      exerciseSpecKey("scales", spec({ direction: "updown" })),
      exerciseSpecKey("scales", spec({ sequence: "pairs" })),
      // The instrument's ceiling: the same double-stop spec truncates at a different
      // note on a viola than on a violin, so the music really is different.
      exerciseSpecKey("doubleStops", spec({ maxMidi: 88 })),
      exerciseSpecKey("doubleStops", spec({ maxMidi: 76 })),
      exerciseSpecKey("doubleStops", spec({ interval: "sixths" })),
      exerciseSpecKey("shifting", spec({ shiftPattern: "oneFinger" })),
      exerciseSpecKey("stringCrossing", spec({ pedalMidi: 55 })),
      exerciseSpecKey("pulse", spec({ beats: 16 })),
      exerciseSpecKey("foundation", spec({ span: 4 })),
      exerciseSpecKey("foundation", spec({ span: 4, pattern: [0, 2, 1] })),
    ];
    expect(new Set([base, ...differs]).size).toBe(differs.length + 1);
  });

  it("is stable for the same spec, so a re-run files under its own sheet", () => {
    expect(exerciseSpecKey("scales", spec({ octaves: 2 }))).toBe(
      exerciseSpecKey("scales", spec({ octaves: 2 })),
    );
  });
});

describe("melodic minor comes down through its natural form in every derived drill", () => {
  const A = rootByName("A");
  const MELODIC = scaleTypeById("melodic-minor");
  // The way up raises the 6th and 7th; the way down must not. Every drill here is
  // built by mirroring an ascent, and a mirror of the raised run had the student
  // graded red for playing the conventional G♮/F♮ descent.
  const descentNames = (slots: { pitches: { display: string }[] }[], upLen: number): string[] =>
    slots.slice(upLen).flatMap((s) => s.pitches.map((p) => strip(p.display)));

  it("broken thirds", () => {
    const up = buildBrokenThirds(A, MELODIC, 4, 1, "up");
    const updown = buildBrokenThirds(A, MELODIC, 4, 1, "updown");
    expect(updown).toHaveLength(up.length * 2 - 1);
    const down = descentNames(updown, up.length);
    expect(down).toContain("G5");
    expect(down).toContain("F5");
    expect(down).not.toContain("G#5");
    expect(down).not.toContain("F#5");
    // …while the ascent still climbs through the raised degrees.
    const upNames = up.flatMap((s) => s.pitches.map((p) => strip(p.display)));
    expect(upNames).toContain("G#5");
    expect(upNames).toContain("F#5");
  });

  it("double stops", () => {
    const up = buildDoubleStops(A, MELODIC, 4, 1, "thirds", "up");
    const updown = buildDoubleStops(A, MELODIC, 4, 1, "thirds", "updown");
    expect(updown).toHaveLength(up.length * 2 - 1);
    const down = descentNames(updown, up.length);
    expect(down).toContain("G5");
    expect(down).toContain("F5");
    expect(down).not.toContain("G#5");
    expect(down).not.toContain("F#5");
  });

  it("bariolage", () => {
    const up = buildBariolage(A, MELODIC, 4, 1, 69, "up");
    const updown = buildBariolage(A, MELODIC, 4, 1, 69, "updown");
    expect(updown).toHaveLength(up.length * 2 - 1);
    const down = descentNames(updown, up.length);
    expect(down).toContain("G5");
    expect(down).not.toContain("G#5");
    expect(down).not.toContain("F#5");
  });

  it("every other type still mirrors its own ascent", () => {
    const up = buildBrokenThirds(D, MAJOR, 4, 1, "up");
    const updown = buildBrokenThirds(D, MAJOR, 4, 1, "updown");
    expect(updown.slice(up.length)).toEqual(up.slice(0, -1).reverse());
  });
});
