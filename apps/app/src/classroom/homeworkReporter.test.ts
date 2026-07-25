/**
 * The homework turn-in: a graded run of an armed assignment's piece is logged as
 * PRACTICE by itself, and separately becomes the take the student can submit —
 * at which point the recording and the score go up together. The distinction is
 * the whole point (a student can't mark their own homework done), so it's what
 * these cover.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Assignment, AssignmentPiece } from "../api/community.ts";
import { runId, type PracticeRun } from "../state/history.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useHistory } from "../state/useHistory.ts";

const submitAssignmentRun = vi.fn(async () => ({}));
const submitAssignmentTake = vi.fn(async () => ({ submission_id: 7 }));

vi.mock("../api/community.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/community.ts")>();
  return {
    ...real,
    community: {
      submitAssignmentRun: (...a: unknown[]) => submitAssignmentRun(...(a as [])),
      submitAssignmentTake: (...a: unknown[]) => submitAssignmentTake(...(a as [])),
    },
  };
});

const {
  armHomework,
  lastTakeSubmitted,
  pendingTurnIn,
  turnInTake,
  _resetHomeworkReporter,
} = await import("./homeworkReporter.ts");

const PIECE: AssignmentPiece = {
  source: "pdmx",
  ext_id: "abc123",
  title: "Gavotte en Rondeau",
  composer: "J.S. Bach",
  instrument: "Violin",
  kind: "musicxml",
  musicxml_url: "/library/pdmx/abc123/musicxml",
};

const ASSIGNMENT = {
  id: 42,
  title: "Play the Gavotte",
  piece: PIECE,
  pieces: [PIECE],
} as unknown as Assignment;

/** A finished graded run of the attached piece, dated now so it lands inside the
 *  arm window. */
function liveRun(over: Partial<PracticeRun> = {}): PracticeRun {
  const date = over.date ?? new Date().toISOString();
  const key = over.key ?? "pdmx:abc123";
  const overall = over.overall ?? 82;
  return {
    id: runId(date, key, overall),
    key,
    title: "Gavotte en Rondeau",
    date,
    kind: "live",
    overall,
    grades: { green: 44, yellow: 8, red: 3, missing: 1 },
    ...over,
  };
}

describe("homework turn-in", () => {
  beforeEach(() => {
    submitAssignmentRun.mockClear();
    submitAssignmentTake.mockClear();
    _resetHomeworkReporter();
    useHistory.setState({ runs: [], sheets: {} });
    useCommunityAuth.setState({ token: "tok" } as never);
    // turnInTake reads the take back out of its object URL.
    vi.stubGlobal("fetch", async () => ({ blob: async () => new Blob(["audio"]) }));
  });

  it("logs a graded run as practice without turning it in", () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun()] });

    expect(submitAssignmentRun).toHaveBeenCalledTimes(1);
    expect(submitAssignmentRun.mock.calls[0]).toMatchObject([
      "tok",
      1,
      42,
      { score: 82, notes_hit: 44, notes_total: 56, piece_ext_id: "abc123" },
    ]);
    // Nothing has been submitted — that needs the student's take.
    expect(submitAssignmentTake).not.toHaveBeenCalled();
    expect(lastTakeSubmitted()).toBe(false);
  });

  it("offers the take, then sends the recording with its grade", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ overall: 82 })] });

    const take = pendingTurnIn();
    expect(take).toMatchObject({ assignmentId: 42, score: 82, pieceTitle: "Gavotte en Rondeau" });

    await turnInTake("blob:take");
    expect(submitAssignmentTake).toHaveBeenCalledTimes(1);
    const [, classId, assignmentId, body] = submitAssignmentTake.mock.calls[0] as [
      string,
      number,
      number,
      { audio: Blob; score: number; piece_ext_id: string },
    ];
    expect([classId, assignmentId]).toEqual([1, 42]);
    // The recording and the score it earned travel in the same request.
    expect(body.audio.size).toBeGreaterThan(0);
    expect(body.score).toBe(82);
    expect(body.piece_ext_id).toBe("abc123");

    // Submitted once: the same take isn't offered again.
    expect(pendingTurnIn()).toBeNull();
    expect(lastTakeSubmitted()).toBe(true);
  });

  it("offers a newer take after a replay", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ overall: 60 })] });
    await turnInTake("blob:first");
    expect(lastTakeSubmitted()).toBe(true);

    const better = liveRun({ overall: 91, date: new Date(Date.now() + 1000).toISOString() });
    useHistory.setState({ runs: [liveRun({ overall: 60 }), better] });
    expect(pendingTurnIn()).toMatchObject({ score: 91 });
    expect(lastTakeSubmitted()).toBe(false);
  });

  it("ignores runs of another piece, and won't submit with nothing armed", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ key: "pdmx:something-else" })] });
    expect(submitAssignmentRun).not.toHaveBeenCalled();
    expect(pendingTurnIn()).toBeNull();

    _resetHomeworkReporter();
    await expect(turnInTake("blob:take")).rejects.toThrow(/no graded take/i);
  });
});
