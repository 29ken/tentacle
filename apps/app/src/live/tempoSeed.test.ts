import { describe, expect, it } from "vitest";
import { seededBpm } from "./tempoSeed.ts";

describe("seededBpm", () => {
  it("fills an empty tempo control with the score's marking, rounded", () => {
    expect(seededBpm(null, 131.6)).toBe(132);
  });

  it("leaves a teacher's passage tempo alone when the marking arrives", () => {
    // "Bars 12–24 at ♩=60" on a piece marked 132: the control was seeded from the
    // assignment at mount, and the /notes fetch resolving ~200 ms later used to write
    // 132 over it — the run counted in at 132 and the take was filed at 132.
    expect(seededBpm(60, 132)).toBe(60);
  });

  it("keeps the tempo the player set when the timeline reloads for another part", () => {
    expect(seededBpm(88, 120)).toBe(88);
  });
});
