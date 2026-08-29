import { isFullPage, type ExportPlanPage, type PageCrop } from "../annot/exportPdf.ts";

/**
 * A scan's PAGE PLAN: how the file on disk is shown, without changing the file.
 *
 * WHY A PLAN AND NOT NEW BYTES. Reordering, duplicating and deleting pages of a scan is the
 * one thing the organizer could not do to the sheet you are actually reading — it could only
 * produce a new file. Rewriting the scan in place was the obvious alternative and it is the
 * expensive one: a scan's id IS the SHA-256 of its bytes (`useImports`), and that id is the
 * join key for the marks, the practice takes and their audio, the disk page cache, the board
 * cover, the shelf entry, its folder, and the copy already uploaded to the account. New pages
 * mean a new id, so all of those must be migrated and the file re-uploaded, and a migration
 * that is half-right silently loses a lesson's markings.
 *
 * A plan changes none of that. The bytes, the id and every store keyed to it stay exactly as
 * they were; what changes is a few hundred bytes of "show page 7 first, drop page 3". It is
 * reversible — throw the plan away and the scan is back as scanned — which a rewrite never is.
 *
 * DISPLAY PAGES vs SOURCE PAGES. `pages[i]` describes the i-th page the reader shows, and its
 * `src` is the page of the FILE it comes from (1-based, as pdf.js numbers them). Everything
 * outside this module keeps thinking in display pages — the scroll, the filmstrip, bookmarks,
 * the page counter — and only the handful of places that actually ask pdf.js for a page
 * translate. **Marks stay keyed to SOURCE pages**: the ink was drawn on a page of the scan,
 * and that stays true however the pages are arranged, so an arrangement can never move,
 * duplicate or destroy a marking.
 *
 * It is the same shape the organizer already hands the exporter (`ExportPlanPage`), so an
 * arrangement can be applied to the sheet, exported, or saved as a copy with no translation.
 */
export type PlanPage = ExportPlanPage;

/** The plan for one scan, with when it was applied — the stamp a later per-entry sync needs. */
export interface PagePlan {
  pages: PlanPage[];
  at: number;
}

/** The plan that shows a `count`-page file exactly as it is. */
export const identityPlan = (count: number): PlanPage[] =>
  Array.from({ length: count }, (_, i) => ({ src: i + 1 }));

/** Whether `pages` shows the file as it is — every page, in order, whole, with its marks. */
export function isIdentityPlan(pages: readonly PlanPage[], sourceCount: number): boolean {
  return (
    pages.length === sourceCount &&
    pages.every((p, i) => p.src === i + 1 && isFullPage(p.crop) && p.marks !== false)
  );
}

/**
 * A crop within a crop, in the OUTER page's coordinates.
 *
 * Applying an arrangement to an already-arranged sheet composes the two, and a page that was
 * cropped and is then cropped again must end up with one rectangle against the original page —
 * otherwise the second crop would be read as a fraction of the whole page and cut the wrong
 * music. The inner rectangle is a fraction of what the outer one kept, so it scales into it.
 */
export function composeCrop(outer: PageCrop | undefined, inner: PageCrop | undefined): PageCrop | undefined {
  if (isFullPage(outer)) return isFullPage(inner) ? undefined : inner;
  const o = outer as PageCrop;
  if (isFullPage(inner)) return o;
  const i = inner as PageCrop;
  return { x: o.x + i.x * o.w, y: o.y + i.y * o.h, w: o.w * i.w, h: o.h * i.h };
}

/**
 * Apply `onTop` — a plan written against what is currently SHOWN — to `base`, the plan that
 * decides what is currently shown, giving one plan against the original file.
 *
 * This is what makes an arrangement composable: the organizer always works in display pages
 * (it is a gallery of what you see), so applying its answer to a sheet that is already
 * arranged has to resolve through the sheet's own plan rather than treating "page 2" as page 2
 * of the file. An entry naming a display page that does not exist is dropped rather than
 * throwing: a plan is a view, and the honest response to a stale view is to show what is left.
 * `marks: false` is sticky — a page that was duplicated clean stays clean when it is moved.
 */
