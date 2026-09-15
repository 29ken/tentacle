import { isFullPage, type ExportPlanPage, type PageCrop } from "../annot/exportPdf.ts";
import { marksOnPage } from "../annot/markDoc.ts";
import { mergeDocs } from "../annot/markMerge.ts";
import type { InkMark, Mark, MarkDoc, MarkPt, TapeMark, TextMark } from "../annot/types.ts";

/**
 * The marks a composed COPY of a document opens with.
 *
 * WHY THIS EXISTS: "Save copy" in the organizer writes the plan's pages CLEAN — the copy is a
 * document in the Library, and a Library document's markings are marks you can keep editing,
 * not ink baked into the scan. But marks are keyed by (scoreId, page): the copy has a new
 * scoreId (it is a hash of new bytes) and its pages are the plan's — reordered, repeated,
 * dropped, cropped. Without this, the copy would open blank, and the organizer's tiles (which
 * show the marks) would have promised something the copy lacks.
 *
 * THE MAPPING, page by page of the PLAN: output page `k` came from source page `plan[k].src`,
 * so it inherits every pixel-anchored mark of that source page, re-anchored to `k`. A source
 * page used twice yields its marks twice, under distinct ids (`id@k`) — ids are the unit of
 * erase and merge, and the same id on two pages would erase both at once. A source page the
 * plan dropped takes its marks with it.
 *
 * A CROP MOVES THE FRAME the marks are measured in. Every pixel coordinate is a fraction of
 * the page (`exportPdf.ts`): an anchor of the whole page, an ink point of the whole page
 * relative to its anchor, a stroke width or text size of the page HEIGHT. On a page cropped
 * to `(x, y, w, h)` the same physical spot is `((fx - x) / w, (fy - y) / h)`, a relative
 * offset scales by `1/w`, `1/h`, and a height fraction by `1/h` — so the copy draws the mark
 * over the same notes at the same physical size. (A stamp is drawn at a fixed fraction of the
 * page height and so comes out `1/h` larger on the cropped copy; its anchor is exact.) A mark
 * with no point inside the crop is dropped: there is no honest place for it on the page, and
 * an unreachable mark off the edge would be a phantom the eraser cannot find.
 *
 * Marks anchored to engraved notation (`note`/`region`) never belong to a raster page and are
 * not copied. Tombstones are not carried: the copy's ids are all new, so nothing they name
 * could ever be resurrected into it.
 */
export function marksForCopy(doc: MarkDoc, plan: readonly ExportPlanPage[], toScoreId: string): MarkDoc {
  const marks: Mark[] = [];
  plan.forEach((p, k) => {
    // A page the plan asked for clean stays clean here too — the copy of a duplicate made
    // "without annotations" is a blank page of the same music, in the copy exactly as in
    // the exported PDF.
    if (p.marks === false) return;
    const crop = p.crop && !isFullPage(p.crop) ? p.crop : undefined;
    // `marksOnPage` is 0-based (it matches `Anchor.page`); the plan's `src` is 1-based.
    for (const m of marksOnPage(doc, p.src - 1)) {
      const moved = placeMark(m, k, crop);
      if (moved) marks.push(moved);
    }
  });
  return { scoreId: toScoreId, marks, rev: 1 };
}

/**
 * The marks a copy opens with when that copy ALREADY EXISTS in the Library.
 *
 * The composed PDF is deterministic — no date, no producer, no /ID — so the same
 * arrangement saved twice from the same original hashes to the same document. The second
 * save used to write `marksForCopy`'s fresh document straight over the first copy's, and
 * everything drawn on that copy since (a lesson's bowings and fingerings) went with it,
 * for good when nothing had synced. A copy that exists keeps what it has; the marks the
 * new save would have given it are folded in, the same union every other reconciliation
 * in the app uses, so nothing on either side is chosen over the other.
 */
export function marksForExistingCopy(existing: MarkDoc, copied: MarkDoc): MarkDoc {
  return mergeDocs(existing, copied);
}

/** One mark re-anchored to output page `page`, re-framed by `crop`; null if it falls off it. */
function placeMark(m: Mark, page: number, crop: PageCrop | undefined): Mark | null {
  const a = m.anchor;
  if (a.kind !== "pixel") return null;
  if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) return null;
  const id = `${m.id}@${page}`;
  if (!crop) return { ...m, id, anchor: { ...a, page } } as Mark;

  const inside = (fx: number, fy: number): boolean =>
    fx >= crop.x && fx <= crop.x + crop.w && fy >= crop.y && fy <= crop.y + crop.h;
  const anchor = { kind: "pixel" as const, page, x: (a.x - crop.x) / crop.w, y: (a.y - crop.y) / crop.h };

  if (m.kind === "ink" || m.kind === "tape") {
    // The stroke is inside if ANY sample is — a bracket that starts in the trimmed margin but
    // crosses the staff is a mark the user can see touching the music.
    const touches =
      inside(a.x, a.y) || m.points.some((p) => inside(a.x + p.x, a.y + p.y));
    if (!touches) return null;
    const points: MarkPt[] = m.points.map((p) => ({ x: p.x / crop.w, y: p.y / crop.h }));
    const width = m.width / crop.h;
    return { ...(m as InkMark | TapeMark), id, anchor, points, width } as Mark;
  }
  if (!inside(a.x, a.y)) return null;
  if (m.kind === "text") return { ...(m as TextMark), id, anchor, size: m.size / crop.h };
  return { ...m, id, anchor } as Mark;
}
