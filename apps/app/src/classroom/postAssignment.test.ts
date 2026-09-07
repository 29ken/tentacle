/**
 * Posting an assignment whose part upload fails.
 *
 * The composer stays on screen holding the whole form, so the teacher's natural
 * move is to fix the file and tap the button again. That must SAVE the
 * assignment already posted, not post a second one — a duplicate is a second
 * card in the class, a second push notification to every student, and two sets
 * of takes and grades that then have to be reconciled by hand.
 */
import { describe, expect, it, vi } from "vitest";
import type { ClassroomDetail } from "../api/community.ts";
import {
  MAX_PART_BYTES,
  partProblem,
  postAssignment,
  type AssignmentFields,
  type AssignmentWrites,
} from "./postAssignment.ts";

const FIELDS: AssignmentFields = {
  title: "Week 3 — Holst, 2nd violin",
  body: "",
  pieces: [],
  due_at: null,
  topic_id: null,
  needs_recording: false,
};

/** A class detail with one assignment on it — enough for the id fallbacks. */
function detail(assignmentId: number): ClassroomDetail {
  return { assignments: [{ id: assignmentId }] } as unknown as ClassroomDetail;
}

function file(name: string, size: number): File {
  return { name, size } as unknown as File;
}

/** The server's writes, recording what was called with what. */
function writes(over: Partial<AssignmentWrites> = {}) {
  const calls: string[] = [];
  const api: AssignmentWrites = {
    add: vi.fn(async () => {
      calls.push("add");
      return { ...detail(41), assignment_id: 41 };
    }),
    edit: vi.fn(async (id) => {
      calls.push(`edit:${id}`);
      return detail(id);
    }),
    uploadPart: vi.fn(async (id) => void calls.push(`upload:${id}`)),
    removePart: vi.fn(async (id) => void calls.push(`remove:${id}`)),
    reread: vi.fn(async () => {
      calls.push("reread");
      return detail(41);
    }),
    ...over,
  };
  return { api, calls };
}

describe("postAssignment", () => {
  it("posts, then uploads the part, then re-reads the class", async () => {
    const { api, calls } = writes();
    const onPosted = vi.fn();
    await postAssignment(api, {
      assignmentId: null,
      fields: FIELDS,
      part: file("holst.pdf", 3_000_000),
      dropPart: false,
      onPosted,
    });
    expect(calls).toEqual(["add", "upload:41", "reread"]);
    expect(onPosted).toHaveBeenCalledWith(41);
  });

  it("hands the new id over BEFORE the upload that fails", async () => {
    // This is the whole fix: the composer has to learn the row exists even
    // though the post as a whole threw.
    const { api } = writes({
      uploadPart: vi.fn(async () => {
        throw new Error("that file is too big (max 8 MB)");
      }),
    });
    const onPosted = vi.fn();
    await expect(
      postAssignment(api, {
        assignmentId: null,
        fields: FIELDS,
        part: file("holst.pdf", 3_000_000),
        dropPart: false,
        onPosted,
      }),
    ).rejects.toThrow("too big");
    expect(onPosted).toHaveBeenCalledWith(41);
  });

  it("retrying after a failed upload edits the posted row instead of posting again", async () => {
    let failUpload = true;
    const { api, calls } = writes({
      uploadPart: vi.fn(async (id) => {
        if (failUpload) throw new Error("Can't reach the practice server.");
        calls.push(`upload:${id}`);
      }),
    });
    let posted: number | null = null;
    const attempt = (part: File) =>
      postAssignment(api, {
        assignmentId: posted,
        fields: FIELDS,
        part,
        dropPart: false,
        onPosted: (id) => {
          posted = id;
        },
      });

    await expect(attempt(file("holst.pdf", 7_000_000))).rejects.toThrow();
    failUpload = false;
    await attempt(file("holst-small.pdf", 900_000));

    expect(api.add).toHaveBeenCalledTimes(1); // ONE assignment, one notification
    expect(api.edit).toHaveBeenCalledWith(41, FIELDS);
    expect(calls).toEqual(["add", "edit:41", "upload:41", "reread"]);
  });

  it("refuses an oversize part before anything is posted", async () => {
    const { api, calls } = writes();
    await expect(
      postAssignment(api, {
        assignmentId: null,
        fields: FIELDS,
        part: file("scan.pdf", 14_000_000),
        dropPart: false,
        onPosted: vi.fn(),
      }),
    ).rejects.toThrow(/at most 8 MB/);
    expect(calls).toEqual([]); // no row, no push, nothing to clean up
  });

  it("removes a part the teacher took off, and leaves an untouched one alone", async () => {
    const dropped = writes();
    await postAssignment(dropped.api, {
      assignmentId: 41,
      fields: FIELDS,
      part: null,
      dropPart: true,
      onPosted: vi.fn(),
    });
    expect(dropped.calls).toEqual(["edit:41", "remove:41", "reread"]);

    const kept = writes();
    await postAssignment(kept.api, {
      assignmentId: 41,
      fields: FIELDS,
      part: null,
      dropPart: false,
      onPosted: vi.fn(),
    });
    expect(kept.calls).toEqual(["edit:41"]);
  });

  it("falls back to the newest assignment on a server that echoes no id", async () => {
    const { api } = writes({ add: vi.fn(async () => detail(77)) });
    const onPosted = vi.fn();
    await postAssignment(api, {
      assignmentId: null,
      fields: FIELDS,
      part: file("holst.pdf", 10),
      dropPart: false,
      onPosted,
    });
    expect(onPosted).toHaveBeenCalledWith(77);
  });
});

describe("partProblem", () => {
  it("mirrors the server's ceiling", () => {
    expect(partProblem(file("scan.pdf", MAX_PART_BYTES))).toBeNull();
    expect(partProblem(file("scan.pdf", MAX_PART_BYTES + 1))).toMatch(/at most 8 MB/);
  });

  it("names the file and its size, so the teacher knows what to shrink", () => {
    expect(partProblem(file("holst-2nd-violin.pdf", 14_000_000))).toContain(
      "“holst-2nd-violin.pdf” is 14 MB",
    );
  });

  it("catches an empty pick, and passes anything reasonable", () => {
    expect(partProblem(file("empty.pdf", 0))).toMatch(/empty/);
    expect(partProblem(file("part.pdf", 900_000))).toBeNull();
    expect(partProblem(null)).toBeNull();
  });
});
