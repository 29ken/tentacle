/**
 * The verified-homework loop: when a student opens an assignment's attached
 * piece to play, `armHomework` records a claim here; the graded live view
 * already writes every COMPLETED run into the persisted useHistory store under
 * the same `${source}:${ext_id}` key, so a module-level subscription matches
 * new runs to the armed assignment and reports them to the class server (which
 * marks the turn-in verified and ticks the checkbox).
 *
 * Module-level on purpose: the Community tab is UNMOUNTED while the play view
 * is open (App.tsx renders pushed views instead of the tab shell), so no
 * classroom component survives to listen — but this module does.
 */
import { community, pieceKey, type Assignment, type AssignmentPiece } from "../api/community.ts";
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

let armed: ArmedHomework | null = null;
/** Run ids already sent (or in flight) so one run is never reported twice. */
const reported = new Set<string>();
let subscribed = false;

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
    key: pieceKey(piece),
    source: piece.source,
    extId: piece.ext_id,
    sinceMs: now,
    expiresMs: now + ARM_TTL_MS,
  };
  if (!subscribed) {
    subscribed = true;
    useHistory.subscribe(() => reportNewRuns());
  }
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
