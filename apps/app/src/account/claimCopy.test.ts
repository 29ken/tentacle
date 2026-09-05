import { describe, expect, it } from "vitest";
import { describeClaim } from "./claimCopy.ts";

describe("describeClaim", () => {
  it("names both halves when both are present", () => {
    expect(describeClaim(42, 3)).toBe("42 minutes of practice and 3 recordings");
  });

  it("drops a half that is zero", () => {
    expect(describeClaim(42, 0)).toBe("42 minutes of practice");
    expect(describeClaim(0, 3)).toBe("3 recordings");
  });

  it("says one minute, not 1 minutes", () => {
    expect(describeClaim(1, 1)).toBe("1 minute of practice and 1 recording");
  });

  it("names the markings and the scans, which the answer also moves or deletes", () => {
    expect(describeClaim(0, 0, 2, 0)).toBe("2 marked-up scores");
    expect(describeClaim(0, 0, 0, 1)).toBe("1 imported score");
    expect(describeClaim(42, 3, 2, 4)).toBe(
      "42 minutes of practice, 2 marked-up scores, 4 imported scores and 3 recordings",
    );
  });

  it("is blank rather than broken when there is nothing (unreachable in app)", () => {
    expect(describeClaim(0, 0)).toBe("");
  });
});
