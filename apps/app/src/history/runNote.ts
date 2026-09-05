/**
 * The prefilled first draft of a session note.
 *
 * WHY THIS EXISTS. Practice journals die on the blank page: a text box asking
 * "how did that go?" gets filled in twice and then never again. The grader
 * already knows how it went — which piece, which bars, at what tempo, what it
 * scored, and which way the intonation is leaning compared with the last take —
 * so the player should be *editing a sentence*, not writing one.
 *
 * Everything here is derived, never stored: the stub is regenerated each time
 * the editor opens, so it always reflects the run's current numbers. Only what
 * the player actually keeps is persisted (PracticeRun.note).
 */
import { runTendency, type PracticeRun } from "../state/history.ts";

/**
 * The measures a take actually covered, from the per-note `measure` numbers the
 * server attaches. Null when the run kept no per-note detail, or came from an
 * older server that didn't send measure numbers — in which case the stub simply
 * doesn't claim a bar range.
 */
export function measureRange(run: PracticeRun): [number, number] | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const n of run.detail?.notes ?? []) {
    if (n.measure == null) continue;
    if (n.measure < lo) lo = n.measure;
    if (n.measure > hi) hi = n.measure;
  }
  return hi < lo ? null : [lo, hi];
}

/** Signed cents, rounded — "+6¢" / "-3¢" / "0¢" (same formatting as the
 *  intonation-lean row in the Account tab's History panel). */
function cents(v: number): string {
  const r = Math.round(v);
  return `${r > 0 ? "+" : ""}${r}¢`;
}

/** "12 clean, 3 shaky" — zero-count buckets are dropped rather than printed as 0. */
function tally(run: PracticeRun): string {
  const g = run.grades;
  return [
    g.green ? `${g.green} clean` : "",
    g.yellow ? `${g.yellow} shaky` : "",
    g.red ? `${g.red} off` : "",
    g.missing ? `${g.missing} missed` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * A one-line draft of what this session was, e.g.
 * "Worked m12–16 of Bach Partita at 80 bpm, scored 84, 12 clean, 3 shaky,
 * intonation +6¢ → +2¢".
 *
 * `prev` is the same piece's previous run (history is newest-first, so it is
 * the next entry along); when it carries an intonation reading the stub shows
 * the movement rather than a bare number, which is the part a player can act on.
 */
export function stubNote(run: PracticeRun, prev?: PracticeRun | null): string {
  const range = measureRange(run);
  const bars = range ? (range[0] === range[1] ? `m${range[0]}` : `m${range[0]}–${range[1]}`) : null;
  const parts: string[] = [
    `Worked ${bars ? `${bars} of ${run.title}` : run.title}${run.bpm ? ` at ${run.bpm} bpm` : ""}`,
    `scored ${Math.round(run.overall)}`,
  ];

  const counts = tally(run);
  if (counts) parts.push(counts);

  const now = runTendency(run);
  const before = prev ? runTendency(prev) : null;
  if (now != null) {
    // Only claim movement when the rounded readings actually differ — "+2¢ → +2¢"
    // reads as a finding when it is really just noise.
    parts.push(
      before != null && Math.round(before) !== Math.round(now)
        ? `intonation ${cents(before)} → ${cents(now)}`
        : `intonation ${cents(now)}`,
    );
  }

  return parts.join(", ");
}
