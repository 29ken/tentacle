// The practice set's last step is the one a beginner could never fill. These
// cover the ways picking their homework for them could go wrong: showing a
// teacher their own classwork, re-offering something already turned in or
// already played, offering a PDF the grader can't read, or burying the piece
// that's overdue under one due next month.
import { describe, expect, it } from "vitest";

import type { ClassroomDetail } from "../api/community.ts";
import { daysUntilDue, homeworkSubtitle, pickHomework } from "./homework.ts";

const NOW = new Date(2026, 7, 11); // 11 Aug 2026, local

const piece = (ext: string, kind = "musicxml") => ({
  source: "pdmx",
  ext_id: ext,
  title: `Piece ${ext}`,
  composer: null,
  instrument: null,
  kind,
  musicxml_url: `https://x/${ext}.xml`,
});

let nextId = 1;
const assignment = (over = {}) => ({
  id: nextId++,
  title: "Practice this",
  body: "",
  piece_title: null,
  pieces: [piece("a")],
  piece: piece("a"),
  due_at: null,
  created_at: "2026-08-01T00:00:00Z",
  author: { username: "t", display_name: "T", instrument: "", avatar: "" },
  done: false,
  done_count: 0,
  verified: false,
  attempts: 0,
  best_score: null,
  verified_count: 0,
  played_pieces: [],
  ...over,
});

const klass = (over = {}): ClassroomDetail => ({
  id: 1,
  name: "Orchestra 6",
  code: "",
  created_at: "2026-01-01T00:00:00Z",
  owner: { username: "t", display_name: "T", instrument: "", avatar: "" },
  role: "student" as const,
  is_owner: false,
  member_count: 2,
  members: [],
  pending: [],
  assignments: [assignment()],
  ...over,
});

describe("daysUntilDue", () => {
  it("counts forward, backward, and treats undated as never-urgent", () => {
    expect(daysUntilDue("2026-08-11", NOW)).toBe(0);
    expect(daysUntilDue("2026-08-14", NOW)).toBe(3);
    expect(daysUntilDue("2026-08-09", NOW)).toBe(-2);
    expect(daysUntilDue(null, NOW)).toBe(Infinity);
    expect(daysUntilDue("not-a-date", NOW)).toBe(Infinity);
  });
});

describe("pickHomework", () => {
  it("returns the assignment's piece for a student", () => {
    const hw = pickHomework([klass()], NOW);
    expect(hw?.piece.ext_id).toBe("a");
    expect(hw?.className).toBe("Orchestra 6");
  });

  it("never offers a teacher their own classwork", () => {
    // A teacher's assignments are what they SET, not what they owe.
    expect(pickHomework([klass({ role: "teacher" })], NOW)).toBeNull();
  });

  it("skips work already turned in", () => {
    expect(pickHomework([klass({ assignments: [assignment({ done: true })] })], NOW)).toBeNull();
  });

  it("skips a piece already played, and moves to the next one", () => {
    const a = assignment({
      pieces: [piece("a"), piece("b")],
      played_pieces: ["pdmx:a"],
    });
    expect(pickHomework([klass({ assignments: [a] })], NOW)?.piece.ext_id).toBe("b");
  });

  it("returns null once every piece has been played", () => {
    const a = assignment({ pieces: [piece("a")], played_pieces: ["pdmx:a"] });
    expect(pickHomework([klass({ assignments: [a] })], NOW)).toBeNull();
  });

  it("ignores an external piece the grader can't read", () => {
    // A PDF or an IMSLP link can't be a graded play-along, so it must not be
    // offered as one — the row would open onto nothing.
    const a = assignment({ pieces: [piece("a", "external")], piece: piece("a", "external") });
    expect(pickHomework([klass({ assignments: [a] })], NOW)).toBeNull();
  });

  it("puts the soonest due date first, overdue included", () => {
    const soon = assignment({ due_at: "2026-08-13", pieces: [piece("soon")] });
    const later = assignment({ due_at: "2026-09-30", pieces: [piece("later")] });
    const overdue = assignment({ due_at: "2026-08-05", pieces: [piece("overdue")] });
    const hw = pickHomework([klass({ assignments: [later, soon, overdue] })], NOW);
    expect(hw?.piece.ext_id).toBe("overdue");
  });

  it("prefers dated work over undated", () => {
    const undated = assignment({ due_at: null, pieces: [piece("undated")] });
    const dated = assignment({ due_at: "2026-12-01", pieces: [piece("dated")] });
    expect(pickHomework([klass({ assignments: [undated, dated] })], NOW)?.piece.ext_id).toBe("dated");
  });

  it("falls back to the newest assignment when nothing is dated", () => {
    const old = assignment({ created_at: "2026-08-01T00:00:00Z", pieces: [piece("old")] });
    const fresh = assignment({ created_at: "2026-08-10T00:00:00Z", pieces: [piece("fresh")] });
    expect(pickHomework([klass({ assignments: [old, fresh] })], NOW)?.piece.ext_id).toBe("fresh");
  });

  it("looks across every class the student is in", () => {
    const a = klass({ id: 1, name: "A", assignments: [assignment({ due_at: "2026-09-01" })] });
    const b = klass({
      id: 2,
      name: "B",
      assignments: [assignment({ due_at: "2026-08-12", pieces: [piece("b")] })],
    });
    expect(pickHomework([a, b], NOW)?.className).toBe("B");
  });

  it("is null with no classes at all", () => {
    expect(pickHomework([], NOW)).toBeNull();
  });
});

describe("homeworkSubtitle", () => {
  const base = {
    classId: 1, className: "Orchestra 6", assignmentId: 1,
    assignmentTitle: "Week 3", piece: piece("a"),
  };
  it("names the class and how long is left", () => {
    expect(homeworkSubtitle({ ...base, dueAt: "2026-08-11" }, NOW)).toBe(
      "Homework · Orchestra 6 · due today",
    );
    expect(homeworkSubtitle({ ...base, dueAt: "2026-08-12" }, NOW)).toBe(
      "Homework · Orchestra 6 · due tomorrow",
    );
    expect(homeworkSubtitle({ ...base, dueAt: "2026-08-16" }, NOW)).toBe(
      "Homework · Orchestra 6 · due in 5 days",
    );
    expect(homeworkSubtitle({ ...base, dueAt: "2026-08-04" }, NOW)).toBe(
      "Homework · Orchestra 6 · overdue",
    );
    expect(homeworkSubtitle({ ...base, dueAt: null }, NOW)).toBe("Homework · Orchestra 6");
  });
});
