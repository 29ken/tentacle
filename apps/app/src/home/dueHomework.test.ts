import { describe, expect, it } from "vitest";
import type { Assignment, ClassroomDetail, ClassroomSummary } from "../api/community.ts";
import { dueHomework } from "./dueHomework.ts";

const me = { username: "amy", display_name: "Amy", instrument: "", avatar: "" };

function assignment(over: Partial<Assignment>): Assignment {
  return {
    id: 1,
    title: "Minuet",
    body: "",
    piece_title: null,
    piece: null,
    pieces: [],
    due_at: null,
    created_at: "2026-08-20T10:00:00Z",
    author: me,
    done: false,
    done_count: 0,
    verified: false,
    attempts: 0,
    best_score: null,
    verified_count: 0,
    ...over,
  } as Assignment;
}

function summary(id: number, name: string, over: Partial<ClassroomSummary> = {}): ClassroomSummary {
  return {
    id,
    name,
    code: "",
    role: "student",
    status: "active",
    owner: me,
    member_count: 1,
    assignment_count: 0,
    ...over,
  };
}

function detail(id: number, assignments: Assignment[], role: "student" | "teacher" = "student"): ClassroomDetail {
  return {
    id,
    name: `Class ${id}`,
    code: "",
    created_at: "2026-08-01T00:00:00Z",
    owner: me,
    role,
    is_owner: false,
    member_count: 1,
    members: [],
    pending: [],
    assignments,
  } as ClassroomDetail;
}

describe("dueHomework", () => {
  it("lists outstanding work due within the week, soonest first, across classes", () => {
    const classes = [summary(1, "Orchestra"), summary(2, "Tuesday lesson")];
    const details = {
      1: detail(1, [
        assignment({ id: 10, title: "Scale", due_at: "2026-09-02" }),
        assignment({ id: 11, title: "Done already", due_at: "2026-08-30", done: true }),
        assignment({ id: 12, title: "Next month", due_at: "2026-09-20" }),
        assignment({ id: 13, title: "Yesterday", due_at: "2026-08-28" }),
      ]),
      2: detail(2, [
        assignment({ id: 20, title: "Minuet", due_at: "2026-08-29" }),
        assignment({ id: 21, title: "Turned in", due_at: "2026-08-31", requires_recording: true, submitted: true }),
        assignment({ id: 22, title: "Still owed", due_at: "2026-08-31", requires_recording: true, submitted: false }),
      ]),
    };
    const due = dueHomework(classes, details, "2026-08-29");
    expect(due.map((d) => [d.className, d.assignment.title])).toEqual([
      ["Tuesday lesson", "Minuet"],
      ["Tuesday lesson", "Still owed"],
      ["Orchestra", "Scale"],
    ]);
  });

  it("skips classes the player teaches, hasn't been approved into, or has no detail for", () => {
    const classes = [
      summary(1, "Mine", { role: "teacher" }),
      summary(2, "Waiting", { status: "pending" }),
      summary(3, "Not loaded"),
    ];
    const details = {
      1: detail(1, [assignment({ due_at: "2026-08-30" })], "teacher"),
      2: detail(2, [assignment({ due_at: "2026-08-30" })]),
    };
    expect(dueHomework(classes, details, "2026-08-29")).toEqual([]);
  });

  it("is empty with no classes", () => {
    expect(dueHomework(undefined, {}, "2026-08-29")).toEqual([]);
  });
});
