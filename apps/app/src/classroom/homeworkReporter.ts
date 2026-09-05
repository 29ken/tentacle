/**
 * The homework loop: when a student opens an assignment's attached piece to
 * play, `armHomework` records a claim here; the graded live view already writes
 * every COMPLETED run into the persisted useHistory store under the same
 * `${source}:${ext_id}` key, so a module-level subscription matches new runs to
 * the armed assignment.
 *
 * Two different things happen to a matched run:
 *
 *  - it is reported to the class server as a PRACTICE ATTEMPT (score only), which
 *    is what gives the teacher "played 3x, best 78"; and
 *  - it becomes the pending TURN-IN — the take the student can submit from the
 *    results screen, which uploads the recording together with the grade it
 *    earned. That, not a checkbox, is what marks the homework done.
 *
 * Module-level on purpose: the Community tab is UNMOUNTED while the play view
 * is open (App.tsx renders pushed views instead of the tab shell), so no
 * classroom component survives to listen — but this module does.
 */
import { community, pieceKey, type Assignment, type AssignmentPiece } from "../api/community.ts";
import { accountScope } from "../state/accountScope.ts";
import type { PracticeRun } from "../state/history.ts";
import { useCommunityAuth } from "../state/useCommunityAuth.ts";
import { useHistory } from "../state/useHistory.ts";

/** How long an armed assignment keeps claiming matching runs (extended while
 *  runs keep landing). Long enough for a full practice session on the piece;
 *  short enough that tomorrow's casual Library play of the same piece isn't
 *  silently filed as homework. */
const ARM_TTL_MS = 2 * 60 * 60 * 1000;

interface ArmedHomework {
  classId: number;
  assignmentId: number;
  assignmentTitle: string;
  pieceTitle: string;
  /** PracticeRun.key of a full-piece run of the attached piece. Bar-range and
   *  alternate-part runs get suffixed keys, so only whole-piece runs match.
   *  Also names the piece to the server — an assignment can set several, and
   *  this is the one the student opened. */
  key: string;
  source: string;
  extId: string;
  /** Runs recorded before arming never count. */
  sinceMs: number;
  expiresMs: number;
}

/** The take the student can turn in right now: the newest graded run of the
 *  armed assignment's piece, and where to file it. */
export interface PendingTurnIn {
  classId: number;
  assignmentId: number;
  assignmentTitle: string;
  pieceTitle: string;
  source: string;
  extId: string;
  runId: string;
  score: number;
  notesHit?: number;
  notesTotal?: number;
}

let armed: ArmedHomework | null = null;
/** Run ids already reported as practice (or in flight) so one run is never
 *  counted twice. */
const reported = new Set<string>();
/** Run ids already turned in, so the results screen says so instead of offering
 *  to send the same take again. */
const turnedIn = new Set<string>();
let pending: PendingTurnIn | null = null;
let subscribed = false;

const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

/** Subscribe to changes in what can be turned in (React's useSyncExternalStore
 *  shape). */
