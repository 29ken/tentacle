/**
 * Snapping a scroll offset to a page boundary, so exactly ONE page shows after a rotation.
 *
 * WHY THIS EXISTS: rotating the iPad re-fits the frozen notation to the new viewport (a new
 * transform scale), but the SCROLL position carried over from the old orientation is now at an
 * arbitrary fraction of the new page height — so the viewport straddles a page seam, showing the
 * bottom of one page and the top of the next. That is the "two pages in portrait / clipped bottom
 * in landscape" the user still sees even when the fit SCALE is correct. After the fit settles the
 * reader re-homes the scroll to the nearest page top; this is that arithmetic, kept pure so the
 * off-by-one that would jump the reader a page away is pinned by a test rather than by spinning a
 * device.
 *
 * The page-height model of the first three functions is UNIFORM (page index x scaled page
 * height), which is exact only where the pages are stacked with nothing between them — the
 * INLINE surfaces. The immersive readers lay each page out in a SLOT one scrollport long
 * (`applySpreadStyles` writes the leftover as margins), so their real pitch is page height plus
 * a seam and a uniform stride lands short by (pitch - page height) x index: a third of a
 * viewport by page 8 on an 11" iPad, growing linearly, which is exactly the straddled seam the
 * snap exists to remove. Those readers measure their page origins out of the DOM, so the
 * measured pair at the bottom is theirs — same two-step (index before the re-fit, offset after),
 * over positions that are true whatever the arrangement.
 */

/**
 * Which page a scroll offset is showing.
 *
 * SPLIT OUT FROM THE SNAP ON PURPOSE. A rotation changes the scale, and therefore the page
 * height, at a different moment from the scroll offset — WebKit implements no scroll anchoring,
 * so `scrollTop` survives the resize as a RAW PIXEL VALUE from the old scale (merely clamped to
 * the new max). Reading the index and writing the snap are therefore two different measurements
 * taken against two different page heights, and the only correct order is: index BEFORE the
 * re-fit, offset AFTER it. Fusing them into one call (what `nearestPageTop` does) is only valid
 * when nothing has rescaled in between — see the note there.
 *
 * Returns 0 for a not-yet-measured page rather than dividing by zero.
 */
export function pageIndexAt(scrollTop: number, pageHeightPx: number): number {
  if (!(pageHeightPx > 0) || !Number.isFinite(scrollTop)) return 0;
  return Math.max(0, Math.round(scrollTop / pageHeightPx));
}

/**
 * The scroll offset that puts a given page's top at the top of the viewport.
 *
 * Clamped to `[0, (pageCount-1) * pageHeightPx]` so a snap can never scroll past the last page
 * or before the first — which is also what keeps a page index carried over from a TALLER
 * orientation (where more pages fit above the same offset) from flinging the reader off the end.
 */
export function pageTopFor(index: number, pageHeightPx: number, pageCount: number): number {
  if (!(pageHeightPx > 0) || pageCount <= 0 || !Number.isFinite(index)) return 0;
  const clamped = Math.min(Math.max(Math.round(index), 0), pageCount - 1);
  return clamped * pageHeightPx;
}

/**
 * The scroll offset that puts the nearest page's top at the top of the viewport.
 *
 * `scrollTop` and `pageHeightPx` must be in the SAME (scaled, on-screen) pixels — i.e. no re-fit
 * has happened between measuring the offset and computing the height. Where one HAS (a rotation),
 * use `pageIndexAt` before the re-fit and `pageTopFor` after it instead; passing an old-scale
 * offset here against a new-scale height silently lands the reader pages away.
 */
export function nearestPageTop(
  scrollTop: number,
  pageHeightPx: number,
  pageCount: number,
): number {
  // Degenerate inputs (a not-yet-measured page, an empty document): leave the offset alone rather
  // than divide by zero and fling the reader to 0.
  if (!(pageHeightPx > 0) || pageCount <= 0 || !Number.isFinite(scrollTop)) {
    return Number.isFinite(scrollTop) ? Math.max(0, scrollTop) : 0;
  }
  return pageTopFor(pageIndexAt(scrollTop, pageHeightPx), pageHeightPx, pageCount);
}

/**
 * Which MEASURED page a scroll offset is showing — `pageIndexAt` for an arrangement whose pages
 * are not a uniform stride apart.
 *
 * `origins` are the pages' positions along the turn axis in the layout's own (unscaled) px, in
 * document order; `view` is the transform scale they are drawn at, so `origin * view` is the
 * offset the scroller reports. Ties go to the EARLIER page, matching every other "which page is
 * this" in the readers. An empty list answers 0: there is no page to be on.
 */
export function measuredIndexAt(
  origins: readonly number[],
  offset: number,
  view: number,
): number {
  if (origins.length === 0 || !(view > 0) || !Number.isFinite(offset)) return 0;
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < origins.length; i++) {
    const o = origins[i];
    if (!Number.isFinite(o)) continue;
    const d = Math.abs(o * view - offset);
    if (d < bestD - 1e-6) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * The scroll offset that puts a MEASURED page at the top (or left) of the viewport —
 * `pageTopFor` for the same arrangements.
 *
 * `lead` is the slot's centering shift: the immersive readers split each slot's leftover space
 * around its page, so the stop is where the SLOT starts, not where the page does — the same
 * subtraction `scrollToPage` and the flick's stop list make, so a rotation can never land
 * somewhere a turn would not have.
 *
 * Returns null when there is nothing measured for that page, which means "stay put": an
 * invented offset is worse than the offset the reader already has.
 */
export function measuredTopFor(
  origins: readonly number[],
  index: number,
  view: number,
  lead = 0,
): number | null {
  if (origins.length === 0 || !(view > 0) || !Number.isFinite(index)) return null;
  const o = origins[Math.min(Math.max(Math.round(index), 0), origins.length - 1)];
  if (!Number.isFinite(o)) return null;
  return Math.max(0, o - (Number.isFinite(lead) ? lead : 0)) * view;
}
