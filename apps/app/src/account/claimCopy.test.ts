import { describe, expect, it } from "vitest";
import { claimKinds } from "./claimCopy.ts";

describe("claimKinds", () => {
  it("names what was found, never how much", () => {
    // The counts were computed while absorption was in flight and could not be
    // trusted (audit b1#37); a kind is either there or it isn't.
    expect(claimKinds(42, 3)).toEqual(["Practice time", "Recordings"]);
    expect(claimKinds(1, 1)).toEqual(["Practice time", "Recordings"]);
    for (const k of claimKinds(500, 200, 7, 2)) expect(k).not.toMatch(/\d/);
  });

  it("drops a kind that is absent", () => {
    expect(claimKinds(42, 0)).toEqual(["Practice time"]);
    expect(claimKinds(0, 3)).toEqual(["Recordings"]);
  });

  it("names the markings and the scans, which the answer also moves or deletes", () => {
    expect(claimKinds(0, 0, 2, 0)).toEqual(["Marked-up scores"]);
    expect(claimKinds(0, 0, 0, 1)).toEqual(["Imported scores"]);
    expect(claimKinds(42, 3, 2, 4)).toEqual([
      "Practice time",
      "Marked-up scores",
      "Imported scores",
      "Recordings",
    ]);
  });

  it("is empty when nothing was found (unreachable in the app, defined rather than thrown)", () => {
    expect(claimKinds(0, 0)).toEqual([]);
  });
});
