/**
 * What one live scale take IS, once it has been played: the exercise it was clocked
 * to, and the history row it earns.
 *
 * Both are decided here, off the screen, because ScalePractice's controls come
 * back to life the moment a take finishes. Between the last note and the player's
 * next tap they can change the root, the type, the routine step or the tempo —
 * and everything that describes the take (its label, its key signature, the
 * notation it is painted onto, where its sheet is filed) recomputes underneath
 * the result. A take has to be described by what was on the stand when Play was
 * pressed, so that is captured then (`TakeSnapshot`) and read back here.
 */
import type { PlayTimeline } from "../live/timeline.ts";
import type { LiveNoteState } from "../live/useLiveScore.ts";
import { liveNoteResults } from "../live/liveReport.ts";
import { countGrades, runId, type PracticeRun } from "../state/history.ts";
import { currentGraderStamp } from "../state/useSkillLevel.ts";

/** The exercise as it stood at Play — the only description of the take that holds. */
export interface TakeSnapshot {
  /** The tempo the metronome clicked this take at. */
  bpm: number;
  /** The tempo-bearing XML the server grades the recording against. */
  gradedXml: string;
  /** The tempo-stripped copy the notation and the annotated sheet are drawn from. */
  displayXml: string;
  /** The exercise name — the history key (`scale:<label>`) and the piece title. */
  label: string;
  /** Key signature, for the student model. */
  fifths: number;
  /** Where this take's notation is filed in the sheet store (content-addressed). */
  sheetKey: string;
  /** The beat grid the take was graded on — pairs live results to noteheads. */
  timeline: PlayTimeline;
}

/** The slice of the live scorer's state a finished take is judged from. */
export interface FinishedTake {
  phase: string;
  overall: number | null;
  partial: boolean;
  notes: readonly LiveNoteState[];
}

/**
 * The take the screen is describing: the one frozen at Play while it is being
 * played or its result is up, or — with no take on screen — what the controls say
 * now. That covers a take that predates any snapshot (an uploaded recording graded
 * against the controls as they stand) and a take abandoned with Reset, which goes
 * back to idle with no result to describe: the snapshot lingers until the next
 * Play, and reading it then would head the setup for the next scale with the name
 * of one that was never finished.
 */
export function takeContext(
  snap: TakeSnapshot | null,
  current: TakeSnapshot,
  phase: string,
): TakeSnapshot {
  return snap && phase !== "idle" ? snap : current;
}

/**
 * Whether a finished take is one history should know about. A take stopped early
 * ("Stop & analyze") is an in-the-moment check, never logged: it was graded only
 * on the notes reached, so three in-tune notes of a 22-note scale score ~100, and
 * every reader of history takes `overall` at face value — the routine step would
 * read cleared, the quests would pay out, "your best on this yet" would be set
 * against it, and an armed class assignment would report it to the teacher as a
 * graded attempt. PlayAlong has always refused these; scales must too.
 */
export function shouldLogTake(live: Pick<FinishedTake, "phase" | "overall" | "partial">): boolean {
  return live.phase === "done" && live.overall != null && !live.partial;
}

export interface TakeRecord {
  id: string;
  run: PracticeRun;
  /** The notation to file under the run's `detail.sheetKey`. */
  sheet: { key: string; xml: string };
}

/**
 * The history row a finished live take earns, described entirely by the take
 * that was played — or null when it earns none (see shouldLogTake).
 */
export function scaleTakeRecord(
  take: TakeSnapshot,
  live: FinishedTake,
  a4: number,
  expressive: boolean,
  date: string,
): TakeRecord | null {
  if (!shouldLogTake(live) || live.overall == null) return null;
  const key = `scale:${take.label}`;
  const id = runId(date, key, live.overall);
  return {
    id,
    sheet: { key: take.sheetKey, xml: take.displayXml },
    run: {
      id,
      key,
      title: take.label,
      date,
      kind: "live",
      bpm: take.bpm,
      a4,
      overall: live.overall,
      ...currentGraderStamp(expressive),
      grades: countGrades(live.notes.map((n) => n.grade)),
      detail: {
        notes: liveNoteResults(live.notes, take.timeline.notes, a4),
        sheetKey: take.sheetKey,
      },
    },
  };
}
