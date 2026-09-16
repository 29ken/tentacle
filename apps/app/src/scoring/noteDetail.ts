/**
 * Plain-language formatting for a single graded note's stats — the strings shown
 * when you tap a note on the annotated sheet (intonation, timing, detector
 * confidence, and how you approached the pitch). Pure + framework-free so it can be
 * unit-tested and reused by the popup and the per-note list alike.
 */

import type { NoteGrade, NoteResult } from "../api/client.ts";
// TIMING_TOL_MS mirrors the server's TIMING_GOOD_MS (scoring.py); keep them in step so
// the popup's "On the beat" wording matches the grade's timing tolerance.
import { TIMING_TOL_MS } from "./annotate.ts";

// Mirrors the server's GREEN_CENTS: within this, intonation reads as "in tune".
const IN_TUNE_CENTS = 15;

/** Human phrasing for each intonation-gesture label the server can emit. */
export const GESTURE_LABELS: Record<string, string> = {
  scoop_up: "Scooped up into the note",
  scoop_down: "Slid down into / off the note",
  land_flat_then_correct: "Landed flat, then corrected up",
  land_sharp_then_correct: "Landed sharp, then corrected down",
  steady: "Landed cleanly",
};

/** Intonation: the signed cents value + a one-word verdict, or null if undetected. */
export function describeCents(n: NoteResult): { value: string; word: string } | null {
  if (n.detected_hz == null || n.cents_off == null) return null;
  const c = Math.round(n.cents_off);
  const value = `${c > 0 ? "+" : ""}${c}¢`;
  const word = Math.abs(c) <= IN_TUNE_CENTS ? "in tune" : c > 0 ? "sharp" : "flat";
  return { value, word };
}

/** Timing: "On the beat" / "32 ms late" / "18 ms early", or null if not measured.
 *  Sign matches the engine: + = late (dragging), − = early (rushed). */
export function describeTiming(n: NoteResult): string | null {
  const t = n.timing_ms_off;
  if (t == null) return null;
  if (Math.abs(t) <= TIMING_TOL_MS) return "On the beat";
  const ms = Math.round(Math.abs(t));
  return t > 0 ? `${ms} ms late` : `${ms} ms early`;
}

/** Detector confidence (frame-to-frame pitch agreement) as a percentage string
 *  ("92%"), or null if absent. The popup only calls this when the server reports the
 *  value is calibrated — older servers sent a loudness proxy here. */
export function describeConfidence(n: NoteResult): string | null {
  const c = n.confidence;
  if (c == null) return null;
  return `${Math.round(Math.max(0, Math.min(1, c)) * 100)}%`;
}

/** How the player approached the pitch ("Scooped up into the note (≈30¢)"), or null
 *  for a steady note / when the server didn't classify it. */
export function describeGesture(n: NoteResult): string | null {
  const g = n.metrics?.intonation_gesture;
  if (!g || g === "steady") return null;
  const base = GESTURE_LABELS[g] ?? humanizeKey(g);
  const cents = n.metrics?.gesture_magnitude_cents;
  return cents != null && Math.abs(cents) >= 1 ? `${base} (≈${Math.round(Math.abs(cents))}¢)` : base;
}

/** Fallback for an unknown gesture key: "some_key" → "Some key". */
function humanizeKey(k: string): string {
  const s = k.replace(/_/g, " ");
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * What a screen reader says for a graded note's popup: "A4 — in tune".
 *
 * One whole template per grade, never the colour word on its own. The dictionaries
 * carry "green" as the TAIL of the status line "{n}/{total} green" — "12/20 が緑",
 * "vertes", "зелёных", "绿色音符" — a fragment whose grammar belongs to that sentence,
 * and reusing it here announced "A4 — が緑" to a Japanese VoiceOver user and "A4 —
 * зелёных" to a Russian one. A template of its own gives each locale a complete
 * phrase to translate, and the fragment stays where it belongs.
 *
 * `tf` is passed in rather than imported so this stays a pure function of its inputs
 * and the popup can hand it the hook-bound translator it already has.
 */
export function spokenNoteLabel(
  tf: (template: string, params: Record<string, string | number>) => string,
  note: string,
  grade: NoteGrade,
): string {
  switch (grade) {
    case "green":
      return tf("{note} — in tune", { note });
    case "yellow":
      return tf("{note} — close", { note });
    case "red":
      return tf("{note} — off", { note });
    case "missing":
      return tf("{note} — not detected", { note });
  }
}