export function composePlans(base: readonly PlanPage[], onTop: readonly PlanPage[]): PlanPage[] {
  const out: PlanPage[] = [];
  for (const p of onTop) {
    const under = base[p.src - 1];
    if (!under) continue;
    const next: PlanPage = { src: under.src };
    const crop = composeCrop(under.crop, p.crop);
    if (crop) next.crop = crop;
    if (under.marks === false || p.marks === false) next.marks = false;
    out.push(next);
  }
  return out;
}

/**
 * A short, stable signature of a plan — part of the reader's page-cache key.
 *
 * The cache banks a JPEG of each rendered page under (document, layout, page). Display page 3
 * is different pixels before and after a re-arrangement, so the arrangement has to be part of
 * that key or the reader restores the OLD page 3 from disk and the sheet is quietly wrong.
 * Re-rendering after a re-arrangement is the correct cost; showing stale pixels is not.
 */
export function planSignature(pages: readonly PlanPage[]): string {
  let h = 0x811c9dc5;
  const put = (s: string): void => {
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  };
  for (const p of pages) {
    put(`${p.src}`);
    if (p.crop) put(`c${p.crop.x.toFixed(4)},${p.crop.y.toFixed(4)},${p.crop.w.toFixed(4)},${p.crop.h.toFixed(4)}`);
    if (p.marks === false) put("n");
    put("|");
  }
  return `${pages.length}-${(h >>> 0).toString(36)}`;
}

/**
 * Carry bookmarks across a re-arrangement.
 *
 * A bookmark is a DISPLAY page number, so re-arranging the sheet would otherwise leave every
 * bookmark pointing at whatever music now happens to sit at that position — silently, and
 * discovered in a lesson. Each one is resolved to the page of the FILE it was on and looked
 * up again in the new arrangement; a bookmark on a page that was deleted is dropped, because
 * there is nowhere honest to put it. Both lists are 1-based display pages, and the result is
 * sorted and deduplicated (two bookmarked pages can become one after a delete).
 */
export function remapBookmarks(
  before: readonly PlanPage[],
  after: readonly PlanPage[],
  bookmarks: readonly number[],
): number[] {
  const firstShowing = new Map<number, number>();
  after.forEach((p, i) => {
    if (!firstShowing.has(p.src)) firstShowing.set(p.src, i + 1);
  });
  const out = new Set<number>();
  for (const b of bookmarks) {
    const was = before[b - 1];
    if (!was) continue;
    const now = firstShowing.get(was.src);
    if (now) out.add(now);
  }
  return [...out].sort((a, b) => a - b);
}

// --- rendering a cropped page ------------------------------------------------

/** The kept part of a page, in the page's own units. */
export const keptSize = (baseW: number, baseH: number, crop: PageCrop | undefined): { w: number; h: number } => ({
  w: baseW * (crop?.w ?? 1),
  h: baseH * (crop?.h ?? 1),
});

/**
 * The scale to rasterise a (possibly cropped) page at so its KEPT width lands on `targetPx`
 * device pixels, backed off if that would exceed the platform's canvas budget.
 *
 * The crop has to be in the scale, not just in the canvas box: fitting the WHOLE page to the
 * slot and then cutting a third of it out would render that third at a third of the
 * resolution the reader asked for — a page that goes soft exactly because it was trimmed.
 */
export function cropFitScale(
  baseW: number,
  baseH: number,
  crop: PageCrop | undefined,
  targetPx: number,
  maxPx: number,
): number {
  const { w, h } = keptSize(baseW, baseH, crop);
  if (!(w > 0) || !(h > 0) || !(targetPx > 0)) return 1;
  let scale = targetPx / w;
  const px = w * scale * (h * scale);
  if (px > maxPx) scale *= Math.sqrt(maxPx / px);
  return scale;
}

/**
 * The canvas box and pdf.js viewport OFFSETS that draw only the kept part of a page.
 *
 * pdf.js has no "render this rectangle": it renders the whole page through a viewport, so the
 * cut is made by translating the page up and to the left by the crop's origin and giving the
 * canvas only the kept size — everything outside simply falls off the surface. Offsets are in
 * OUTPUT pixels (they are added after the scale), which is the thing to get wrong here.
 */
