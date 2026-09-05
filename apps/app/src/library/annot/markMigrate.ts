/**
 * Re-anchor pixel marks to the MUSIC — the arithmetic behind the size-unlock ceremony.
 *
 * WHY THIS EXISTS: freehand ink on the frozen engraving is stored with a `pixel` anchor
 * (`splitStrokeToPixelInk`) because a fraction of a page that never reflows is exact. But that
 * exactness is also a cage: change the engraving size and the whole score re-lays-out, so every
 * page-fraction now points at whatever music happens to occupy that spot in the NEW layout —
 * which is why pixel ink LOCKS the size button. The unlock is this module: reconstruct each
 * pixel mark's host pixels against the layout it was drawn on (which is still current — this
 * runs BEFORE the size changes), then re-anchor it to the nearest measure as a `region` mark,
 * the representation that survives a re-layout approximately because it rides its measure.
 * "Your markings will move with the music but may shift slightly" is exactly this trade.
 *
 * THE CONVERSION, in full, because every factor is a place to be silently wrong:
 *   pixel anchor (page, fx, fy)   -> host px: pageOrigins[page] + (fx·pageW, fy·pageH)
 *   pixel ink point (rel fx, fy)  -> host px: anchor host px + (fx·pageW, fy·pageH)
 *   host px -> region anchor      : pointToAnchor(page-local px, "region") — dx,dy in staff spaces
 *   host px -> region ink point   : (p − resolved anchor host px) / staffSpacePx
 *   pixel ink width (pageW frac)  -> staff spaces: width·pageW / staffSpacePx
 *   pixel text size (pageH frac)  -> staff spaces: size·pageH / staffSpacePx
 * The scalar conversions mirror `drawMarks` exactly (`scaleX` = page WIDTH for a stroke width,
 * `scaleY` = page HEIGHT for a font size), so the migrated mark renders to the SAME pixels on
 * the current layout — the migration itself moves nothing; only the later re-layout does.
 *
 * WHY POINTS ARE NOT RE-SIMPLIFIED: the stored points already went through RDP when the stroke
 * was drawn (`PIXEL_INK_SIMPLIFY_TOLERANCE`, a comparable deviation budget to the staff-space
 * tolerance region ink uses), and the unit change is a pure linear map that cannot add samples.
 * Running `simplify` again would only shave fidelity from ink the user was promised would
 * "move, not change" — and it would break the index alignment of a fountain stroke's
 * `pressures` channel, which is aligned with `points` one-to-one.
 *
 * WHY A MARK CAN BE DROPPED, AND WHEN: a region anchor needs a measure within
 * `REGION_ATTACH_STAFF_SPACES` of some sample, and ink drawn entirely out in a margin has
 * none. There is no honest music-relative home for it — `anchors.ts` documents why "nearest
 * surviving measure" and "(0,0)" are both worse than nothing — so it is dropped and COUNTED,
 * and the caller tells the user. Every sample is tried before giving up, not just the first:
 * a bracket whose first point starts in the margin but whose body crosses the staff is a mark
 * the user can see touching the music, and dropping it on a technicality about sample order
 * would read as data loss.
 */
import type { LayoutSnapshot } from "./anchors.ts";
import { anchorToPoint, pointToAnchor, staffSpacePxAt } from "./anchors.ts";
import type { Anchor, Mark, MarkPt } from "./types.ts";
import type { RenderGeometry } from "../layout/markRender.ts";

/** What a migration did — `marks` is the full new list, non-pixel marks passed through. */
export interface MigrateResult {
  marks: Mark[];
  /** Pixel marks successfully re-anchored to a measure. */
  migrated: number;
  /** Pixel marks no measure could claim — removed, and the caller must say so. */
  dropped: number;
  /** The ids behind that count. The caller TOMBSTONES them (see `markDoc.removeMarks`):
   *  a mark that simply vanishes from the list is, to the other device's union, a mark
   *  this one is merely missing — and it is handed straight back on the next sync. */
  droppedIds: string[];
}

type PixelAnchor = Extract<Anchor, { kind: "pixel" }>;

/**
 * Re-anchor every pixel mark in `marks` to the music, against the layout they were drawn on.
 *
 * `snapshot` and `geometry` MUST describe the CURRENT frozen layout — the same pair the
 * overlay renders with (`ScoreViewHandle.getMigrationContext`) — because a pixel mark's only
 * meaning is "this fraction of the page as it stands now". Run this before the re-layout,
 * never after; afterwards the fractions point at different music and the migration would
 * faithfully pin the marks to the wrong bars.
 *
 * Non-pixel marks pass through UNTOUCHED (same object references — they already survive a
 * re-layout by construction, and copying them would defeat the history snapshots' structural
 * sharing). Ids, colors, tools, layers and draw times are preserved on migrated marks; only
 * the anchor, the point units, and the unit-bearing scalars (width/size) change — by exactly
 * the factor that keeps their rendered pixels identical on this layout. They also gain an
 * `editedAt`, because re-anchoring is an edit made under the mark's existing id: the other
 * device still holds the pixel-anchored version of the same id, and without an edit stamp
 * `markMerge.pickMark` sees two copies with the same `at` and can pick the un-migrated one —
 * the migration undoing itself, on both devices, days later.
 */
