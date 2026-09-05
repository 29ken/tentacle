/**
 * The homework turn-in: a graded run of an armed assignment's piece is logged as
 * PRACTICE by itself, and separately becomes the take the student can submit —
 * at which point the recording and the score go up together. The distinction is
 * the whole point (a student can't mark their own homework done), so it's what
 * these cover.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Assignment, AssignmentPiece } from "../api/community.ts";
import { accountScope } from "../state/accountScope.ts";
import { runId, type PracticeRun } from "../state/history.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useHistory } from "../state/useHistory.ts";

const submitAssignmentRun = vi.fn(async (..._args: unknown[]) => ({}));
const submitAssignmentTake = vi.fn(async (..._args: unknown[]) => ({ submission_id: 7 }));

vi.mock("../api/community.ts", async (importOriginal) => {
  const real = await importOriginal<typeof import("../api/community.ts")>();
  return { ...real, community: { submitAssignmentRun, submitAssignmentTake } };
});

const {
  armHomework,
  lastTakeSubmitted,
  pendingTurnIn,
  turnInTake,
  resetHomeworkReporter,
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
    resetHomeworkReporter();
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
    const [, classId, assignmentId, body] = submitAssignmentTake.mock.calls[0] as unknown as [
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

  it("follows the deep report when it supersedes the take's score", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ overall: 87 })] });
    expect(pendingTurnIn()).toMatchObject({ score: 87 });

    // "Get full report" re-grades the same take on the server and rewrites the
    // run's score — the take on offer has to move with it, or the student is
    // shown 79 and turns in 87.
    const id = useHistory.getState().runs[0].id;
    useHistory.getState().refine(id, { overall: 79 });
    expect(pendingTurnIn()).toMatchObject({ score: 79 });

    await turnInTake("blob:take");
    const [, , , body] = submitAssignmentTake.mock.calls[0] as unknown as [
      string,
      number,
      number,
      { score: number },
    ];
    expect(body.score).toBe(79);
    // The practice attempt already filed for this run is NOT re-sent: that
    // endpoint appends an attempt, so a resend would inflate "played Nx".
    expect(submitAssignmentRun).toHaveBeenCalledTimes(1);
  });

  it("won't rewrite the score of a take that has already gone in", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ overall: 87 })] });
    await turnInTake("blob:take");

    const id = useHistory.getState().runs[0].id;
    useHistory.getState().refine(id, { overall: 79 });
    // Filed at the number the student saw; nothing new is on offer.
    expect(pendingTurnIn()).toBeNull();
    expect(lastTakeSubmitted()).toBe(true);
    expect(submitAssignmentTake).toHaveBeenCalledTimes(1);
  });

  it("drops the claim when the account changes", () => {
    // A shared school iPad: A arms a piece and signs out, B signs in and plays
    // the same piece. Without this B's run is filed on A's assignment, under B's
    // token, and B is offered A's assignment title to turn it in to.
    armHomework(1, ASSIGNMENT, PIECE);
    accountScope.switchTo(null); // sign out
    accountScope.switchTo("student-b"); // the next student signs in

    useHistory.setState({ runs: [liveRun()] });
    expect(submitAssignmentRun).not.toHaveBeenCalled();
    expect(pendingTurnIn()).toBeNull();
  });

  it("ignores runs of another piece, and won't submit with nothing armed", async () => {
    armHomework(1, ASSIGNMENT, PIECE);
    useHistory.setState({ runs: [liveRun({ key: "pdmx:something-else" })] });
    expect(submitAssignmentRun).not.toHaveBeenCalled();
    expect(pendingTurnIn()).toBeNull();

    resetHomeworkReporter();
    await expect(turnInTake("blob:take")).rejects.toThrow(/no graded take/i);
  });
});
