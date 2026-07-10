/**
 * Light parse of a practice-checklist line into structured hints so the homework
 * UI can surface a tempo / measures badge — e.g. "Practise mm. 12–16 legato at
 * 60 BPM" → { bpm: 60, measures: "12–16" }.
 *
 * This is the seed of "executable homework": once a line carries a tempo and a
 * bar range, the next step is deep-linking it straight into the grader (loop
 * those bars at that BPM, auto-check when the engine verifies clean reps). For
 * now it powers the badges; the deep-link is the documented follow-up.
 */
export interface HomeworkHint {
  bpm?: number;
  measures?: string; // "12–16" or "12"
}

export function parseHomework(text: string): HomeworkHint {
  const hint: HomeworkHint = {};

  const bpm = text.match(/(\d{2,3})\s*(?:bpm|beats?\s*per\s*minute)\b/i);
  if (bpm) {
    const n = Number(bpm[1]);
    if (n >= 20 && n <= 300) hint.bpm = n;
  }

  // mm. 12-16 / measures 12 to 16 / bars 12–16
  const range = text.match(/\b(?:mm?\.?|measures?|bars?)\s*(\d+)\s*(?:[-–—]|to)\s*(\d+)/i);
  if (range) {
    hint.measures = `${range[1]}–${range[2]}`;
  } else {
    const single = text.match(/\b(?:mm?\.?|measure|bar)\s*(\d+)\b/i);
    if (single) hint.measures = single[1];
  }

  return hint;
}
