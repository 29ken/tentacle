import { describe, expect, it } from "vitest";
import type { Assignment, ClassroomDetail, StreamPost } from "../api/community.ts";
import { applyTurnIn, classCardLabel, classCardStatus, dayAfter } from "./classCardStatus.ts";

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

function post(created_at: string): StreamPost {
  return { id: 1, body: "hi", created_at, author: me };
}

function cls(over: Partial<ClassroomDetail>): ClassroomDetail {
  return {
    id: 5,
    name: "Orchestra 6",
    code: "",
    created_at: "2026-08-01T00:00:00Z",
    owner: me,
    role: "student",
    is_owner: false,
    member_count: 1,
    members: [],
    pending: [],
    assignments: [],
    ...over,
  } as ClassroomDetail;
}

describe("dayAfter", () => {
  it("adds days across a month end without a timezone in the way", () => {
    expect(dayAfter("2026-08-29", 6)).toBe("2026-09-04");
    expect(dayAfter("2026-12-31", 1)).toBe("2027-01-01");
  });
});

describe("classCardStatus", () => {
  it("counts outstanding work due within the week, today included", () => {
    const c = cls({
      assignments: [
        assignment({ id: 1, due_at: "2026-08-29" }), // today
        assignment({ id: 2, due_at: "2026-09-04" }), // last day of the window
        assignment({ id: 3, due_at: "2026-09-05" }), // just outside
        assignment({ id: 4, due_at: "2026-08-28" }), // already past
        assignment({ id: 5, due_at: "2026-09-01", done: true }), // ticked off
        assignment({ id: 6, due_at: "2026-09-01", requires_recording: true, submitted: true }),
        assignment({ id: 7, due_at: "2026-09-01", requires_recording: true, submitted: false }),
        assignment({ id: 8, due_at: null }),
      ],
    });
    expect(classCardStatus(c, "2026-08-29", null).dueSoon).toBe(3); // 1, 2, 7
  });

  it("counts everything falling due for the teacher, handed in or not", () => {
    const c = cls({
      role: "teacher",
      assignments: [
        assignment({ id: 1, due_at: "2026-08-30", done: true }),
        assignment({ id: 2, due_at: "2026-08-31" }),
      ],
    });
    expect(classCardStatus(c, "2026-08-29", null).dueSoon).toBe(2);
  });

  it("flags nothing as new until the class has been opened once", () => {
    const c = cls({
      assignments: [assignment({ created_at: "2026-08-28T09:00:00Z" })],
      posts: [post("2026-08-28T09:00:00Z")],
    });
    expect(classCardStatus(c, "2026-08-29", null).fresh).toBe(0);
  });

  it("counts assignments and announcements posted since it was last opened", () => {
    const c = cls({
      assignments: [
        assignment({ id: 1, created_at: "2026-08-28T09:00:00Z" }),
        assignment({ id: 2, created_at: "2026-08-26T09:00:00Z" }),
      ],
      posts: [post("2026-08-28T12:00:00Z"), post("2026-08-27T12:00:00Z")],
    });
    expect(classCardStatus(c, "2026-08-29", "2026-08-27T18:00:00Z").fresh).toBe(2);
    // The seen stamp is the app's ISO form; the server's has no fraction — both parse.
    expect(classCardStatus(c, "2026-08-29", "2026-08-27T18:00:00.000Z").fresh).toBe(2);
  });

  it("never tells the teacher their own posts are new", () => {
    const c = cls({
      role: "teacher",
      assignments: [assignment({ created_at: "2026-08-28T09:00:00Z" })],
    });
    expect(classCardStatus(c, "2026-08-29", "2026-08-01T00:00:00Z").fresh).toBe(0);
  });

  it("is quiet with no detail yet", () => {
    expect(classCardStatus(undefined, "2026-08-29", null)).toEqual({ dueSoon: 0, fresh: 0 });
  });
});

describe("applyTurnIn", () => {
  const graded = assignment({
    id: 3,
    due_at: "2026-08-25",
    requires_recording: true,
    submitted: false,
    submitted_count: 4,
  });

  it("records what the SERVER said was submitted, not a guessed done", () => {
    const after = applyTurnIn(graded, { submitted: true, done: true, score: 88 });
    expect(after.submitted).toBe(true);
    expect(after.done).toBe(true);
    expect(after.submitted_best).toBe(88);
    expect(after.submitted_count).toBe(5);
    expect(after.done_count).toBe(1);
  });

  it("clears the card's own 'due this week' count, which reads submitted", () => {
    // The bug in one line: writing `done` alone left this counting the
    // assignment the student had just handed in.
    const before = cls({ assignments: [graded] });
    expect(classCardStatus(before, "2026-08-24", null).dueSoon).toBe(1);

    const turnedIn = applyTurnIn(graded, { submitted: true, done: true, score: 88 });
    expect(classCardStatus(cls({ assignments: [turnedIn] }), "2026-08-24", null).dueSoon).toBe(0);
  });

  it("leaves the mark alone for a take nothing graded", () => {
    // A PDF part or a piece-less recording: the teacher's mark becomes the score.
    const after = applyTurnIn(graded, { submitted: true, done: true, score: null });
    expect(after.submitted).toBe(true);
    expect(after.submitted_best).toBeUndefined();
  });

  it("doesn't double-count a second take of the same assignment", () => {
    const once = applyTurnIn(graded, { submitted: true, done: true, score: 71 });
    const twice = applyTurnIn(once, { submitted: true, done: true, score: 64 });
    expect(twice.submitted_count).toBe(5);
    expect(twice.done_count).toBe(1);
    expect(twice.submitted_best).toBe(71); // the best take stands
  });
});

describe("classCardLabel", () => {
  it("joins the parts it has and says nothing otherwise", () => {
    expect(classCardLabel({ dueSoon: 2, fresh: 1 })).toBe("2 due this week · 1 new");
    expect(classCardLabel({ dueSoon: 1, fresh: 0 })).toBe("1 due this week");
    expect(classCardLabel({ dueSoon: 0, fresh: 3 })).toBe("3 new");
    expect(classCardLabel({ dueSoon: 0, fresh: 0 })).toBeNull();
  });
});
