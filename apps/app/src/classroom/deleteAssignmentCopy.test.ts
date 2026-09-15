// The delete confirm exists to name the cost of a slip: the server cascades
// every student's turned-in take and mark with the assignment. The count is
// what makes the teacher stop, so it must reach the copy — and the wording must
// be a dictionary template, not English glued around a number.
import { describe, expect, it } from "vitest";

import { fill } from "../i18n.ts";
import { deleteAssignmentWarning } from "./deleteAssignmentCopy.ts";

const tf = (template: string, params: Record<string, string | number>) => fill(template, params);

describe("deleteAssignmentWarning", () => {
  it("names how many turned-in takes go with the assignment", () => {
    expect(deleteAssignmentWarning(20, tf)).toBe(
      "Delete for the class? 20 turned-in takes and their marks go with it.",
    );
    expect(deleteAssignmentWarning(1, tf)).toBe(
      "Delete for the class? 1 turned-in take and its marks go with it.",
    );
  });

  it("still asks when nothing has been turned in, or the count is unknown", () => {
    expect(deleteAssignmentWarning(0, tf)).toContain("Nothing has been turned in yet");
    expect(deleteAssignmentWarning(undefined, tf)).toContain("Nothing has been turned in yet");
  });

  it("hands the template, not the filled string, to the translator", () => {
    const seen: string[] = [];
    deleteAssignmentWarning(7, (template, params) => {
      seen.push(template);
      return fill(template, params);
    });
    expect(seen).toEqual(["Delete for the class? {n} turned-in takes and their marks go with it."]);
  });
});
