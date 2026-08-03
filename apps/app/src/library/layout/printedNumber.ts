/**
 * The measure number OSMD ENGRAVES above the bar — the number a musician reads off the page and
 * the one the page-turn editor must speak in.
 *
 * WHY THIS EXISTS. OSMD keeps two measure numbers per bar: an internal RUNNING counter
 * (`SourceMeasure.MeasureNumber`, 1 per source-measure, pickup = 0) and the file's own printed
 * number (`MeasureNumberXML`, the `<measure number="…">` attribute). They agree for most files
 * and diverge for critical editions with a pickup, split bars, or an offset numbering — a
 * Paganini caprice edition read one page as "m.27" while OSMD's running counter said 30. OSMD
 * ENGRAVES the printed one via `getPrintedMeasureNumber()`: with `EngravingRules.UseXMLMeasureNumbers`
 * (its default, which this app never overrides) that is `MeasureNumberXML` whenever the file names
 * it, else the running number. This mirrors exactly that rule so the number we DISPLAY (and inject
 * `<print new-page>` against, which already matches the XML `number` attribute) is the number on
 * the glass — while anchors and per-page slicing keep the unique RUNNING counter (printed numbers
 * are not unique: split bars repeat one number). One pure function so the graphical walk
 * (`snapshot.ts`) and the source walk (`scoreMeasures.ts`) cannot drift.
 */
export function printedMeasureNumber(running: number, xml: number | null | undefined): number {
  return typeof xml === "number" && Number.isInteger(xml) ? xml : running;
}

/**
 * The RUNNING measure number for a printed page-break number — the inverse the per-page reader
 * needs to turn a printed break (the editor's currency) back into the unique key its slice range
 * and `posOf` positional lookup speak.
 *
 * `running` and `printed` are the two per-measure lists in the SAME document order (index i is one
 * measure). A printed number can repeat (split bars), so "start the page at printed 27" resolves to
 * the FIRST bar carrying 27 — its running number — which is the page's true first bar. Returns
 * `undefined` when no measure prints that number (a break naming a bar that isn't there), leaving
 * the caller to drop it exactly as the printed-basis pipeline already drops such breaks.
 */
export function runningForPrinted(
  printed: number,
  running: readonly number[],
  printedList: readonly number[],
): number | undefined {
  const i = printedList.indexOf(printed);
  return i >= 0 ? running[i] : undefined;
}
