/**
 * How a page of the PDF reader is FRAMED against the reader's grey — the hairline that says where
 * the paper ends, and the shadow that lifts it off the background.
 *
 * THE RULE THIS MODULE EXISTS FOR: a two-page spread is ONE SHEET OF PAPER, the way an open book
 * is. The two leaves meet at the gutter with nothing between them — no breathing room, no hairline,
 * no shadow spilling across — so the eye reads a bound book rather than two pages parked side by
 * side. Each leaf is therefore framed on THREE sides, and the frame's arithmetic has to guarantee
 * that nothing it draws crosses the inner edge.
 *
 * WHY THE SHADOW NEEDS ARITHMETIC AND NOT JUST AN OFFSET. `box-shadow` blurs in every direction, so
 * a shadow merely nudged outward still bleeds half its blur radius back over the gutter — and it is
 * the RIGHT leaf's bleed that shows, because the later sibling paints on top of the one before it.
 * That lands a soft dark band down the middle of exactly one of the two pages. The negative SPREAD
 * below is the fix: it shrinks the shadow's rectangle before the offset moves it, so the visible
 * extent past an edge is `spread + offset + blur / 2` and the inner edge can be driven NEGATIVE —
 * the shadow stops short of the gutter instead of merely reaching it. With spread −7, offset 5 and
 * blur 14 the inner side computes to `-7 - 5 + 7 = -5`px, five pixels of clearance, while the outer
 * side still gets `-7 + 5 + 7 = 5`px of lift.
 *
 * THE CLEARANCE IS NOT PEDANTRY. `blur / 2` is the SPEC's extent; WebKit approximates the Gaussian
 * with three box blurs whose support runs wider than that, so a shadow tuned to land exactly on the
 * edge still smudges a couple of pixels past it — visible on a screenshot zoom of the join as a
 * one-sided grey wash on the left leaf, since the right leaf paints after it. The margin absorbs
 * the approximation.
 *
 * A page STANDING ALONE (every page in portrait, the lone cover, the odd last page of a spread)
 * keeps the full four-sided frame: there is no gutter to protect, and it is the boundary a zoomed
 * page-turn is read from.
 */

/** Breathing room around a screenful of pages. Never BETWEEN the leaves of a spread — see above. */
export const PAGE_MARGIN = 8;

/** The hairline that marks the paper's edge against the reader grey. */
const EDGE = "rgba(0,0,0,.28)";
/** The shadow that lifts the paper off it. */
const LIFT = "rgba(0,0,0,.5)";

/**
 * Width one page may occupy, once the margins are taken off.
 *
 * The leaves of a spread ABUT, so only the two outer margins come off the host — not one per page.
 * A page is fitted INSIDE this slot preserving its aspect, so nothing is ever cropped or stretched;
 * pages that come out narrower than their slot still meet at the gutter, because the spread is
 * centred as a unit rather than each page in its own half.
 */
export const pageSlotWidth = (hostW: number, perScreen: number, margin = PAGE_MARGIN): number =>
  Math.max(1, (hostW - margin * 2) / Math.max(1, Math.floor(perScreen) || 1));

/** Height one page may occupy: the host less the margin above and below. */
export const pageSlotHeight = (hostH: number, margin = PAGE_MARGIN): number =>
  Math.max(1, hostH - margin * 2);

/**
 * The `box-shadow` for a page on the given side of the gutter.
 *
 * The three-sided cases are built from single-edge hairlines rather than a ring, because a ring has
 * no way to leave one side out. Each is the page's own rectangle displaced by a pixel: the paper
 * covers all of it but the 1px that sticks out, which is the line.
 */
export const pageEdgeShadow = (side: "left" | "right" | "alone"): string => {
  if (side === "alone") return `0 0 0 1px ${EDGE}, 0 3px 12px ${LIFT}`;
  // Outward is left for the left leaf, right for the right one; the gutter side gets nothing.
  const out = side === "left" ? -1 : 1;
  return [
    `${out}px 0 0 0 ${EDGE}`,
    `0 -1px 0 0 ${EDGE}`,
    `0 1px 0 0 ${EDGE}`,
    `${out * 5}px 4px 14px -7px ${LIFT}`,
  ].join(", ");
};
