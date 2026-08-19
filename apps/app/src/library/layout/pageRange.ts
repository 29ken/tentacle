/**
 * How a SCREENFUL of pages is named in the reader chrome — "2–3" for an open book, "2" for a
 * single leaf. One module because both readers (the scan reader's screens, the score reader's
 * spread rows) print the same counter and must name a spread the same way.
 *
 * WHY A RANGE AT ALL: the counter has always reported a screen by its LEFT leaf, which reads as a
 * lie when two pages are on screen — the bar said "2 / 40" while pages 2 AND 3 were being read, so
 * the number never matched the page you were looking at on the right. The pairing arithmetic lives
 * in `screenPairing` (scans) and `spreadRows` (scores); this only turns the pair it produces into
 * the label, so a reader that shows one page keeps the bare number it always had.
 *
 * The separator is an EN DASH, matching the spread setting's own "1–2 · 3–4 · 5–6 …" preview.
 */

/**
 * Label a screen that runs from page `first` to page `last`, both 1-based and inclusive. A screen
 * holding one page (portrait, a lone cover, the odd last leaf of a spread) prints just its number —
 * "3–3" would be noise — and a backwards or degenerate pair falls back to the same, so a caller
 * that has not measured its layout yet can never print a reversed range.
 */
export const pageRangeLabel = (first: number, last: number): string => {
  const a = Math.max(1, Math.floor(first));
  const b = Math.floor(last);
  return b > a ? `${a}–${b}` : `${a}`;
};
