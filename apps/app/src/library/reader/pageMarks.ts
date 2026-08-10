/**
 * Put a score reader's ANNOTATIONS on a cloned page, for the `book` turn's leaf.
 *
 * THE PROBLEM THIS SOLVES. `pageFlip` builds its scene from clones of page elements, so a page copy
 * carries exactly what that element contains. The scan reader portals each page's marks into a host
 * INSIDE its own wrapper, so its clones come with the markings already on them. The two score
 * readers cannot do that: a stroke is allowed to cross a page seam (`splitStrokeToPixelInk` exists
 * precisely to cut one up afterwards), so the drawing surface is ONE overlay spanning every page,
 * sitting beside the pages rather than inside them.
 *
 * The result was that grabbing a page made every marking on it vanish for the length of the turn and
 * reappear when it landed — the flip layer covers the reader, and the copies it was showing had no
 * marks on them. The music turned; the fingerings stayed behind.
 *
 * THE FIX is to clone that one overlay into the page copy, shifted so the page's own region lands on
 * the copy: the overlay spans the whole engraving in frozen pixels, so page `k`, whose top-left sits
 * at `origin`, is brought into place by offsetting the overlay by `-origin`. The copy is clipped to
 * itself so a neighbouring page's marks cannot spill onto this leaf.
 *
 * The marks inside the overlay are ALREADY clipped per page (`MarkOverlay` gives each page its own
 * `clipPath`), and the clone keeps those references. They resolve to the original overlay's own
 * `clipPath` elements — same ids, and the original comes first in the document — which carry
 * identical geometry, so the per-page clipping survives the clone.
 */

/** The class `MarkOverlay` puts on its `<svg>`, and the only thing this module needs to find it. */
const MARK_OVERLAY_SELECTOR = "svg.mark-overlay";

export function decoratePageWithMarks(
  /** The page clone `pageFlip` is about to place. Positioned by the caller afterwards. */
  copy: HTMLElement,
  /** Which page this clone is — its index into `pageOrigins`. Negative when it is not a page. */
  pageIndex: number,
  /** Every page's top-left in the engraving's own (frozen) pixels. */
  pageOrigins: readonly { x: number; y: number }[],
  /** The scaled layer the pages and the marks overlay share. */
  scaledLayer: HTMLElement | null,
): void {
  if (!scaledLayer || pageIndex < 0) return;
  const origin = pageOrigins[pageIndex];
  if (!origin) return; // a page that never measured: better bare than wrongly placed
  const overlay = scaledLayer.querySelector<SVGSVGElement>(MARK_OVERLAY_SELECTOR);
  if (!overlay) return; // nothing to draw — this piece has no annotation layer mounted
  const marks = overlay.cloneNode(true) as SVGSVGElement;
  // The clone is a picture, never a target: the layer above the reader takes no pointer events at
  // all, and a stray `touch-action` from the live overlay has no business on a leaf.
  Object.assign(marks.style, {
    position: "absolute",
    left: `${-origin.x}px`,
    top: `${-origin.y}px`,
    pointerEvents: "none",
    touchAction: "auto",
  });
  // Clip to the page. The overlay spans EVERY page, so without this the leaf would carry the
  // neighbouring pages' marks out over the reader grey as it turned.
  copy.style.overflow = "hidden";
  copy.appendChild(marks);
}