export function migratePixelMarks(
  marks: readonly Mark[],
  snapshot: LayoutSnapshot,
  geometry: RenderGeometry,
): MigrateResult {
  const out: Mark[] = [];
  const droppedIds: string[] = [];
  const now = Date.now();
  let migrated = 0;
  for (const m of marks) {
    if (m.anchor.kind !== "pixel") {
      out.push(m);
      continue;
    }
    const moved = migrateOne(m, m.anchor, snapshot, geometry);
    if (moved) {
      out.push({ ...moved, editedAt: now });
      migrated++;
    } else {
      droppedIds.push(m.id);
    }
  }
  return { marks: out, migrated, dropped: droppedIds.length, droppedIds };
}

/** One pixel mark -> its region-anchored twin, or null when no measure can claim it. */
function migrateOne(
  m: Mark,
  a: PixelAnchor,
  snapshot: LayoutSnapshot,
  g: RenderGeometry,
): Mark | null {
  const origin = g.pageOrigins[a.page];
  const { width: pageW, height: pageH } = g.pageSizePx;
  // A page this geometry never rendered, or a degenerate page box / scale, leaves the mark
  // with no reconstructable position — the same "no honest coordinate" rule anchors.ts
  // applies, so it drops rather than being planted somewhere invented.
  if (!origin || !(pageW > 0) || !(pageH > 0) || !(g.staffSpacePx > 0)) return null;

  // The anchor's own host pixels: fractions of the frozen page box, plus the page's origin.
  const ax = origin.x + a.x * pageW;
  const ay = origin.y + a.y * pageH;

  // Ink and tape carry a stroke; everything else is a single anchored point. Stroke samples
  // are RELATIVE fractions of the page box (per axis — x by width, y by height), so each is
  // reconstructed the same way the anchor was.
  const strokePts: readonly MarkPt[] | null =
    (m.kind === "ink" || m.kind === "tape") && Array.isArray(m.points) ? m.points : null;
  const hostPts: MarkPt[] = strokePts
    ? strokePts.map((q) => ({ x: ax + q.x * pageW, y: ay + q.y * pageH }))
    : [{ x: ax, y: ay }];

  // The first sample the music can claim becomes the new anchor. `pointToAnchor` wants
  // page-local pixels and searches only the named page — which is the pixel anchor's own
  // page, the one truth a pixel mark carries. Region, not note, for the same reason the
  // overlay's fallback uses region: ink spans notes, and the strongest anchor would pin a
  // whole stroke to whichever note happened to be nearest one sample.
  let anchor: Anchor | null = null;
  for (const p of hostPts) {
    anchor = pointToAnchor({ page: a.page, x: p.x - origin.x, y: p.y - origin.y }, snapshot, "region");
    if (anchor) break;
  }
  if (!anchor) return null;

  // Where that anchor RESOLVES is the origin every migrated point is stored against — the
  // exact mirror of the overlay's region-ink branch, so `place()`/`drawMarks` reproduce the
  // stroke without this module and the renderer having to agree on anything new.
  const resolved = anchorToPoint(anchor, snapshot);
  if (!resolved || resolved.unit !== "px") return null;
  const resolvedOrigin = g.pageOrigins[resolved.page];
  if (!resolvedOrigin) return null;
  const ox = resolvedOrigin.x + resolved.x;
  const oy = resolvedOrigin.y + resolved.y;
  // The staff space of the page the anchor RESOLVES onto — not the scalar. Everything stored below
  // is divided by this, and the renderer (`markRender.place`, `anchors.anchorToPoint`) multiplies it
  // back by `staffSpacePxAt(g, point.page)` for that same page; using the scalar here would mis-scale
  // every migrated mark on a page engraved at its own note size (the per-page reader). On the
  // single-engraving reader there is no per-page array, so this IS the scalar and nothing changes.
  const ss = staffSpacePxAt(g, resolved.page);
  if (!(ss > 0)) return null;

  // The kind test repeats the `strokePts` condition because TypeScript cannot narrow `m`
  // through a separate variable — a broken stroke (points not an array) fails `strokePts`
  // and falls through to the anchor-only path, where the renderer's own skip handles it.
  if (strokePts && (m.kind === "ink" || m.kind === "tape")) {
    // Host px -> staff spaces about the resolved anchor. One-to-one with the stored samples,
    // so a fountain stroke's `pressures` stay aligned without being touched.
    const points = hostPts.map((p) => ({ x: (p.x - ox) / ss, y: (p.y - oy) / ss }));
    // Width was a fraction of the page WIDTH (`drawMarks` scales a stroke width by scaleX);
    // in staff spaces it must multiply back to the identical widthPx.
    const width =
      Number.isFinite(m.width) && m.width > 0 ? (m.width * pageW) / ss : m.width;
    return { ...m, anchor, points, width };
  }
  if (m.kind === "text") {
    // A font size on a pixel anchor is a fraction of the page HEIGHT (`drawMarks` uses
    // scaleY) — the one deliberate asymmetry, converted with the matching factor.
    const size = Number.isFinite(m.size) && m.size > 0 ? (m.size * pageH) / ss : m.size;
    return { ...m, anchor, size };
  }
  // A stamp (no unit-bearing scalars — its glyph size is a staff-space constant), or a kind
  // from a newer build that `parseDoc` carried forward: re-anchor and preserve everything
  // else byte-for-byte. Leaving an unknown kind pixel-anchored instead would keep the size
  // locked forever with nothing visible to explain why.
  return { ...m, anchor };
}
