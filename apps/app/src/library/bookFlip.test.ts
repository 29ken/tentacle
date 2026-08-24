import { describe, expect, it } from "vitest";
import {
  FLIP_MIN_MS,
  bookSlide,
  FLIP_MS,
  FLIP_SHADE_MAX,
  flipAngle,
  flipBackOffset,
  flipDurationMs,
  flipEase,
  frontFaces,
  flipLift,
  flipPlan,
  flipShade,
  flipTransform,
  flipTravel,
  spineOfSlot,
} from "./bookFlip.ts";

/** One iPad screen along the turn axis. */
const STEP = 1000;

describe("flipPlan", () => {
  it("hinges a one-up forward turn on the spine and swings the outgoing page away", () => {
    const plan = flipPlan(true, "forward", "screen");
    expect(plan.origin).toBe("left center");
    expect(plan.axis).toBe("y");
    expect(plan.fromDeg).toBe(0);
    expect(plan.toDeg).toBe(-180);
    // The page you are leaving is the leaf: it must carry the music you can see right now, or the
    // turn starts by replacing the page — which is the "flash" this whole animation replaced.
    expect(plan.frontIsOutgoing).toBe(true);
  });

  it("makes the INCOMING page the leaf on a one-up back turn", () => {
    const plan = flipPlan(true, "back", "screen");
    // It starts already turned over, out of sight behind the hinge, and swings in on top.
    expect(plan.fromDeg).toBe(-180);
    expect(plan.toDeg).toBe(0);
    expect(plan.frontIsOutgoing).toBe(false);
  });

  it("lifts a leaf TOWARD the reader, whichever edge it hangs on", () => {
    // rotateY sends a point x from the hinge to depth z = −x·sin θ. Hinged left every point is at
    // +x, so a NEGATIVE angle brings it forward; hinged right they are all at −x and the sign
    // flips. Getting this backwards sinks the page into the screen instead of turning it over.
    const fwd = flipPlan(true, "forward", "spread");
    expect(fwd.origin).toBe("left center");
    expect(Math.sign(fwd.toDeg)).toBe(-1);
    const back = flipPlan(true, "back", "spread");
    expect(back.origin).toBe("right center");
    expect(Math.sign(back.toDeg)).toBe(1);
  });

  it("turns a spread's leaf from flat in BOTH directions — it is lying on the book either way", () => {
    expect(flipPlan(true, "forward", "spread").fromDeg).toBe(0);
    expect(flipPlan(true, "back", "spread").fromDeg).toBe(0);
    expect(flipPlan(true, "back", "spread").frontIsOutgoing).toBe(true);
  });

  it("hinges an up-and-down turn on the top edge and rotates the other axis", () => {
    const plan = flipPlan(false, "forward", "screen");
    expect(plan.axis).toBe("x");
    expect(plan.origin).toBe("center top");
    // rotateX about a top hinge is z = y·sin θ with the page at +y, so forward is positive.
    expect(plan.toDeg).toBe(180);
    expect(flipPlan(false, "back", "screen").fromDeg).toBe(180);
  });
});

describe("flipTravel", () => {
  it("reads a forward swipe as positive progress, a backward one as negative", () => {
    expect(flipTravel(0, 300, STEP)).toBeCloseTo(0.3);
    expect(flipTravel(STEP, STEP - 300, STEP)).toBeCloseTo(-0.3);
  });

  it("clamps at one screen either way — a leaf only turns over once", () => {
    expect(flipTravel(0, STEP * 4, STEP)).toBe(1);
    expect(flipTravel(STEP * 4, -STEP, STEP)).toBe(-1);
  });

  it("is zero before layout has measured a screen, rather than dividing by it", () => {
    expect(flipTravel(0, 300, 0)).toBe(0);
    expect(flipTravel(0, 300, Number.NaN)).toBe(0);
  });
});

