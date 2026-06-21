import { describe, expect, it } from "vitest";
import { DRILLS, drillById, drillsForInstrument } from "./drills.ts";
import { STRING_INSTRUMENTS, instrumentSpec } from "../state/useInstrument.ts";
import { midiFromName } from "../pitch/notes.ts";

describe("drillsForInstrument", () => {
  it("gives every string instrument a non-empty, uniquely-id'd set", () => {
    const seen = new Set<string>();
    for (const inst of STRING_INSTRUMENTS) {
      const drills = drillsForInstrument(inst.id);
      expect(drills.length).toBeGreaterThan(0);
      for (const d of drills) {
        expect(seen.has(d.id), `duplicate id ${d.id}`).toBe(false);
        seen.add(d.id);
      }
    }
  });

  it("keeps every drill note parseable and inside the instrument's range", () => {
    for (const inst of STRING_INSTRUMENTS) {
      for (const d of drillsForInstrument(inst.id)) {
        for (const note of d.notes) {
          const midi = midiFromName(note); // throws on an invalid name
          expect(midi, `${inst.id} ${d.id} ${note} below range`).toBeGreaterThanOrEqual(inst.low);
          expect(midi, `${inst.id} ${d.id} ${note} above range`).toBeLessThanOrEqual(inst.high);
        }
      }
    }
  });

  it("roots the open-string holds and lowest-string scale on actual open strings", () => {
    for (const inst of STRING_INSTRUMENTS) {
      const drills = drillsForInstrument(inst.id);
      const openNames = new Set(inst.strings.map((s) => s.name));
      const sustains = drills.filter((d) => d.kind === "sustain");
      expect(sustains.length).toBeGreaterThan(0);
      for (const s of sustains) expect(openNames.has(s.notes[0])).toBe(true);
      // The lowest-string scale starts on the lowest open string.
      const twoOct = drills.find((d) => d.id.endsWith("-2oct"));
      expect(twoOct?.notes[0]).toBe(inst.strings[0].name);
    }
  });

  it("falls back to violin for an unknown id, and DRILLS is the violin set", () => {
    expect(drillsForInstrument("tuba")).toEqual(drillsForInstrument("violin"));
    expect(DRILLS).toEqual(drillsForInstrument("violin"));
    expect(instrumentSpec("tuba").id).toBe("violin");
  });

  it("resolves a generated drill id back to its drill", () => {
    const first = drillsForInstrument("cello")[0];
    expect(drillById(first.id)).toEqual(first);
    expect(drillById("nope")).toBeUndefined();
  });
});
