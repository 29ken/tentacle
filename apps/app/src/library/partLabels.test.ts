import { describe, expect, it } from "vitest";
import { partLabels } from "./partLabels.ts";

const parts = (...names: string[]) => names.map((name, index) => ({ index, name }));

describe("partLabels", () => {
  it("numbers a piano grand staff's two identical parts", () => {
    // The real shape: music21 hands back one part per staff, both named for the instrument.
    expect(partLabels(parts("Piano", "Piano"))).toEqual(["Piano 1", "Piano 2"]);
  });

  it("leaves genuinely distinct names alone", () => {
    expect(partLabels(parts("Violin", "Piano"))).toEqual(["Violin", "Piano"]);
  });

  it("numbers only the names that actually repeat", () => {
    expect(partLabels(parts("Violin", "Trombone", "Trombone"))).toEqual([
      "Violin",
      "Trombone 1",
      "Trombone 2",
    ]);
  });

  it("handles a single part", () => {
    expect(partLabels(parts("Flügel"))).toEqual(["Flügel"]);
  });
});
