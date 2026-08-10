import { describe, expect, it } from "vitest";
import { TREASURE_IMG, treasureImg } from "./treasureImg.ts";

/** Every rung the den can award, across all three lines. */
const RUNGS = [
  // hours — the accretion line
  "h1", "h5", "h10", "h25", "h50", "h100", "h250", "h500", "h1000",
  // streak — the light line
  "s3", "s7", "s14", "s30", "s60", "s100", "s200",
  // the playing honors
  "aw-cowrie", "aw-engraved", "aw-vertebra", "aw-skull", "aw-shard", "aw-amphora", "aw-bell", "aw-pebble",
];

describe("the hoard", () => {
  it("has a photograph for every rung", () => {
    for (const id of RUNGS) expect(treasureImg(id), id).toBeTruthy();
  });

  it("gives every rung its OWN piece — no two share art", () => {
    // four rungs used to borrow the closest relative; a duplicate creeping back
    // would silently make two different honors look like the same object
    const seen = new Map<string, string>();
    for (const id of RUNGS) {
      const src = treasureImg(id)!;
      expect(seen.has(src), `${id} shares its art with ${seen.get(src)}`).toBe(false);
      seen.set(src, id);
    }
    expect(seen.size).toBe(RUNGS.length);
  });

  it("maps nothing it cannot draw", () => {
    for (const id of Object.keys(TREASURE_IMG)) expect(RUNGS).toContain(id);
    expect(treasureImg("not-a-rung")).toBeUndefined();
  });
});
