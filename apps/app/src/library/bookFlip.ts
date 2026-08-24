/**
 * The geometry of a REAL page turn — the arithmetic behind the reader's `book` animation.
 *
 * WHY THIS EXISTS. The first `book` animation was a blank cream panel covering the whole viewport
 * that rotated 108° and faded out while the scroll jumped instantly underneath. It read as a white
 * FLASH, not as a page turning, because nothing about it was a page: it carried no music, it was
 * not the size of a leaf, it was not hinged on a spine, and it played AFTER the turn had already
 * happened. What a reader expects here is what Heyzine, Newzik and every other sheet-music reader
 * do — the sheet you are on lifts off the spine, swings over, and the next one is underneath it.
 *
 * Getting that right is mostly a question of WHICH RECTANGLE turns, WHERE ITS HINGE IS, and WHAT
 * IS PAINTED ON EACH OF ITS TWO FACES, and those answers differ per layout:
 *
 *   - ONE PAGE PER SCREEN. The leaf is the whole page. Turning forward, the page you are leaving is
 *     the leaf: it is hinged on its spine edge and swings away, revealing the next page beneath.
 *     Turning back, the page you are going TO is the leaf: it starts flipped over behind the spine
 *     and swings in on top of the page you are leaving. Either way the reverse of the leaf is bare
 *     paper, because in a one-up reader the back of a sheet is not a page you ever show.
 *
 *   - TWO PAGES PER SCREEN (a spread — the iPad-on-a-music-stand case). This is a real book, so the
 *     turn is a real leaf: hinged at the SPINE BETWEEN the two pages, front face the page it is
 *     lying on now, back face the page it will be lying on when it lands. Going 1|2 → 3|4, page 2
 *     lifts off the right half, turns over, and comes down on the left half as page 3 — with page 4
 *     revealed underneath it as it goes. Going back, the left leaf lifts instead and lands on the
 *     right. That is the animation people picture when they say "page flip".
 *
 *     AT EITHER END OF THE BOOK one of the two halves is missing — a lone cover, an odd last page —
 *     and the screen centres the single page it has. The fold is therefore in a different place on
 *     the two screens a turn joins, and the turn is what carries it between them: the leaf is still
 *     ONE page hinged on the fold (you can only ever turn one leaf), and the book SLIDES sideways
 *     as it goes, the way a real one opens out from its cover and closes back onto its last page.
 *     See `spineOfSlot` and `bookSlide`. Turning a whole open book by its outer corner, or showing
 *     the two pages behind a cover the instant it is touched, is what that replaced.
 *
 * At progress 0 the scene is pixel-identical to what the reader shows now, and at progress 1 it is
 * pixel-identical to the destination. That is the property that lets the reader park its scroll
 * container, play the turn entirely in clones on top, and jump the real scroll underneath without
 * anything visibly moving — and it is what makes the turn FINGER-DRIVEN: progress is just how far
 * the swipe has travelled, so the leaf tracks the thumb and the release only has to finish or undo
 * whatever angle it is already at.
 *
 * It lives in its own module, tested, for the same reason `fingerTurn.ts` does: the reader around it
 * cannot be tested at all (no jsdom in this project), so the arithmetic that decides whether the
 * user's page turn looks right belongs where vitest can pin every case.
 */

/** Which way the reader is going. `forward` is toward later pages. */
export type FlipDir = "forward" | "back";

/**
 * Which rectangle turns.
 *
 * `screen` — the leaf is the whole screenful, hinged on its leading edge. Used for one page per
 * screen, and for up-and-down paging where there is no spine to hinge on.
 *
 * `spread` — the leaf is one half of a two-page spread, hinged on the spine between them. The real
 * book turn.
 */
export type FlipModel = "screen" | "spread";

