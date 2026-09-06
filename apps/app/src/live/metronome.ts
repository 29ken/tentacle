/**
 * Metronome accent logic for live play-along.
 *
 * Kept in its own module (no React/AudioContext imports) so the downbeat rule is
 * unit-testable in isolation. `useLiveScore` schedules one click per beat and asks
 * this which clicks are bar downbeats, so beat one is accented to mark each bar,
 * and which click is currently sounding (`clickIndex`).
 */

/**
 * Which click is sounding `heardBeats` into the piece (negative during the count-in),
 * counted from the top of the count-in. Clicks sit one beat apart starting at click 0,
 * so with a whole-beat count-in this is just the piece beat shifted along — but a
 * fractional pickup makes the count-in fractional (3.5 beats in 4/4 after an eighth-note
 * pickup) and the clicks then land on the piece's HALF beats. Flooring the sum keeps the
 * index a whole click; flooring the piece beat first and adding the count-in published a
 * fractional "click", which lit no metronome dot and accented no downbeat for the whole
 * take. Identical to the old arithmetic whenever the count-in is a whole number.
 */
export function clickIndex(heardBeats: number, countIn: number): number {
  return Math.max(0, Math.floor(heardBeats + countIn));
}

/**
 * Is metronome click `b` a bar downbeat (beat one)?
 *
 * Clicks run from the start of the count-in: clicks `0..countIn-1` are the
 * count-in and click `countIn` is the top of the piece. We accent each bar's
 * first beat — `pickupBeats` after the top, then every `beatsPerMeasure` — plus
 * the very first count-in click, so the listener hears a clear "1".
 */
export function isDownbeat(
  b: number,
  countIn: number,
  beatsPerMeasure: number,
  pickupBeats: number,
): boolean {
  const pieceBeat = b - countIn;
  if (pieceBeat < 0) return b === 0; // mark the "1" that starts the count-in
  if (beatsPerMeasure <= 0) return false;
  const rel = pieceBeat - pickupBeats;
  if (rel < -1e-6) return false; // still inside the pickup — no downbeat yet
  const m = ((rel % beatsPerMeasure) + beatsPerMeasure) % beatsPerMeasure;
  return m < 1e-6 || Math.abs(m - beatsPerMeasure) < 1e-6;
}
