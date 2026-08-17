import { describe, expect, it } from "vitest";
import {
  CATALOGUE_GROUPS,
  catalogueFor,
  normalise,
  searchCatalogue,
} from "./catalogue.ts";
import { buildExercise } from "./exercises.ts";
import { exerciseParams } from "./sheet.ts";
import { instrumentById } from "./scales.ts";

const violin = () => catalogueFor("violin");
const find = (text: string, group: Parameters<typeof searchCatalogue>[1]["group"] = null) =>
  searchCatalogue(violin(), { text, group });

describe("normalise", () => {
  it("turns accidental glyphs into what people type", () => {
    expect(normalise("F♯ Major · 2 oct")).toEqual(["f#", "major", "2", "oct"]);
    expect(normalise("B♭ Natural minor (Aeolian)")).toEqual([
      "bb",
      "natural",
      "minor",
      "aeolian",
    ]);
  });
});

describe("the corpus", () => {
  it("is big enough to browse and small enough to scan", () => {
    const all = violin();
    expect(all.length).toBeGreaterThan(300);
    expect(all.length).toBeLessThan(1500);
  });

  it("covers every group", () => {
    const groups = new Set(violin().map((e) => e.group));
    for (const g of CATALOGUE_GROUPS) expect(groups).toContain(g);
  });

  it("only offers exercises that physically fit the instrument", () => {
    // The bug this guards: `playableStartOctaves` falls back to "the root is in
    // range" when nothing fits, which would put a 3-octave cello scale in a
    // violinist's list.
    const inst = instrumentById("violin");
    for (const entry of violin()) {
      const slots = buildExercise(entry.family, exerciseParams(entry.exercise, "violin"));
      for (const slot of slots) {
        for (const pitch of slot.pitches) {
          expect(pitch.midi).toBeGreaterThanOrEqual(inst.low);
          expect(pitch.midi).toBeLessThanOrEqual(inst.high);
        }
      }
    }
  });

  it("pitches the same exercise into each instrument's own register", () => {
    // The NAME is the same on both ("G Major · 3 oct") — what differs is the octave
    // it starts in, which is exactly what the id carries.
    const cello = catalogueFor("cello");
    const ids = new Set(violin().map((e) => e.id));
    expect(cello.some((e) => !ids.has(e.id))).toBe(true);

    const pick = (list: ReturnType<typeof violin>) =>
      list.find((e) => e.name === "G Major (Ionian) · 3 oct");
    const onViolin = pick(violin());
    const onCello = pick(cello);
    expect(onViolin && onCello).toBeTruthy();
    expect(onCello?.exercise.startOctave).toBeLessThan(onViolin?.exercise.startOctave ?? 0);
  });

  it("is all WHAT and no HOW — shaping belongs to the builder", () => {
    expect(violin().every((e) => e.exercise.shaping === undefined)).toBe(true);
  });

  it("has no duplicate entries", () => {
    const ids = violin().map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("search", () => {
  it("finds a scale from an abbreviated query", () => {
    const hits = find("g maj 3");
    expect(hits[0].name).toBe("G Major (Ionian) · 3 oct");
  });

  it("prefers an exact root over one it merely prefixes", () => {
    // "b" must find B, not B♭ — both have a tag starting with "b".
    expect(find("b major 1")[0].exercise.rootName).toBe("B");
  });

  it("finds a black note by either spelling", () => {
    const sharp = find("f# major 1")[0];
    const flat = find("gb major 1")[0];
    expect(sharp.exercise.rootName).toBe("F♯");
    expect(flat.id).toBe(sharp.id);
  });

  it("finds the minor forms apart from each other", () => {
    expect(find("d harmonic minor")[0].exercise.typeId).toBe("harmonic-minor");
    expect(find("d melodic minor")[0].exercise.typeId).toBe("melodic-minor");
  });

  it("finds a family by the word a player would use", () => {
    expect(find("bariolage")[0].family).toBe("stringCrossing");
    expect(find("a double stops thirds")[0].exercise.interval).toBe("thirds");
  });

  it("reads a bare 'thirds' as the agility drill, not the double stop", () => {
    // Both answer to the word; broken 3rds is overwhelmingly the commoner assignment,
    // so it wins the tie. Asking for the double stop means saying so.
    expect(find("a thirds")[0].family).toBe("brokenThirds");
  });

  it("returns nothing for a query that matches nothing", () => {
    expect(find("tuba")).toHaveLength(0);
  });

  it("returns the whole corpus for an empty query", () => {
    expect(find("")).toHaveLength(violin().length);
  });

  it("scopes to a group", () => {
    const hits = find("a", "Arpeggios");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((e) => e.group === "Arpeggios")).toBe(true);
  });
});