/** Where the leaf is hinged and how far it swings. Everything the CSS needs, and nothing else. */
export interface FlipPlan {
  dir: FlipDir;
  model: FlipModel;
  /** `y` for side-to-side paging (rotateY), `x` for up-and-down (rotateX). */
  axis: "x" | "y";
  /** CSS `transform-origin` for the leaf — the spine it hinges on. */
  origin: string;
  /** Leaf angle in degrees before the turn has started. */
  fromDeg: number;
  /** Leaf angle in degrees once the turn is complete. */
  toDeg: number;
  /**
   * Does the leaf carry the page the reader is LEAVING on its front face?
   *
   * True for every forward turn and for a spread's back turn — the leaf starts lying face-up on the
   * screen, so its front must be what is already there. False only for a one-up back turn, where
   * the leaf starts flipped away behind the spine and its front is the page being turned TO.
   */
  frontIsOutgoing: boolean;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/**
 * How the leaf is hinged for this layout and direction.
 *
 * The signs are not decorative. A CSS `rotateY(θ)` about a hinge sends a point `x` away from that
 * hinge to depth `z = −x·sin θ`, so the half of the leaf that must lift TOWARD the reader decides
 * the sign: hinged on its left edge (everything is at `+x`) a leaf lifts on a NEGATIVE angle; hinged
 * on its right edge (everything at `−x`) it lifts on a positive one. The same argument on `rotateX`
 * about a top hinge (`z = y·sin θ`, page below the hinge, so `+y`) makes an up-and-down turn
 * positive. Get one of them backwards and the page sinks into the screen instead of turning over.
 */
export const flipPlan = (axisHorizontal: boolean, dir: FlipDir, model: FlipModel): FlipPlan => {
  if (model === "spread") {
    // A book always turns ONE leaf about the fold — wherever that falls, which is `spineOfSlot`'s
    // business and not this function's — and that leaf is always the half you are looking at now:
    // forward it is the right-hand page (hinged on its left edge), back it is the left-hand page
    // (hinged on its right edge). Both start flat at 0 and travel a half-turn onto the other side.
    return dir === "forward"
      ? { dir, model, axis: "y", origin: "left center", fromDeg: 0, toDeg: -180, frontIsOutgoing: true }
      : { dir, model, axis: "y", origin: "right center", fromDeg: 0, toDeg: 180, frontIsOutgoing: true };
  }
  const axis = axisHorizontal ? "y" : "x";
  const origin = axisHorizontal ? "left center" : "center top";
  // The whole screenful turns on its leading edge. Forward, the outgoing page is the leaf and swings
  // away (0 → half turn). Back, the INCOMING page is the leaf: it starts already turned over, out of
  // sight behind the hinge, and swings in on top (half turn → 0).
  const away = axisHorizontal ? -180 : 180;
  return dir === "forward"
    ? { dir, model, axis, origin, fromDeg: 0, toDeg: away, frontIsOutgoing: true }
    : { dir, model, axis, origin, fromDeg: away, toDeg: 0, frontIsOutgoing: false };
};

/**
 * A page's extent across the turn axis, in the reader's own coordinates.
 *
 * The two numbers the fold arithmetic needs from a page box and no more — where a book's fold falls
 * is a question about `x` alone, and taking a whole rectangle here would invite the answer to start
 * depending on things (a page's height, its top) that have nothing to do with it.
 */
export interface PageSpan {
  left: number;
  width: number;
}

/**
 * Where the FOLD is on a screen showing these pages — the hinge a book turn rotates about.
 *
 * TWO PAGES. The fold is between them: an open book's leaves abut at the gutter, so the seam is the
 * midpoint of their two inner edges. Deliberately NOT the middle of the window — a spread is not
 * always centred in its reader, and hinging on the window would open a gap at the gutter.
 *
 * ONE PAGE — a lone cover, an odd last page. It is still a leaf of a bound book, so it still has a
 * fold; the fold is simply the edge of it that faces the rest of the block. Which edge that is is
 * not a property of the page but of the TURN: the screen you are turning AWAY from lies on the near
 * side of the fold (so a lone page there is hinged on the edge nearest the block it is leaving), and
 * the screen you are turning ONTO lies on the far side.
 *
 * This is the whole reason one page and two can share one animation. Without it a turn at either
 * end of a document had to fall back to swinging the entire SCREENFUL on its outside edge — which
 * is what let both destination pages appear the instant a cover was grabbed, and what made the last
 * turn pick up a whole open book by its outer corner and rotate it.
 */
export const spineOfSlot = (pages: readonly PageSpan[], rightOfSpine: boolean): number => {
  const [first, second] = pages;
  if (!first) return 0;
  if (second) return (first.left + first.width + second.left) / 2;
  return rightOfSpine ? first.left : first.left + first.width;
};

/**
 * How far the BOOK itself has still to slide sideways at progress `p`, in screen px.
 *
 * A bound book's fold is fixed IN THE BOOK, not on the screen: what moves is the reader, which
 * keeps what it is showing centred. While both halves are full the fold sits in the middle of the
 * window and nothing moves — every turn in the middle of a document has a `shift` of 0 here and is
 * pixel-for-pixel the turn that was there before. At the ENDS a half is missing and the two screens
 * disagree about where the fold is: a lone cover is centred on its own, so its inner edge is half a
 * page to the RIGHT of where that same fold sits once the book is open, and a lone last page is
 * centred only once it has landed, so the fold is half a page to the LEFT of where it is now.
 * Carrying the whole scene across that difference over the course of the turn is what makes the
 * book OPEN and CLOSE — Ken's "the book shifts right as the page turns" — rather than jump-cut
 * between one page and two.
 *
 * Measured as what is LEFT to travel, so it is 0 at `p` = 1: the scene is built in the DESTINATION's
 * coordinates, which is what keeps the end of the arc pixel-identical to the reader it hands back
 * to. At `p` = 0 it is the full difference, which puts the scene exactly over the reader it covers.
 */
export const bookSlide = (shift: number, p: number): number => shift * (1 - clamp(p, 0, 1));

/**
 * How far along its turn a swipe has carried the leaf, as a signed fraction of one screen.
 *
 * Positive is forward. Clamped to one screen either way: a leaf can only turn over once, and a
 * finger that keeps travelling past a full screen has already said everything it can say.
 */
export const flipTravel = (startScroll: number, pos: number, step: number): number => {
  if (!(step > 0)) return 0;
  return clamp((pos - startScroll) / step, -1, 1);
};

/** The leaf's angle at progress `p` (0 = untouched, 1 = turned). */
export const flipAngle = (plan: FlipPlan, p: number): number =>
  plan.fromDeg + (plan.toDeg - plan.fromDeg) * clamp(p, 0, 1);

/** The leaf's CSS transform at progress `p`. The perspective lives on the scene, not here. */
export const flipTransform = (plan: FlipPlan, p: number): string =>
  `rotate${plan.axis === "y" ? "Y" : "X"}(${Math.round(flipAngle(plan, p) * 100) / 100}deg)`;

/**
 * Is the leaf's FRONT face the one turned toward the reader at progress `p`?
 *
 * The face's plane points at the viewer while the turn is within a quarter turn of flat and away
 * from them past that, so the answer is the sign of the angle's cosine. The crossing is the
 * edge-on frame, where neither face has any area on screen and a swap is invisible.
 *
 * THIS EXISTS BECAUSE `backface-visibility` CANNOT BE THE ONLY THING THAT DECIDES IT. The two
 * faces sit in the SAME plane — the back's own half-turn is about its own centre, which does not
 * move it in z — so they are separated by nothing but the engine agreeing to cull the one facing
 * away. The moment it stops (a leaf that failed to promote to a composited layer, and the whole
 * 3D context is flattened and painted in tree order instead) the back face wins at EVERY angle,
 * and the reader watches a MIRRORED copy of the page being turned to, which then swings the right
 * way round as the leaf lands. Deciding it here as well makes the scene correct whether or not
 * the compositor cooperates, and costs one style write per turn per face.
 */
export const frontFaces = (plan: FlipPlan, p: number): boolean =>
  Math.cos((flipAngle(plan, p) * Math.PI) / 180) >= 0;

/**
 * How far OFF THE BOOK the leaf is standing at progress `p`, 0–1.
 *
 * `sin` of the turn: zero at both ends, full at the fold. A leaf lying flat at either end of its
 * arc is resting on the page and is neither shaded nor casting anything — which is not only what
 * paper does, it is what makes the scene invisible against the reader it stands in for. A shadow
 * or a dimmer that lingered at progress 1 would be left sitting on the page just landed on.
 */
export const flipLift = (p: number): number => {
  const t = clamp(p, 0, 1);
  // Exactly zero at the ends, not `sin(π)`'s 1.2e-16: these values are written straight into
  // `opacity`, and "invisible" is the one thing the ends have to be exactly.
  return t <= 0 || t >= 1 ? 0 : Math.sin(Math.PI * t);
};

/**
 * Peak darkness of the shading laid over the turning face, 0–1.
 *
 * A flat rectangle rotating in CSS has no lighting of its own, and without one a page turn looks
 * like a sticker being spun rather than paper catching the light. A third dark at the edge-on
 * moment is enough to read as a fold; more looks like the page is passing through a shadow.
 */
export const FLIP_SHADE_MAX = 0.34;

/**
 * How dark the face you can see is at progress `p`.
 *
 * ONE curve for both faces, because it follows the leaf's ANGLE, not its progress: the two faces
 * are never visible at the same time (each hides its own back), so there is only ever one number to
 * write. Tying it to progress instead is what leaves a BACK turn — whose leaf starts at a half-turn
 * and ends flat — landing its page a third black on the reader.
 *
 * SQUARED, so the darkening stays bunched around the fold. Plain `|sin θ|` has a page a quarter
 * dark only 45° into its turn, which on sheet music reads as the notes greying out rather than as
 * paper tipping; this keeps it legible until it is nearly edge-on and there is nothing left to read.
 */
export const flipShade = (p: number): number => FLIP_SHADE_MAX * flipLift(p) ** 2;

/**
 * A full turn's duration, in ms. Long enough to read as paper, short enough to page quickly.
 *
 * The first number here was 420ms, and at that length a tapped turn read as the `instant` setting
 * with a blur on the way past: a page has to be watched crossing the spine for the eye to accept it
 * as a sheet rather than a swap. Paper this size takes the better part of a second to fall.
 */
export const FLIP_MS = 700;

/**
 * The shortest a finished turn may take, in ms, however little of it is left to play.
 *
 * Deliberately NOT scaled with `FLIP_MS`: this floor exists so a barely-armed nudge still travels
 * visibly, and a turn released at 95% has only a sliver of arc left — spending a `FLIP_MS`-sized
 * fraction of a second on it would read as the page sticking to the spine.
 */
export const FLIP_MIN_MS = 180;

/**
 * How long to spend finishing (or undoing) a turn the finger left at progress `p`.
 *
 * Proportional to what is LEFT, so a leaf released at 90% snaps home and one released at 10% still
 * has an arc to travel — a fixed duration makes the nearly-finished turn feel like it stalls. The
 * floor keeps a nudge from being a frame-long jerk.
 */
export const flipDurationMs = (p: number, commit: boolean): number => {
  const t = clamp(p, 0, 1);
  const remaining = commit ? 1 - t : t;
  return Math.max(FLIP_MIN_MS, Math.round(FLIP_MS * remaining));
};

/**
 * The curve a turn travels its remaining arc on.
 *
 * THREE CURVES, because "how long" is not the whole of "how fast" — an ease-out spends most of its
 * distance in its first quarter, so lengthening a turn on one only lengthens the settle at the end
 * and the flip itself still flicks past. Which curve is right depends on whether the page is already
 * moving:
 *
 *  - FROM REST (a tap, a key, a button — `progress` is 0 and there is no finger): the leaf has to be
 *    seen accelerating off the spine and decelerating onto the far page, or it reads as a swap with a
 *    smear on it. Eased at BOTH ends, gently in and softly out.
 *  - MID-ARC, committing (a finger let go part-way through its flick): the page already has the
 *    finger's momentum, and easing IN here would have it hesitate the instant the thumb leaves.
 *    Straight out from where it was, decelerating home.
 *  - MID-ARC, abandoned: symmetric, so the page falls back the way it came.
 */
export const flipEase = (p: number, commit: boolean): string => {
  if (!commit) return "cubic-bezier(.4,0,.6,1)";
  return p <= 0 ? "cubic-bezier(.42,.03,.29,1)" : "cubic-bezier(.22,.61,.36,1)";
};

/**
 * Where the back face's page has to be placed INSIDE the leaf so it lands where it belongs.
 *
 * TWO MIRRORS, NOT ONE — which is the whole reason this is a function and not an inline sum. The
 * back face carries its own `rotateY(180deg)` so its content reads the right way round, and CSS
 * spins that about the FACE's centre, not about the leaf's hinge. The leaf's own half-turn then
 * mirrors about the hinge. Two mirrors compose to a TRANSLATION: the back's page is not flipped at
 * all in the end, it is simply shifted by one leaf-width — outward for a leaf hinged on its left
 * edge, inward for one hinged on its right.
 *
 * Assuming a single mirror here is what leaves a spread landing a gutter's width off its
 * destination — a small, extremely specific wrongness that only shows up at the end of the turn.
 *
 * Everything is in the SCREEN's coordinates except the answer, which is the leaf's own `left`.
 */
export const flipBackOffset = (
  leafLeft: number,
  leafWidth: number,
  wantLeft: number,
  hingeOnLeft: boolean,
): number => wantLeft - leafLeft + (hingeOnLeft ? leafWidth : -leafWidth);
