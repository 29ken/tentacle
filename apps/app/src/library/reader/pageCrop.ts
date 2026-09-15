/**
 * The crop model — what a page plan says about each page it shows.
 *
 * These used to live in `annot/exportPdf.ts`, whose flattener consumes them, and they still
 * belong to it conceptually. They are here because a plan is read long before anything is
 * exported: the Library's bulk actions and the sign-out purge ask `pagePlan.ts` about a scan's
 * arrangement from the boot entry, and one static edge to the flattener for a three-line
 * predicate put the whole rasterise-and-encode pipeline in the entry chunk of every launch
 * (see `entryGraph.test.ts`). `exportPdf.ts` re-exports everything here, so its consumers
 * see one module as before.
 */

/**
 * A crop, as fractions 0..1 of the page it applies to — `x`/`y` the top-left corner, `w`/`h`
 * the kept extent. Fractions rather than pixels for the same reason pixel anchors are: the
 * same rectangle then means the same thing at thumbnail, screen and export resolution.
 */
export interface PageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * One page of a composed document: a SOURCE page of the original (1-BASED, as pdf.js numbers
 * them), optionally cropped. A list of these is the whole plan for an output file — its order
 * is the output order, a source page may appear twice (a duplicate) or not at all (deleted).
 * This is the organizer's currency, and `exportAnnotatedPdf` consumes it directly.
 */
export interface ExportPlanPage {
  src: number;
  crop?: PageCrop;
  /**
   * Whether THIS page gets its marks. Defaults to true; `false` writes the page clean even
   * when the export as a whole is including annotations.
   *
   * It exists for the duplicate. "Duplicate this page" means one of two different things —
   * a second copy of the page as it stands, markings and all, or a fresh clean copy of the
   * same music to try a different fingering on — and only the player knows which. The
   * choice has to live on the PAGE rather than on the export, because the two copies sit in
   * the same file: one carries the ink, the other does not. Every consumer of a plan honours
   * it, so the organizer's tile, the exported PDF and a saved copy's marks all agree.
   */
  marks?: boolean;
}

/**
 * Whether a crop keeps the whole page (to within a thousandth — a handle nudged and put back
 * is not a crop). Such a crop is dropped from a plan so the page is emitted exactly as it is.
 */
export function isFullPage(c: PageCrop | undefined): boolean {
  return !c || (c.x < 0.001 && c.y < 0.001 && c.w > 0.999 && c.h > 0.999);
}
