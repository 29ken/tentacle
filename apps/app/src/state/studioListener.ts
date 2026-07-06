/**
 * Passive Studio listener — "Tentacle remembering the session", not judging it.
 *
 * While a studio session is open, usePitch feeds every clean voiced frame here
 * (the same place it marks the practice clock's playing signal — no second mic,
 * no extra battery). The listener accumulates on-device summaries only:
 *
 *   • intonation vs the chromatic grid at the player's A4 — count, mean
 *     absolute cents, within-10¢/25¢ shares, and 5-minute active-time buckets
 *     (the fatigue-curve evidence);
 *   • a bounded note-event stream ({midi, frames}) + note histogram — the raw
 *     material for future scale/excerpt/repetition analysis, captured now so
 *     rebuilt engines can mine it retroactively.
 *
 * No audio is ever stored or sent — only these derived numbers, attached to
 * the session's leave() post as a "studio_observation" analysis. The server
 * folds intonation at deliberately low weight (unscripted playing includes
 * deliberate distortion — slow practice, drills — and must nudge, not yank).
 *
 * Module singleton (no React): usePitch and the studio store both reach it
 * without knowing about each other. Coverage note: pitch flows only while a
 * pitch-consuming tool is open (tuner, scales, karaoke, bow control), which is
 * also — via the break clock — most of what counts as studio practice time;
 * lobby playing is seen by the RMS monitor but not pitch-analyzed yet.
 */

/** Keep at most this many note events (newest win) — bounds the payload. */
export const MAX_NOTE_EVENTS = 4000;
/** A note must last this many voiced frames to count (rejects glitches). */
const MIN_NOTE_FRAMES = 3;
/** Sessions with fewer voiced frames than this yield no observation at all. */
const MIN_FRAMES_TO_REPORT = 100;
/** Fatigue buckets: active-minutes resolution. */
const BUCKET_MINUTES = 5;

interface NoteEvent {
  p: number; // MIDI note number (nearest chromatic)
  n: number; // voiced frames the note lasted (duration proxy)
}

let active = false;
let a4Seen = 440;
let activeMs = 0;
// The app is emitting an audible reference tone (the tuner drone). Its own sound
// leaks into the mic and — being dead in tune — would be scored as flawless
// passive intonation, silently inflating the estimate. Gate the feed while it plays.
let referenceTone = false;

let frames = 0;
let sumAbsCents = 0;
let within10 = 0;
let within25 = 0;
const byBucket = new Map<number, { n: number; sumAbs: number }>();

let events: NoteEvent[] = [];
let truncated = false;
const histogram = new Map<number, number>();
let curNote: number | null = null;
let curFrames = 0;

function closeNote(): void {
  if (curNote !== null && curFrames >= MIN_NOTE_FRAMES) {
    events.push({ p: curNote, n: curFrames });
    histogram.set(curNote, (histogram.get(curNote) ?? 0) + 1);
    if (events.length > MAX_NOTE_EVENTS) {
      events = events.slice(-MAX_NOTE_EVENTS);
      truncated = true;
    }
  }
  curNote = null;
  curFrames = 0;
}

/** Start observing (a studio session opened). Clears everything. */
export function resetStudioListener(): void {
  active = true;
  activeMs = 0;
  frames = 0;
  sumAbsCents = 0;
  within10 = 0;
  within25 = 0;
  byBucket.clear();
  events = [];
  truncated = false;
  histogram.clear();
  curNote = null;
  curFrames = 0;
}

/** The studio store's accrual tick keeps our active-time clock in step. */
export function setStudioListenerActiveMs(ms: number): void {
  activeMs = ms;
}

/** Called by the tuner drone when it starts/stops emitting an audible tone, so
 *  the listener ignores frames that are really the app's own sound (see above). */
export function setStudioReferenceTone(on: boolean): void {
  referenceTone = on;
}

/**
 * One clean voiced frame from the pitch engine. Hot path: called ~dozens of
 * times per second while playing, so O(1) and allocation-free.
 */
export function feedStudioPitch(hz: number, a4: number): void {
  if (!active || referenceTone || !(hz > 0) || !(a4 > 0)) return;
  a4Seen = a4;
  const midiFloat = 69 + 12 * Math.log2(hz / a4);
  const nearest = Math.round(midiFloat);
  const absCents = Math.abs(midiFloat - nearest) * 100;

  frames++;
  sumAbsCents += absCents;
  if (absCents <= 10) within10++;
  if (absCents <= 25) within25++;

  const bucket = Math.floor(activeMs / (BUCKET_MINUTES * 60_000)) * BUCKET_MINUTES;
  const b = byBucket.get(bucket);
  if (b) {
    b.n++;
    b.sumAbs += absCents;
  } else {
    byBucket.set(bucket, { n: 1, sumAbs: absCents });
  }

  if (nearest !== curNote) {
    closeNote();
    curNote = nearest;
    curFrames = 1;
  } else {
    curFrames++;
  }
}

/**
 * Finish observing and hand over the summary (or null when there was not
 * enough playing to say anything). Deactivates the listener either way.
 */
export function takeStudioObservation(): unknown | null {
  active = false;
  closeNote();
  if (frames < MIN_FRAMES_TO_REPORT) return null;
  const round1 = (x: number) => Math.round(x * 10) / 10;
  const round3 = (x: number) => Math.round(x * 1000) / 1000;
  return {
    a4: a4Seen,
    intonation: {
      n: frames,
      mean_abs_cents: round1(sumAbsCents / frames),
      within_10c: round3(within10 / frames),
      within_25c: round3(within25 / frames),
      by_minute: [...byBucket.entries()]
        .sort(([a], [b]) => a - b)
        .map(([m, b]) => ({ m, n: b.n, mean_abs_cents: round1(b.sumAbs / b.n) })),
    },
    notes: events,
    truncated_notes: truncated,
    note_histogram: Object.fromEntries(histogram),
  };
}