describe("flipAngle / flipTransform", () => {
  it("tracks the finger through the arc", () => {
    const plan = flipPlan(true, "forward", "screen");
    expect(flipAngle(plan, 0)).toBe(0);
    expect(flipAngle(plan, 0.5)).toBe(-90);
    expect(flipAngle(plan, 1)).toBe(-180);
  });

  it("runs a back turn's arc the other way round", () => {
    const plan = flipPlan(true, "back", "screen");
    expect(flipAngle(plan, 0)).toBe(-180);
    expect(flipAngle(plan, 1)).toBe(0);
  });

  it("clamps past the ends so an over-long drag cannot fold the page inside out", () => {
    const plan = flipPlan(true, "forward", "screen");
    expect(flipAngle(plan, 2)).toBe(-180);
    expect(flipAngle(plan, -1)).toBe(0);
  });

  it("writes the rotation for the axis it is paging on", () => {
    expect(flipTransform(flipPlan(true, "forward", "screen"), 0.5)).toBe("rotateY(-90deg)");
    expect(flipTransform(flipPlan(false, "forward", "screen"), 0.5)).toBe("rotateX(90deg)");
  });
});

describe("flipShade / flipLift", () => {
  it("leaves a page unshaded and shadowless at BOTH ends of the arc", () => {
    // Both ends, not just the start: a back turn ENDS flat on the reader, and shading tied to
    // progress rather than angle left its page a third black on the page it landed on.
    expect(flipShade(0)).toBe(0);
    expect(flipShade(1)).toBe(0);
    expect(flipLift(0)).toBe(0);
    expect(flipLift(1)).toBe(0);
  });

  it("is darkest at the edge-on moment", () => {
    expect(flipShade(0.5)).toBeCloseTo(FLIP_SHADE_MAX);
    expect(flipLift(0.5)).toBe(1);
  });

  it("is symmetric about the fold — the same curve seen from either face", () => {
    expect(flipShade(0.25)).toBeCloseTo(flipShade(0.75));
  });

  it("clamps outside the arc rather than swinging back", () => {
    expect(flipLift(1.5)).toBe(0);
    expect(flipLift(-1)).toBe(0);
  });
});

describe("flipDurationMs", () => {
  it("spends the time that is LEFT, not a fixed beat", () => {
    expect(flipDurationMs(0, true)).toBe(FLIP_MS);
    expect(flipDurationMs(0.5, true)).toBe(FLIP_MS / 2);
    // A leaf released at 90% snaps home; a fixed duration would make it feel like it stalled.
    expect(flipDurationMs(0.9, true)).toBe(FLIP_MIN_MS);
  });

  it("measures a CANCELLED turn by how far it has to come back", () => {
    expect(flipDurationMs(0.9, false)).toBe(Math.round(FLIP_MS * 0.9));
    expect(flipDurationMs(0.05, false)).toBe(FLIP_MIN_MS);
  });

  it("is long enough that a whole turn cannot be mistaken for `instant`", () => {
    // The complaint this number answers: a turn short enough reads as the page being swapped, not
    // turned. Half a second is the floor for "watched crossing the spine".
    expect(FLIP_MS).toBeGreaterThanOrEqual(500);
  });
});