export function cropRenderBox(
  baseW: number,
  baseH: number,
  crop: PageCrop | undefined,
  scale: number,
): { offsetX: number; offsetY: number; width: number; height: number } {
  const { w, h } = keptSize(baseW, baseH, crop);
  return {
    offsetX: crop ? -crop.x * baseW * scale : 0,
    offsetY: crop ? -crop.y * baseH * scale : 0,
    width: Math.max(1, Math.ceil(w * scale)),
    height: Math.max(1, Math.ceil(h * scale)),
  };
}

// --- persistence -------------------------------------------------------------
// Device-local, like bookmarks and for the same reason: an arrangement is how this player
// reads this file. It carries an `at` stamp so a later shelf slice can merge it per document
// (last writer wins) without a migration.

export const planKey = (scoreId: string): string => `tentacle.pageplan.${scoreId}`;

/** Parse a stored plan. Anything malformed reads as "no plan" — the scan as it was scanned,
 *  which is always a correct thing to show. */
export function parsePlan(raw: string | null | undefined): PagePlan | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { pages?: unknown; at?: unknown };
    if (!Array.isArray(v.pages) || v.pages.length === 0) return null;
    const pages: PlanPage[] = [];
    for (const item of v.pages) {
      const p = item as { src?: unknown; crop?: unknown; marks?: unknown };
      if (typeof p.src !== "number" || !Number.isInteger(p.src) || p.src < 1) return null;
      const next: PlanPage = { src: p.src };
      const c = p.crop as PageCrop | undefined;
      if (
        c &&
        [c.x, c.y, c.w, c.h].every((n) => typeof n === "number" && Number.isFinite(n)) &&
        !isFullPage(c)
      ) {
        next.crop = { x: c.x, y: c.y, w: c.w, h: c.h };
      }
      if (p.marks === false) next.marks = false;
      pages.push(next);
    }
    return { pages, at: typeof v.at === "number" ? v.at : 0 };
  } catch {
    return null;
  }
}

/**
 * The stored arrangement for `scoreId`, WITHOUT checking it against the file.
 *
 * For callers that have not opened the PDF yet and only need to know whether this scan is
 * arranged at all — the Library's share, deciding between handing over the file as it is and
 * composing the arrangement. Anything that will actually render pages wants `planFor`, which
 * refuses a plan the file cannot honour.
 */
export function storedPlanPages(scoreId: string): PlanPage[] | null {
  return parsePlan(readLocal(planKey(scoreId)))?.pages ?? null;
}

/**
 * The plan to show `scoreId` with, checked against the file it is for.
 *
 * `sourceCount` is how many pages the file actually has: a plan naming a page beyond it cannot
 * be honoured (the file was replaced, or the plan predates a bug fix) and is dropped whole
 * rather than in part — a plan missing its middle is a document nobody asked for.
 */
export function planFor(scoreId: string, sourceCount: number): PlanPage[] | null {
  const plan = parsePlan(readLocal(planKey(scoreId)));
  if (!plan) return null;
  if (plan.pages.some((p) => p.src > sourceCount)) return null;
  return isIdentityPlan(plan.pages, sourceCount) ? null : plan.pages;
}

/** Store an arrangement — or clear it when it shows the file exactly as it is. */
export function savePlan(scoreId: string, pages: readonly PlanPage[], sourceCount: number): void {
  if (isIdentityPlan(pages, sourceCount)) {
    clearPlan(scoreId);
    return;
  }
  writeLocal(planKey(scoreId), JSON.stringify({ pages: [...pages], at: Date.now() } satisfies PagePlan));
}

/**
 * Carry an arrangement onto a copy of the scan.
 *
 * A duplicate of a re-arranged sheet has to open the way the sheet does — the copy is of what
 * the player has, not of what the scanner produced. The bytes are identical, so the same plan
 * resolves against them unchanged. Silent when there is nothing to carry.
 */
export function copyPlan(fromId: string, toId: string): void {
  const raw = readLocal(planKey(fromId));
  if (raw && parsePlan(raw)) writeLocal(planKey(toId), raw);
}

export function clearPlan(scoreId: string): void {
  try {
    localStorage.removeItem(planKey(scoreId));
  } catch {
    /* storage unavailable — nothing was stored either */
  }
}

function readLocal(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeLocal(key: string, raw: string): void {
  try {
    localStorage.setItem(key, raw);
  } catch {
    /* quota / private mode — the sheet still reads, just unarranged next time */
  }
}
