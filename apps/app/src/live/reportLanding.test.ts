import { describe, expect, it } from "vitest";
import { reportLanding } from "./reportLanding.ts";

describe("reportLanding", () => {
  it("shows and refines a report for the take still on screen", () => {
    expect(reportLanding({ take: 3, current: 3, refineTarget: "run-3" })).toEqual({
      show: true,
      refine: "run-3",
    });
  });

  it("still refines the row of a take the player has moved on from", () => {
    // Take 1 → Analyze → take 2 started while the server worked → the report lands.
    // It must not be shown (it would print take 1's score as take 2's), but take 1's
    // history row was logged before the request and keeps the quick score for good
    // unless this refines it — while the student model already got the deep one.
    expect(reportLanding({ take: 1, current: 2, refineTarget: "run-1" })).toEqual({
      show: false,
      refine: "run-1",
    });
  });

  it("refines nothing for a take that was never logged", () => {
    // A partial ("Stop & analyze") take has no history row.
    expect(reportLanding({ take: 1, current: 1, refineTarget: null }).refine).toBeNull();
  });
});