describe("flipEase", () => {
  it("eases a turn started from REST at both ends — it has no momentum to continue", () => {
    // A tap/key/button turn begins at progress 0. An ease-OUT there spends most of the arc in its
    // first moments, which is what made a longer duration only lengthen the settle.
    const rest = flipEase(0, true);
    expect(rest).not.toBe(flipEase(0.4, true));
    // First control point pulled well off zero = a visible acceleration off the spine.
    expect(rest).toMatch(/^cubic-bezier\(\.4/);
  });

  it("carries a finger's momentum straight out when a mid-arc turn commits", () => {
    // Easing IN here would have the leaf hesitate the instant the thumb left it.
    expect(flipEase(0.4, true)).toBe("cubic-bezier(.22,.61,.36,1)");
    expect(flipEase(1, true)).toBe("cubic-bezier(.22,.61,.36,1)");
  });

  it("brings an abandoned turn back symmetrically, wherever it was let go", () => {
    expect(flipEase(0, false)).toBe("cubic-bezier(.4,0,.6,1)");
    expect(flipEase(0.8, false)).toBe("cubic-bezier(.4,0,.6,1)");
  });
});

describe("flipBackOffset", () => {
  // A 1000px-wide spread: two 480px pages with a 40px gutter, so the left page is [0,480], the
  // right one [520,1000], and the spine — where every leaf hinges — is at 500.
  const leafW = 500;
  // Two mirrors compose to a translation: the face's own half-turn about ITS centre, then the
  // leaf's about the hinge. This is where the back page actually ends up.
  const lands = (d: number, leafLeft: number, hingeOnLeft: boolean) =>
    leafLeft + (hingeOnLeft ? d - leafW : d + leafW);

  it("lands the back page on the destination, through a LEFT hinge", () => {
    // Forward: the leaf is the right half [500,1000) and its back has to come to rest on the
    // destination's LEFT page, which sits at 0.
    expect(lands(flipBackOffset(500, leafW, 0, true), 500, true)).toBe(0);
  });

  it("lands the back page on the destination, through a RIGHT hinge", () => {
    // Back: the leaf is the left half [0,500) hinged on its right edge, and its back has to land on
    // the destination's RIGHT page at 520.
    expect(lands(flipBackOffset(0, leafW, 520, false), 0, false)).toBe(520);
  });

  it("shifts by exactly one leaf-width — it does NOT mirror", () => {
    // The tell-tale of assuming a single mirror: a spread that lands a gutter's width off. The
    // back's page keeps its own left-to-right sense and is simply translated.
    expect(flipBackOffset(500, leafW, 0, true)).toBe(0 - 500 + 500);
    expect(flipBackOffset(0, leafW, 520, false)).toBe(520 - 0 - 500);
  });
});

/**
 * One landscape screen, the pages an open book puts on it, and the screens where a book has only
 * one leaf to show. A page is 500 wide on a 1000-wide screen, so a spread fills it exactly and a
 * lone page is centred with a quarter-screen of reader either side.
 */
const SCREEN_W = 1000;
const PAGE_W = 500;
const SPREAD = [
  { left: 0, width: PAGE_W },
  { left: PAGE_W, width: PAGE_W },
];
const LONE = [{ left: (SCREEN_W - PAGE_W) / 2, width: PAGE_W }];

describe("spineOfSlot", () => {
  it("folds a spread between its two leaves, wherever the pair sits", () => {
    expect(spineOfSlot(SPREAD, true)).toBe(500);
    // Not the middle of the window: a spread pushed off-centre folds where its pages MEET, and
    // hinging on the window instead is what opened a gap at the gutter.
    const off = [
      { left: 100, width: PAGE_W },
      { left: 600, width: PAGE_W },
    ];
    expect(spineOfSlot(off, true)).toBe(600);
  });

  it("folds a spread at the gutter even when the leaves do not quite abut", () => {
    const gapped = [
      { left: 0, width: 480 },
      { left: 520, width: 480 },
    ];
    expect(spineOfSlot(gapped, true)).toBe(500);
  });

  it("hinges a LONE page on whichever edge faces the rest of the book", () => {
    // Turning forward off a lone cover, the cover is to the RIGHT of the fold: it hinges on its
    // left edge and swings away to the left, exactly as a real cover opens.
    expect(spineOfSlot(LONE, true)).toBe(250);
    // Landing ON a lone last page, that page is to the LEFT of the fold: the leaf comes down on it.
    expect(spineOfSlot(LONE, false)).toBe(750);
  });

  it("answers 0 for a screen with no pages rather than reading off the end", () => {
    expect(spineOfSlot([], true)).toBe(0);
  });

  it("puts an open book's fold half a page from a lone page's — that IS the shift", () => {
    // Opening the cover: the fold travels from the cover's inner edge to the middle of the spread,
    // half a page to the RIGHT. This is the "the book shifts" the reader now plays.
    expect(spineOfSlot(SPREAD, true) - spineOfSlot(LONE, true)).toBe(PAGE_W / 2);
    // Closing onto a lone last page: the same distance, the same way.
    expect(spineOfSlot(LONE, false) - spineOfSlot(SPREAD, true)).toBe(PAGE_W / 2);
  });

  it("leaves the fold where it is between two full spreads — a mid-book turn never moves", () => {
    expect(spineOfSlot(SPREAD, true) - spineOfSlot(SPREAD, false)).toBe(0);
  });
});

describe("bookSlide", () => {
  it("carries the whole distance at rest and none of it once the turn has landed", () => {
    // Both ends are what make the scene invisible where it meets the reader: at rest it stands
    // exactly over the screen it covers, landed it is exactly the screen it hands back to.
    expect(bookSlide(250, 0)).toBe(250);
    expect(bookSlide(250, 1)).toBe(0);
  });

  it("tracks the turn, so the fold arrives exactly as the leaf does", () => {
    expect(bookSlide(250, 0.5)).toBe(125);
    expect(bookSlide(-250, 0.25)).toBe(-187.5);
  });

  it("holds a mid-document turn perfectly still", () => {
    for (const p of [0, 0.3, 1]) expect(bookSlide(0, p)).toBe(0);
  });

  it("clamps outside the arc rather than sliding the book off the reader", () => {
    expect(bookSlide(250, -3)).toBe(250);
    expect(bookSlide(250, 4)).toBe(0);
  });
});

describe("frontFaces — which side of the leaf the reader is looking at", () => {
  const fwdSpread = flipPlan(true, "forward", "spread"); // 0 -> -180
  const backSpread = flipPlan(true, "back", "spread"); // 0 -> 180
  const fwdUpDown = flipPlan(false, "forward", "screen"); // 0 -> 180
  const backUpDown = flipPlan(false, "back", "screen"); // 180 -> 0

  it("shows the FRONT for the first half of a turn that starts flat", () => {
    for (const plan of [fwdSpread, backSpread, fwdUpDown]) {
      expect(frontFaces(plan, 0)).toBe(true);
      expect(frontFaces(plan, 0.25)).toBe(true);
      expect(frontFaces(plan, 0.49)).toBe(true);
    }
  });

  it("shows the BACK once it is past edge-on", () => {
    for (const plan of [fwdSpread, backSpread, fwdUpDown]) {
      expect(frontFaces(plan, 0.51)).toBe(false);
      expect(frontFaces(plan, 1)).toBe(false);
    }
  });

  it("starts on the BACK for a turn that begins already turned over", () => {
    // The one-up back turn: the leaf comes IN from behind the hinge, so its front — the page
    // being turned to — is the side that arrives, and it must not be the side showing at rest.
    expect(frontFaces(backUpDown, 0)).toBe(false);
    expect(frontFaces(backUpDown, 0.49)).toBe(false);
    expect(frontFaces(backUpDown, 0.51)).toBe(true);
    expect(frontFaces(backUpDown, 1)).toBe(true);
  });

  it("agrees with the angle it is derived from, at every sampled point", () => {
    // The property that matters: the face turned toward the reader is the one whose content
    // ends up the right way round, and that is exactly the sign of the angle's cosine.
    for (const plan of [fwdSpread, backSpread, fwdUpDown, backUpDown]) {
      for (let i = 0; i <= 20; i++) {
        const p = i / 20;
        expect(frontFaces(plan, p)).toBe(Math.abs(flipAngle(plan, p)) <= 90);
      }
    }
  });

  it("clamps with the arc, so a drag past either end cannot flip the faces back", () => {
    expect(frontFaces(fwdSpread, 2)).toBe(frontFaces(fwdSpread, 1));
    expect(frontFaces(fwdSpread, -1)).toBe(frontFaces(fwdSpread, 0));
  });
});
