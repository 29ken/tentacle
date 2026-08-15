/**
 * practiceSummary — one plain-language read of a graded take ("About 8 in 10
 * notes landed in tune; you lean 9¢ sharp; measure 7 cost the most."), stitched
 * deterministically from metrics the engine already computed — nothing new is
 * measured. The recommendations list says what to drill next; this says how the
 * take actually went. Pure and unit-tested; returns null when the take is too
 * sparse to say anything honest.
 */
import type { PerformanceReport, ReportAnalysis } from "../api/client.ts";

const MIN_NOTES = 4; // fewer graded notes than this and any phrase is noise
const TIMING_LEAN_MS = 30; // mean early/late beyond this reads as rushing/dragging
const STEADY_GOOD = 8; // ±¢ at/under which sustains are praiseworthy
const STEADY_BAD = 18; // ±¢ at/over which sustains are worth calling out

function accuracyPhrase(report: PerformanceReport): string | null {
  const graded = report.notes.filter((n) => n.pitch_name !== "rest");
  if (graded.length < MIN_NOTES) return null;
  const f = graded.filter((n) => n.grade === "green").length / graded.length;
  if (f >= 0.92) return "Nearly every note landed in tune";
  if (f >= 0.72) return `About ${Math.round(f * 10)} in 10 notes landed in tune`;
  if (f >= 0.45) return "Roughly half the notes landed in tune";
  return "Most notes missed the pitch center";
}

function tendencyPhrase(a: ReportAnalysis, plainWords: boolean): string | null {
  const t = a.pitch_tendency_cents;
  if (t == null) return null;
  if (Math.abs(t) < 3) return "your pitch center is balanced";
  const dir = t > 0 ? "sharp" : "flat";
  const lopsided =
    t > 0 ? a.sharp_note_count > 2 * a.flat_note_count : a.flat_note_count > 2 * a.sharp_note_count;
  // Plain words: "sharp"/"flat" are lesson-one vocabulary, the ¢ figure isn't —
  // size becomes "a little"/"quite" instead of a number.
  const size = plainWords
    ? Math.abs(t) < 10
      ? "a little"
      : "quite"
    : `${Math.abs(Math.round(t))}¢`;
  return `you lean ${size} ${dir}${lopsided ? ` — most misses were ${dir}` : ""}`;
}

function steadinessPhrase(a: ReportAnalysis, plainWords: boolean): string | null {
  const s = a.steadiness_cents;
  if (s == null) return null;
  if (s <= STEADY_GOOD) return plainWords ? "long notes hold steady" : "sustained notes hold steady";
  if (s >= STEADY_BAD) {
    return plainWords ? "long notes wobble" : `sustained notes wander (±${Math.round(s)}¢)`;
  }
  return null; // mid-band: not worth a sentence either way
}

function timingPhrase(report: PerformanceReport): string | null {
  const offs = report.notes
    .map((n) => n.timing_ms_off)
    .filter((x): x is number => x != null);
  if (offs.length < MIN_NOTES) return null;
  const mean = offs.reduce((s, x) => s + x, 0) / offs.length;
  if (mean <= -TIMING_LEAN_MS) return "you tend to rush the beat";
  if (mean >= TIMING_LEAN_MS) return "you tend to drag behind the beat";
  return null;
}

function weakestPhrase(a: ReportAnalysis): string | null {
  const w = a.weakest_measures?.[0];
  return w ? `measure ${w.measure} cost the most` : null;
}

/** The whole take in one sentence, or null when there is nothing honest to say.
 *  `plainWords` (Beginner strictness) swaps the ¢ figures for lesson-one words —
 *  the reader may be eleven, and "9¢" tells them nothing "a little sharp" doesn't. */
export function practiceSummary(
  report: PerformanceReport,
  { plainWords = false }: { plainWords?: boolean } = {},
): string | null {
  const a = report.analysis;
  const parts = [
    accuracyPhrase(report),
    a ? tendencyPhrase(a, plainWords) : null,
    a ? steadinessPhrase(a, plainWords) : null,
    timingPhrase(report),
    a ? weakestPhrase(a) : null,
  ].filter((p): p is string => p != null);
  if (parts.length === 0) return null;
  const [head, ...rest] = parts;
  return rest.length > 0 ? `${head}; ${rest.join("; ")}.` : `${head}.`;
}