export function subscribeTurnIn(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** The take waiting to be turned in, or null when there's nothing to submit —
 *  no armed assignment, no graded run yet, or this one is already in. */
export function pendingTurnIn(): PendingTurnIn | null {
  if (pending && turnedIn.has(pending.runId)) return null;
  return pending;
}

/** Whether the newest matched take has already been submitted — the results
 *  screen shows "Turned in" rather than the button. */
export function lastTakeSubmitted(): boolean {
  return pending != null && turnedIn.has(pending.runId);
}

/** Call right before opening one of an assignment's pieces in the graded live
 *  view. Re-arming — another piece of the same assignment, another assignment —
 *  just replaces the claim, so the run is filed against whatever is open now. */
export function armHomework(
  classId: number,
  assignment: Assignment,
  piece: AssignmentPiece | null = assignment.piece,
): void {
  if (!piece) return;
  const now = Date.now();
  armed = {
    classId,
    assignmentId: assignment.id,
    assignmentTitle: assignment.title,
    pieceTitle: piece.title,
    key: pieceKey(piece),
    source: piece.source,
    extId: piece.ext_id,
    sinceMs: now,
    expiresMs: now + ARM_TTL_MS,
  };
  // A fresh claim has no take behind it yet — don't offer the previous piece's.
  pending = null;
  emit();
  if (!subscribed) {
    subscribed = true;
    useHistory.subscribe(() => {
      reportNewRuns();
      // After, not before: a run that has only just matched is offered by
      // reportNewRuns, and this then keeps that offer in step with later edits
      // to its score.
      refreshPendingScore();
    });
  }
}

/** Upload the pending take — its audio and the score it earned, in one request.
 *  Resolves to the score that was filed; throws with a message worth showing. */
export async function turnInTake(recordingUrl: string): Promise<number> {
  const take = pendingTurnIn();
  if (!take) throw new Error("There's no graded take to turn in.");
  const token = useCommunityAuth.getState().token;
  if (!token) throw new Error("Sign in to your class account to turn this in.");
  const audio = await fetch(recordingUrl).then((r) => r.blob());
  if (audio.size === 0) throw new Error("That take didn't record any audio.");
  await community.submitAssignmentTake(token, take.classId, take.assignmentId, {
    audio,
    score: take.score,
    notes_hit: take.notesHit,
    notes_total: take.notesTotal,
    piece_source: take.source,
    piece_ext_id: take.extId,
  });
  turnedIn.add(take.runId);
  emit();
  return take.score;
}

/**
 * Follow the pending take's score when the deep report supersedes it.
 *
 * A live take is recorded with the on-device score and offered for turn-in
 * straight away; pressing "Get full report" then re-grades the SAME take on the
 * server and rewrites the run's `overall` (history.withDeepScore). The take on
 * offer has to follow, or the student would be shown the refined score and turn
 * in the quick one.
 *
 * Only the un-submitted offer moves — a take already turned in was filed with
 * the number the student saw at the time, and rewriting that behind the
 * teacher's back would be worse than a slightly stale grade.
 *
 * The PRACTICE ATTEMPT already POSTed for this run is deliberately left alone:
 * the endpoint appends an attempt (it answers with `attempts`), so re-sending
 * would tell the teacher the piece was played one more time than it was. The
 * attempt is the "played 3x" tally; the turn-in is the graded artefact.
 */
function refreshPendingScore(): void {
  if (!pending || turnedIn.has(pending.runId)) return;
  const run = useHistory.getState().runs.find((r) => r.id === pending!.runId);
  if (!run || typeof run.overall !== "number") return;
  const score = Math.min(100, Math.max(0, run.overall));
  if (score === pending.score) return;
  pending = { ...pending, score };
  emit();
}

function reportNewRuns(): void {
  if (armed && Date.now() > armed.expiresMs) armed = null;
  if (!armed) return;
  const token = useCommunityAuth.getState().token;
  if (!token) return;
  const claim = armed;
  for (const run of useHistory.getState().runs) {
    if (run.kind !== "live" || run.key !== claim.key) continue;
    if (reported.has(run.id) || typeof run.overall !== "number") continue;
    if (new Date(run.date).getTime() < claim.sinceMs) continue;
    reported.add(run.id);
    claim.expiresMs = Date.now() + ARM_TTL_MS; // still at it — keep the claim alive
    offerTurnIn(claim, run);
    const g = run.grades;
    void community
      .submitAssignmentRun(token, claim.classId, claim.assignmentId, {
        score: Math.min(100, Math.max(0, run.overall)),
        notes_hit: g ? g.green : undefined,
        notes_total: g ? g.green + g.yellow + g.red + g.missing : undefined,
        piece_source: claim.source,
        piece_ext_id: claim.extId,
      })
      .catch(() => {
        reported.delete(run.id); // offline / flaky — retry on the next history change
      });
  }
}

/** The newest matched run is the one the results screen is showing, so it's the
 *  one whose recording is still in hand — make it the take on offer. */
function offerTurnIn(claim: ArmedHomework, run: PracticeRun): void {
  const g = run.grades;
  pending = {
    classId: claim.classId,
    assignmentId: claim.assignmentId,
    assignmentTitle: claim.assignmentTitle,
    pieceTitle: claim.pieceTitle,
    source: claim.source,
    extId: claim.extId,
    runId: run.id,
    score: Math.min(100, Math.max(0, run.overall)),
    notesHit: g ? g.green : undefined,
    notesTotal: g ? g.green + g.yellow + g.red + g.missing : undefined,
  };
  emit();
}

/** Forget every claim and every run this module has seen. */
export function resetHomeworkReporter(): void {
  armed = null;
  pending = null;
  reported.clear();
  turnedIn.clear();
  emit();
}

/**
 * A claim outlives the tab it was armed from — that is the point — so it has to
 * go when the ACCOUNT changes.
 *
 * On a shared school iPad, student A opening an assignment's piece and then
 * signing out left the claim standing for its two-hour window. B signs in, plays
 * the same piece in the graded live view, and the run is filed as practice on A's
 * assignment under B's token, with the results screen offering to "turn in this
 * take" to an assignment B has never opened.
 */
accountScope.register({
  reload: resetHomeworkReporter,
  // Nothing here is persisted, so there is no anonymous bucket to merge.
  absorbAnon: () => {},
});
