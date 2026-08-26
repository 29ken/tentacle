/**
 * The page turn itself — the scene a `book` turn is played in, shared by both sheet readers.
 *
 * WHY IT IS A SCENE AND NOT AN ANIMATION ON THE READER. A page turn has to show two pages at once
 * (the one turning and the one underneath) in positions neither of them occupies at rest, and it has
 * to be abandonable half-way. Doing that to the real reader would mean moving the scroll container
 * mid-gesture and putting it back — which is how the first attempt ended up as a white flash over a
 * scroll that had already jumped. So the turn happens in a LAYER OF CLONES on top of the reader:
 *
 *  - The leaf carries real music, because a clone of a rendered page is an `<img>` on the same
 *    already-decoded blob URL (scans) or a copy of the engraved `<svg>` (scores). Cheap enough to
 *    build on the turn path, which a re-render never would be.
 *  - The scroll container never moves during the gesture, so the leaf can track a finger and a
 *    cancelled turn costs one transform.
 *  - Both ends of the arc are pixel-identical to the reader the scene stands in for, so putting the
 *    layer up and taking it down are invisible. Everything here exists to keep that true.
 *
 * WHAT A CALLER HAS TO PROVIDE is a way to address SLOTS: the scroll offset a slot rests at, and the
 * page elements sitting in it. That is the whole abstraction, and it is what lets one implementation
 * serve two very differently-built readers — the scan reader's slots are flex children one scrollport
 * wide, the score reader's are absolutely-positioned cards on a scaled layer, and neither fact
 * reaches this file. See `bookFlip.ts` for the arithmetic; this is the DOM.
 */

import type { CSSProperties } from "react";
import { discardCanvasesIn } from "../canvasMemory.ts";
import {
  bookSlide,
  flipBackOffset,
  flipDurationMs,
  flipEase,
  flipLift,
  flipPlan,
  flipShade,
  flipTransform,
  frontFaces,
  spineOfSlot,
  type FlipDir,
  type FlipPlan,
} from "../bookFlip.ts";

/** A rectangle in the reader's own coordinates: where something is when its slot is on view. */
export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** One side of the turning leaf: the pages painted on it, and the dimmer over them. */
interface FlipFace {
  el: HTMLDivElement;
  shade: HTMLDivElement;
}

/**
 * The turn currently on screen: everything a pointermove or a release needs to move it.
 *
 * Mutated in place and never held in state — the leaf tracks a finger at 60fps, and a re-render of a
 * 200-page reader per frame is not a thing that can happen.
 */
export interface LiveFlip {
  plan: FlipPlan;
  leaf: HTMLDivElement;
  front: FlipFace;
  back: FlipFace;
  /** The shadow the raised sheet throws, strongest at the fold — see `flipLift`. */
  shadow: HTMLDivElement;
  /** Everything lying UNDER the leaf, carried as one so the book can slide as a whole. */
  under: HTMLDivElement;
  /** What the leaf uncovers as it rises — invisible until it has actually started to lift. */
  reveal: HTMLDivElement;
  /** What the leaf comes down ON — dropped once it lands, so drop shadows can't double up. */
  covered: HTMLDivElement;
  lifted: boolean;
  landed: boolean;
  /** Which face is currently allowed to paint — see `setFacing`. `null` until the first draw has
   *  written it, so that draw cannot be mistaken for a no-op on a turn that starts turned over. */
  facing: boolean | null;
  /** The rAF watching an in-flight transition, so the face swap happens mid-arc. 0 when idle. */
  raf: number;
  /**
   * How far the BOOK has to slide sideways over this turn, in px — see `bookSlide`.
   *
   * 0 for every turn in the middle of a document, which is what keeps those turns exactly the
   * transform they always were; non-zero only where a screen holding one page meets a screen
   * holding two, at either end of the book.
   */
  shift: number;
  /** 0 = the page is where it was, 1 = the turn is complete. */
  progress: number;
  /** The slot this leaf is carrying the reader to. */
  toSlot: number;
}

/** What a reader has to tell the turn about itself. Read fresh on every call — a reader's axis, size
 *  and page set all change under it (rotation, re-layout, a pinch), and a turn built against a stale
 *  answer is a turn of pages that no longer exist. */
export interface FlipReader {
  /** The layer to draw in. Absolutely positioned; this module owns its box and visibility. */
  layer: HTMLElement;
  /** The scroll container being stood in for. */
  host: HTMLElement;
  /** Side-to-side paging (`true`) or up-and-down. */
  axisHorizontal: boolean;
  /** The scroll offset the container rests at for this slot. */
  offsetOf: (slot: number) => number;
  /** The page elements in a slot, in reading order — one, or two for a spread. Null when there is
   *  no such slot (past either end of the document), which is what stops a turn at the covers. */
  pagesIn: (slot: number) => HTMLElement[] | null;
  /**
   * Is the reader laid out as an OPEN BOOK — two pages to a screen?
   *
   * A property of the READER, not of the slot in hand: a two-up reader is still an open book on the
   * screens where one of its leaves is missing (a lone cover, an odd last page), and those are
   * exactly the screens where the difference shows. Asked rather than inferred from the page count
   * because the two are not the same question — a two-page document opened with a cover has ONE
   * page on both of its screens and is still a book.
   *
   * Left out, it is inferred from the slots, which is right everywhere except that document.
   */
  twoUp?: boolean;
  /**
   * Put back anything drawn OVER a page that does not live INSIDE it.
   *
   * A page copy is a clone of the page element, so it carries whatever that element contains and
   * nothing else. That is the whole story for the scan reader, which portals each page's marks into
   * a host inside its own wrapper — but the score readers keep ONE marks overlay spanning every
   * page, because a stroke may cross a page seam and a drawing surface cut up per page could not
   * accept one. Their page clones therefore arrived carrying the engraving and NONE of the player's
   * annotations, so every marking vanished the instant a turn armed and reappeared when it landed:
   * the reader's own pages are underneath the layer, and the layer showed unmarked copies.
   *
   * Called once per cloned page with the clone and the page it came from. Whatever the reader
   * appends is positioned in the CLONE's own coordinates — i.e. the original's unscaled ones, since
   * `placeFitted` scales the clone as a whole (see it for why).
   */
  decoratePage?: (copy: HTMLElement, original: HTMLElement) => void;
}

/**
 * How far the leaf must have lifted before what is UNDER it exists.
 *
 * At rest the scene has to be pixel-identical to the reader it covers, or building it would itself
 * be a visible flicker — so the page waiting underneath is held at zero opacity until the turn has
 * begun. A couple of degrees in, the leaf's own foreshortening has opened a sliver at its far edge
 * and it appears behind it.
 */
const LIFT_FRACTION = 0.02;

/**
 * How far a swipe must travel, as a fraction of a turn, before a scene is built for it.
 *
 * Only to keep a tap's wobble from assembling (and instantly discarding) a scene. Around the
 * readers' tap slop, so anything already treated as a tap can never arm a turn, and small enough —
 * under 4° of arc — that the leaf's first frame is not a visible jump.
 */
const ARM_FRACTION = 0.015;

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Two decimals, so a per-frame transform string is short without being visibly quantised. */
const round = (v: number): number => Math.round(v * 100) / 100;

/**
 * Clone a rendered page INCLUDING its pixels.
 *
 * A clone that carries a canvas costs REAL MEMORY — a fresh full-resolution backing store, ~20MB
 * a page — which is why `dropScene` exists and why every path that drops the layer has to go
 * through it. See it for what happens otherwise.
 */
const cloneWithPixels = (el: HTMLElement): HTMLElement => {
  const copy = el.cloneNode(true) as HTMLElement;
  // A cloned `<canvas>` is blank — the element clones, the backing store does not — so a scan page
  // still showing a live render has to be blitted across. Pages that have settled onto their
  // persistent raster `<img>` (most of them) and every engraved `<svg>` need nothing: the clone
  // points at the same blob URL, or carries the same markup.
  const from = el.querySelectorAll("canvas");
  const to = copy.querySelectorAll("canvas");
  for (let i = 0; i < to.length && i < from.length; i++) {
    try {
      to[i].getContext("2d")?.drawImage(from[i], 0, 0);
    } catch {
      /* zero-sized or unreadable: leave that face blank rather than fail the turn */
    }
  }
  return copy;
};

/**
 * Empty the layer, giving back the pixels first.
 *
 * THE LEAK THIS CLOSES. A scene is built from `cloneWithPixels`, and a cloned `<canvas>` is not a
 * view onto the original — it is a second full-resolution backing store, ~20MB for a page, up to
 * two of them per turn. Detaching the clones (a bare `replaceChildren`) does not free that on iOS:
 * WKWebView keeps a detached canvas charged against the tab until a GC that routinely arrives
 * later than the jetsam killer. So reading a scan in `book` mode orphaned tens of megabytes per
 * turn and hundreds over a sitting — pushing the reader toward the very kill the rest of this
 * codebase is engineered to avoid.
 *
 * Safe because the layer holds NOTHING but clones: every child of it comes from `clonePage` or a
 * `cloneNode`, and the reader's own pages live under the layer, never in it. Zeroing a canvas the
 * reader still shows would blank the page, which is exactly why this takes the layer rather than
 * being reached for at large.
 */
const dropScene = (layer: HTMLElement): void => {
  discardCanvasesIn(layer);
  layer.replaceChildren();
};

const place = (el: HTMLElement, box: Box): void => {
  Object.assign(el.style, {
    position: "absolute",
    left: `${box.left}px`,
    top: `${box.top}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
    margin: "0",
  } as CSSProperties);
};

/**
 * Put a CLONE where its original appears, keeping the original's own internal layout.
 *
 * A page is not always drawn at its layout size. The score reader lays its cards out at engraving
 * size and puts the whole stack under one `scale()` (that is what makes a pinch cost one transform
 * instead of one per page), so a card's on-screen box is its layout box times the reader's scale —
 * and everything INSIDE it, down to the engraved SVG, is sized in the unscaled units. Stretching the
 * clone to the on-screen box would therefore leave its contents at the wrong size inside it.
 *
 * So the clone keeps its natural box and is scaled by the ratio the original is scaled by, which we
 * can simply measure: computed style ignores transforms, `getBoundingClientRect` does not. A reader
 * that draws its pages 1:1 (the scan reader) gets a ratio of 1 and a plain placement.
 *
 * Measured off COMPUTED STYLE rather than `offsetWidth`, and scaled per axis rather than uniformly.
 * `offsetWidth` is rounded to a whole pixel, so on a reader drawn at 0.6× the derived ratio is a
 * hair wrong and the landed page sits a fraction of a pixel off its original — invisible to the eye,
 * but it breaks the one property this whole file is built on (both ends of the arc identical to the
 * reader) and therefore the only check that can prove it.
 */
const placeFitted = (copy: HTMLElement, original: HTMLElement, box: Box): void => {
  const cs = getComputedStyle(original);
  const natW = parseFloat(cs.width) || original.offsetWidth;
  const natH = parseFloat(cs.height) || original.offsetHeight;
  const sx = natW > 0 ? box.width / natW : 1;
  const sy = natH > 0 ? box.height / natH : 1;
  if (Math.abs(sx - 1) < 0.0001 && Math.abs(sy - 1) < 0.0001) {
    place(copy, box);
    return;
  }
  place(copy, { ...box, width: natW, height: natH });
  copy.style.transform = `scale(${sx}, ${sy})`;
  copy.style.transformOrigin = "0 0";
};

/** The smallest box containing all of these. */
const union = (boxes: Box[]): Box => {
  const l = Math.min(...boxes.map((b) => b.left));
  const t = Math.min(...boxes.map((b) => b.top));
  const r = Math.max(...boxes.map((b) => b.left + b.width));
  const b = Math.max(...boxes.map((x) => x.top + x.height));
  return { left: l, top: t, width: r - l, height: b - t };
};

/**
 * One face of the leaf: a box that hides its own back, holding pages and their shading.
 *
 * Never clipped to the leaf. A cloned page brings its own hairline edge and drop shadow, which fall
 * OUTSIDE the box `getBoundingClientRect` reports — clip to that and the page loses the very edge
 * that makes it read as paper, which at rest is a visible difference from the reader. There is
 * nothing to clip away anyway: a cloned page is paper on transparency, so the reader's ground never
 * becomes part of the sheet.
 */
const makeFace = (
  content: HTMLElement[],
  flipped: boolean,
  axis: "x" | "y",
  paper: Box,
): FlipFace => {
  const face = document.createElement("div");
  Object.assign(face.style, {
    position: "absolute",
    inset: "0",
    backfaceVisibility: "hidden",
    WebkitBackfaceVisibility: "hidden",
    transform: flipped ? `rotate${axis === "y" ? "Y" : "X"}(180deg)` : "none",
  } as CSSProperties);
  face.append(...content);
  // The dimmer covers the PAPER, not the face: a one-up leaf is hinged on the window's edge and is
  // mostly empty margin, and shading all of that turns the page turn into a grey curtain sweeping
  // the reader.
  const shade = document.createElement("div");
  place(shade, paper);
  Object.assign(shade.style, {
    background: "#000",
    opacity: "0",
    pointerEvents: "none",
  } as CSSProperties);
  face.appendChild(shade);
  return { el: face, shade };
};

/** Drive a turn: builds the scene on the first committed movement, finishes or abandons it on
 *  release. One per reader, created once and kept for the reader's life. */
export interface PageTurn {
  /**
   * Put the turn where the finger is.
   *
   * `fromSlot` is the slot the swipe STARTED on; `startScroll` the offset it started at; `pos` the
   * offset the finger has dragged to (real or, when the pages are not allowed to move, notional).
   * Builds, rebuilds on a reversal, and draws. Silently does nothing when there is nothing to turn
   * to, which is what makes the first and last page dead ends rather than special cases.
   */
  drag: (fromSlot: number, startScroll: number, pos: number) => void;
  /** Play a whole turn from a standing start — a bookmark jump, an arrow, a filmstrip tap. Returns
   *  false when no scene could be built, so the caller can fall back to a plain scroll. */
  jump: (fromSlot: number, toSlot: number, targetScroll: number) => boolean;
  /**
   * The finger has lifted and the reader has decided where it is going. Finishes the turn if that
   * agrees with the leaf in the air, abandons it otherwise — a swipe that reversed mid-drag can
   * settle onto a slot this leaf was never carrying, and finishing it would leave the reader a page
   * from where it looked. Returns true if a scene handled the release (the caller must then NOT
   * scroll: the commit does it), false if there was nothing in the air.
   */
  release: (targetSlot: number, targetScroll: number) => boolean;
  /** Put a turn back down without going anywhere — a swipe that turned out to be a tap. */
  cancel: () => void;
  /** Is a turn on screen right now? */
  live: () => boolean;
  /** Take the layer down and forget it. Safe at any point in a turn's life. */
  clear: () => void;
}

/**
 * Let exactly one face paint, and hide the other outright.
 *
 * `backface-visibility: hidden` is supposed to do this on its own, and when the leaf is composited
 * it does. It is not enough by itself: both faces lie in the SAME plane (see `frontFaces`), so an
 * engine that flattens the leaf instead of honouring its 3D context paints them in tree order and
 * the back one — appended last — wins at every angle. What the reader then sees is the page it is
 * turning TO, mirrored, sitting where the page it is turning FROM should be, until the leaf lands
 * and its half-turn cancels the face's own. Hiding the far face makes that impossible.
 *
 * Written only when it changes, like `lifted` and `landed`: this is called from the drag path.
 */
const setFacing = (live: LiveFlip, facing: boolean): void => {
  if (facing === live.facing) return;
  live.facing = facing;
  live.front.el.style.visibility = facing ? "visible" : "hidden";
  live.back.el.style.visibility = facing ? "hidden" : "visible";
};

/** The leaf's cosine along its own axis, read back from whatever the compositor has it at. */
const leafCosine = (live: LiveFlip): number => {
  const t = getComputedStyle(live.leaf).transform;
  if (!t || t === "none") return 1;
  try {
    const m = new DOMMatrix(t);
    // `translateX` (the book's slide) lives in the matrix's translation, so the linear part is the
    // rotation alone: m11 is cos for a turn about y, m22 for one about x.
    return live.plan.axis === "y" ? m.m11 : m.m22;
  } catch {
    return live.facing === false ? -1 : 1; // unparseable: leave the faces as they are
  }
};

/**
 * Follow an animating leaf and swap its faces as it passes edge-on.
 *
 * The release plays as a CSS transition, so between its two ends no JS runs and nothing knows
 * where the leaf actually is. Reading the transform back each frame is exact whatever the easing
 * curve does, and it costs one style read per frame on ONE element, for the few hundred ms a turn
 * is in the air. Inverting the bezier instead would have to be kept in step with `flipEase` for
 * ever, to arrive at the same answer.
 */
const watchFaces = (live: LiveFlip): void => {
  if (typeof requestAnimationFrame !== "function") return;
  const step = (): void => {
    if (live.raf === 0) return; // cancelled with the scene
    setFacing(live, leafCosine(live) >= 0);
    live.raf = requestAnimationFrame(step);
  };
  live.raf = requestAnimationFrame(step);
};

/** Stop the watcher, if one is running. Safe at any point in a scene's life. */
const unwatchFaces = (live: LiveFlip | null): void => {
  if (!live || live.raf === 0) return;
  cancelAnimationFrame(live.raf);
  live.raf = 0;
};

export const createPageTurn = (read: () => FlipReader | null): PageTurn => {
  let flip: LiveFlip | null = null;
  let timer = 0;
  /**
   * The layer the live scene was built into, held directly rather than re-asked for.
   *
   * `read()` goes through the reader's refs, and React nulls those BEFORE passive effect
   * cleanups run — so the one teardown that matters most for memory, the reader unmounting
   * mid-turn, reached a `read()` that returned null and freed nothing. (Switching the page-turn
   * animation off `book` unmounts the layer element the same way.) Remembering the node makes
   * teardown independent of whether the reader is still reachable.
   */
  let sceneLayer: HTMLElement | null = null;

  const clear = (): void => {
    if (timer) {
      window.clearTimeout(timer);
      timer = 0;
    }
    unwatchFaces(flip);
    flip = null;
    const layer = read()?.layer ?? sceneLayer;
    sceneLayer = null;
    if (layer) {
      dropScene(layer);
      layer.style.display = "none";
    }
  };

  /**
   * Put a turn at progress `p` — one transform and a few opacities, no layout.
   *
   * `face` is false only when a transition is about to take the leaf somewhere this call is not
   * describing: `end` writes the arc's DESTINATION here and the leaf then travels to it over a few
   * hundred ms, so deciding the faces from `p` would swap them at the START of the arc instead of
   * half way through it. `watchFaces` owns the decision from there. Everywhere else `p` IS where
   * the leaf is, and the analytic answer avoids a style read on the drag path.
   */
  const draw = (live: LiveFlip, p: number, face = true): void => {
    live.progress = p;
    if (face) setFacing(live, frontFaces(live.plan, p));
    // The book slides and the leaf turns on the SAME transform, in that order: CSS applies the
    // functions right to left, so the leaf hinges on the fold and the whole book is then carried
    // sideways by however far it still has to go. Written as one string of the same SHAPE at every
    // progress — a transform list that gains or loses a function mid-transition stops interpolating
    // per function and falls back to decomposing matrices, which bends the arc.
    const slide = live.shift === 0 ? "" : `translateX(${round(bookSlide(live.shift, p))}px) `;
    live.leaf.style.transform = slide + flipTransform(live.plan, p);
    // What lies under the leaf is part of the book and travels with it. Untouched when there is no
    // slide, so a mid-document turn writes exactly the transforms it always did.
    if (live.shift !== 0) live.under.style.transform = slide.trimEnd();
    // One shading value for both faces: only the one turned toward you is drawn, and it follows the
    // leaf's ANGLE — see `flipShade`.
    const shade = String(flipShade(p));
    live.front.shade.style.opacity = shade;
    live.back.shade.style.opacity = shade;
    live.shadow.style.opacity = String(flipLift(p));
    const lifted = p > LIFT_FRACTION;
    if (lifted !== live.lifted) {
      live.lifted = lifted;
      live.reveal.style.opacity = lifted ? "1" : "0";
    }
    const landed = p > 1 - LIFT_FRACTION;
    if (landed !== live.landed) {
      live.landed = landed;
      live.covered.style.opacity = landed ? "0" : "1";
    }
  };

  /**
   * Build the turn from one slot to another — the whole scene, parked at progress 0.
   *
   * Returns null when there is nothing to turn (a slot missing, no layout yet) and the caller falls
   * back to a plain scroll. Nothing is scrolled here: the scene is a photograph of both slots, and
   * the reader is free to move underneath it the moment the turn is committed.
   */
  const build = (r: FlipReader, fromSlot: number, toSlot: number): LiveFlip | null => {
    if (fromSlot === toSlot) return null;
    const fromPages = r.pagesIn(fromSlot);
    const toPages = r.pagesIn(toSlot);
    if (!fromPages?.length || !toPages?.length) return null;
    const w = r.host.clientWidth;
    const h = r.host.clientHeight;
    if (!(w > 0 && h > 0)) return null;

    const dir: FlipDir = toSlot > fromSlot ? "forward" : "back";
    const axisH = r.axisHorizontal;
    // A book turn needs a FOLD to hinge on, and that is a property of the reader rather than of the
    // slot in hand: a two-up reader is an open book even on the screens where one of its leaves is
    // missing. Only a one-page-per-screen reader — and any up-and-down paging, which has no fold at
    // all — turns the whole screenful instead, hinged on its leading edge.
    const twoUp = r.twoUp ?? (fromPages.length === 2 || toPages.length === 2);
    const book = axisH && twoUp;
    const plan = flipPlan(axisH, dir, book ? "spread" : "screen");

    // Where a page WILL be once its slot is the one on view. The container is somewhere now and the
    // slot rests somewhere else, so a live rect has to be shifted by the difference — that single
    // correction is what lets a scene mix pages from two slots without either reader having to own a
    // notion of "screen".
    /** A page copy: its pixels, plus whatever the reader draws over it (see `decoratePage`). ONE
     *  door for every clone in the scene, so no face can be built that quietly loses the marks. */
    const clonePage = (src: HTMLElement): HTMLElement => {
      const copy = cloneWithPixels(src);
      r.decoratePage?.(copy, src);
      return copy;
    };
    const hostRect = r.host.getBoundingClientRect();
    const at = axisH ? r.host.scrollLeft : r.host.scrollTop;
    const boxIn = (slot: number, el: HTMLElement): Box => {
      const c = el.getBoundingClientRect();
      const shift = at - r.offsetOf(slot);
      return {
        left: c.left - hostRect.left + (axisH ? shift : 0),
        top: c.top - hostRect.top + (axisH ? 0 : shift),
        width: c.width,
        height: c.height,
      };
    };

    // The layer is a SIBLING of the scroll container inside a shell that may carry safe-area
    // padding, so `inset: 0` can be a status bar out. Line the two up here, once, and everything
    // below is in the reader's own coordinates.
    r.layer.style.display = "block";
    const parentRect = (r.layer.offsetParent as HTMLElement | null)?.getBoundingClientRect();
    Object.assign(r.layer.style, {
      left: `${hostRect.left - (parentRect?.left ?? 0)}px`,
      top: `${hostRect.top - (parentRect?.top ?? 0)}px`,
      width: `${w}px`,
      height: `${h}px`,
    } as CSSProperties);
    // Whatever scene was here (an abandoned turn, or one landed without a clear) goes with its
    // pixels — arming the next turn is the other place clones are dropped.
    dropScene(r.layer);
    // Remember where this scene lives, so tearing it down never depends on the reader's refs
    // still being readable (see sceneLayer).
    sceneLayer = r.layer;

    const under = document.createElement("div");
    Object.assign(under.style, { position: "absolute", inset: "0" } as CSSProperties);
    // The two halves of what lies under the leaf, each switched at one end of the arc so the scene
    // matches the reader exactly at both: what the leaf UNCOVERS as it rises, and what it COMES
    // DOWN ON. Leaving the latter under the landed leaf doubles a page's drop shadow into a halo.
    const reveal = document.createElement("div");
    Object.assign(reveal.style, { position: "absolute", inset: "0", opacity: "0" } as CSSProperties);
    const covered = document.createElement("div");
    Object.assign(covered.style, { position: "absolute", inset: "0" } as CSSProperties);
    under.append(covered, reveal);

    const leaf = document.createElement("div");
    Object.assign(leaf.style, {
      position: "absolute",
      transformStyle: "preserve-3d",
      WebkitTransformStyle: "preserve-3d",
      transformOrigin: plan.origin,
      willChange: "transform",
    } as CSSProperties);

    let front: FlipFace;
    let back: FlipFace;
    // How far the book slides over this turn — see `bookSlide`. Only a book turn between screens
    // that disagree about where the fold is ever sets it; everything else leaves the book still.
    let shift = 0;
    // Where the sheet itself is inside the leaf, so the shadow is cast by the PAPER and not by
    // whatever rectangle happens to be hinged — for a one-up turn those are very different things.
    let shadowBox: Box;

    if (book) {
      // 1|2 → 3|4. Page 2 lifts off the right half, turns over as page 3, and lands on the left,
      // with page 4 revealed underneath it the whole way. Going back, the left leaf lifts instead.
      //
      // A screen at either END of the book holds one page, not two, and the parts simply go
      // missing: opening a lone cover there is no page staying put on the left, and turning onto a
      // lone last page there is nothing left underneath to reveal. What does NOT go missing is the
      // leaf — you can only ever turn one — which is why this is the same six lines either way.
      const fwd = dir === "forward";
      /** The page you have hold of: the one on the near side of the fold. */
      const outSrc = fwd ? fromPages[fromPages.length - 1] : fromPages[0];
      /** Its other half, if this screen has one — it stays exactly where it is. */
      const staysSrc = fromPages.length > 1 ? (fwd ? fromPages[0] : fromPages[1]) : null;
      /** The page on the leaf's back: whatever it comes down ON. */
      const inSrc = fwd ? toPages[0] : toPages[toPages.length - 1];
      /** The other half of where you are going, if there is one — uncovered as the leaf rises. */
      const revealSrc = toPages.length > 1 ? (fwd ? toPages[1] : toPages[0]) : null;

      // Where the fold is on each of the two screens, and therefore how far the BOOK has to travel
      // between them (see `bookSlide`). Zero in the middle of a document, half a page at the ends.
      // Everything below is drawn in the DESTINATION's coordinates and carried back by `shift` at
      // progress 0, which is what keeps BOTH ends of the arc identical to the reader.
      const spineFrom = spineOfSlot(fromPages.map((pg) => boxIn(fromSlot, pg)), fwd);
      const spineTo = spineOfSlot(toPages.map((pg) => boxIn(toSlot, pg)), !fwd);
      shift = spineFrom - spineTo;
      /** A box of the screen being LEFT, moved into the destination's frame. */
      const slid = (b: Box): Box => ({ ...b, left: b.left - shift });

      const outBox = slid(boxIn(fromSlot, outSrc));
      const inBox = boxIn(toSlot, inSrc);
      if (staysSrc) {
        const stays = clonePage(staysSrc);
        placeFitted(stays, staysSrc, slid(boxIn(fromSlot, staysSrc)));
        covered.appendChild(stays);
      }
      if (revealSrc) {
        const revealed = clonePage(revealSrc);
        placeFitted(revealed, revealSrc, boxIn(toSlot, revealSrc));
        reveal.appendChild(revealed);
      }

      // Hinged on the fold, and running from it to the edge of the screen. The leaf's box is only
      // ever the hinge and a length for the back face to mirror about — its faces are not clipped
      // to it (see `makeFace`), so a leaf whose page overhangs it, which is what a slid book gives
      // you, still draws its whole sheet.
      const leafBox: Box = fwd
        ? { left: spineTo, top: 0, width: Math.max(1, w - spineTo), height: h }
        : { left: 0, top: 0, width: Math.max(1, spineTo), height: h };
      place(leaf, leafBox);

      const outEl = clonePage(outSrc);
      const outLocal = { ...outBox, left: outBox.left - leafBox.left };
      placeFitted(outEl, outSrc, outLocal);
      const inEl = clonePage(inSrc);
      const inLocal = {
        ...inBox,
        left: flipBackOffset(leafBox.left, leafBox.width, inBox.left, fwd),
      };
      placeFitted(inEl, inSrc, inLocal);
      front = makeFace([outEl], false, plan.axis, outLocal);
      back = makeFace([inEl], true, plan.axis, inLocal);
      shadowBox = outLocal;
    } else {
      // The whole slot turns, hinged on the READER's leading edge rather than the page's, so that at
      // a half-turn the sheet has travelled entirely off the reader instead of coming to rest across
      // the margin beside it. Forward the outgoing slot is the leaf and the destination waits
      // underneath; back the destination is the leaf, swinging in over the slot you are leaving.
      const leafSlot = plan.frontIsOutgoing ? fromSlot : toSlot;
      const underSlot = plan.frontIsOutgoing ? toSlot : fromSlot;
      const leafPages = plan.frontIsOutgoing ? fromPages : toPages;
      const underPages = plan.frontIsOutgoing ? toPages : fromPages;

      for (const pg of underPages) {
        const copy = clonePage(pg);
        placeFitted(copy, pg, boxIn(underSlot, pg));
        // A FORWARD turn's underlay is the destination, hidden flat under the leaf until it rises. A
        // BACK turn's is the page you are reading — visible from the first frame, and covered when
        // the leaf comes down on it.
        (plan.frontIsOutgoing ? reveal : covered).appendChild(copy);
      }

      place(leaf, { left: 0, top: 0, width: w, height: h });
      const leafBoxes = leafPages.map((pg) => boxIn(leafSlot, pg));
      const paper = union(leafBoxes);
      front = makeFace(
        leafPages.map((pg, i) => {
          const copy = clonePage(pg);
          placeFitted(copy, pg, leafBoxes[i]);
          return copy;
        }),
        false,
        plan.axis,
        paper,
      );
      // The reverse of the sheet: each page's own empty wrapper — same size, same paper, same edge,
      // no ink — mirrored inside the face so it sits exactly behind the page it belongs to. (The
      // face carries its own half-turn, which mirrors about the face's centre.)
      const mirror = (b: Box): Box =>
        axisH
          ? { ...b, left: w - b.left - b.width }
          : { ...b, top: h - b.top - b.height };
      back = makeFace(
        leafPages.map((pg, i) => {
          const blank = pg.cloneNode(false) as HTMLElement;
          blank.replaceChildren();
          placeFitted(blank, pg, mirror(leafBoxes[i]));
          return blank;
        }),
        true,
        plan.axis,
        mirror(paper),
      );
      shadowBox = paper;
    }

    // The shadow the raised sheet throws on the book, riding the leaf's own transform. A separate
    // node because it is the one part of the leaf whose strength changes through the turn (see
    // `flipLift`), and a box-shadow paints entirely OUTSIDE its box, so it never dims the pages.
    const shadow = document.createElement("div");
    place(shadow, shadowBox);
    Object.assign(shadow.style, {
      boxShadow: "0 6px 44px rgba(0,0,0,.5)",
      opacity: "0",
    } as CSSProperties);

    leaf.append(shadow, front.el, back.el);
    r.layer.append(under, leaf);
    // `lifted`/`landed` are seeded as the state we are LEAVING: `draw` only writes those two layers
    // when the flag changes, so seeding them wrong-way-round is what makes the first draw put the
    // scene into its at-rest state rather than trusting the styles above to already be it.
    const live: LiveFlip = {
      plan,
      leaf,
      front,
      back,
      shadow,
      under,
      reveal,
      covered,
      lifted: true,
      landed: true,
      // Seeded as "not written yet" rather than as a side: a one-up BACK turn starts at a half
      // turn, so seeding it `false` would match the first draw and skip the write, leaving both
      // faces at their default `visible` — exactly the state this is here to prevent.
      facing: null,
      raf: 0,
      shift,
      progress: 0,
      toSlot,
    };
    draw(live, 0);
    return live;
  };

  /**
   * Finish (or undo) the turn the finger left mid-air.
   *
   * The scroll is committed HERE, not when the animation lands: the reader is hidden under the scene
   * either way, and jumping now means the destination's pixels are already being made while the leaf
   * is still travelling. It also makes the scene safe to tear down at any moment — a second flick
   * that interrupts this one finds the reader already where the first turn took it.
   */
  const end = (r: FlipReader, live: LiveFlip, commit: boolean, target: number | null): void => {
    if (commit && target !== null) {
      r.host.scrollTo(r.axisHorizontal ? { left: target } : { top: target });
    }
    const ms = flipDurationMs(live.progress, commit);
    const ease = flipEase(live.progress, commit);
    live.leaf.style.transition = `transform ${ms}ms ${ease}`;
    live.front.shade.style.transition = `opacity ${ms}ms ${ease}`;
    live.back.shade.style.transition = `opacity ${ms}ms ${ease}`;
    live.shadow.style.transition = `opacity ${ms}ms ${ease}`;
    // An abandoned turn puts the page back DOWN, so what it had uncovered fades out with it rather
    // than vanishing the instant the leaf starts moving — and the same the other way for the half it
    // is landing on.
    live.reveal.style.transition = `opacity ${ms}ms ${ease}`;
    live.covered.style.transition = `opacity ${ms}ms ${ease}`;
    // The book carries on sliding under the leaf on the SAME clock and the SAME curve. Anything
    // else and the fold the leaf is hinged on would arrive before or after the leaf does, which
    // reads as the page tearing off the spine.
    live.under.style.transition = `transform ${ms}ms ${ease}`;
    draw(live, commit ? 1 : 0, false);
    // The leaf is now travelling under CSS. Follow it, so the faces swap as it passes edge-on
    // rather than at either end of the arc.
    unwatchFaces(live);
    watchFaces(live);
    if (timer) window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      timer = 0;
      if (flip === live) clear();
    }, ms + 40);
  };

  return {
    drag: (fromSlot, startScroll, pos) => {
      const r = read();
      if (!r) return;
      const travel = pos - startScroll;
      const want: FlipDir = travel >= 0 ? "forward" : "back";
      const toSlot = fromSlot + (want === "forward" ? 1 : -1);
      // A turn's length is the gap to the NEXT slot, which is not a constant: a score's spread rows
      // and its lone final page are different distances apart. Asking the reader keeps that its
      // business.
      const span = Math.abs(r.offsetOf(toSlot) - startScroll);
      const p = span > 0 ? clamp(Math.abs(travel) / span, 0, 1) : 0;

      if (flip && flip.plan.dir !== want) {
        // The finger has come back past where it started and gone the other way. Only past the arm
        // distance, though: a finger wavering ON the start would otherwise tear the scene down and
        // rebuild it every frame, and both leaves look identical there anyway — flat, page unmoved.
        if (p < ARM_FRACTION) {
          draw(flip, 0);
          return;
        }
        clear();
      }
      if (!flip) {
        if (p < ARM_FRACTION) return;
        flip = build(r, fromSlot, toSlot);
        if (!flip) return; // nothing to turn to — the first or last page
      }
      // Direct manipulation: no transition, or every frame would chase the last one — and no
      // watcher either, because `draw` now knows exactly where the leaf is.
      unwatchFaces(flip);
      flip.leaf.style.transition = "";
      flip.front.shade.style.transition = "";
      flip.back.shade.style.transition = "";
      flip.shadow.style.transition = "";
      flip.reveal.style.transition = "";
      flip.covered.style.transition = "";
      flip.under.style.transition = "";
      draw(flip, p);
    },

    jump: (fromSlot, toSlot, targetScroll) => {
      const r = read();
      if (!r) return false;
      clear();
      const live = build(r, fromSlot, toSlot);
      if (!live) return false;
      flip = live;
      // One frame at rest first: the browser needs the leaf's starting transform to have been
      // painted before the transition to the finished one can animate rather than snap.
      void live.leaf.offsetWidth;
      end(r, live, true, targetScroll);
      return true;
    },

    release: (targetSlot, targetScroll) => {
      const r = read();
      const live = flip;
      if (!r || !live) return false;
      const commit = targetSlot === live.toSlot;
      end(r, live, commit, commit ? targetScroll : null);
      return commit;
    },

    cancel: () => {
      const r = read();
      if (r && flip) end(r, flip, false, null);
    },

    live: () => flip !== null,
    clear,
  };
};

/**
 * The stage a page turn is played on.
 *
 * Opaque in the reader's own ground colour and lined up with the scroll container (see `build`), so
 * the real reader underneath is completely hidden while a turn is in the air — which is what lets
 * the scroll jump to the destination mid-animation without anything visibly moving.
 *
 * The perspective lives HERE rather than on the leaf: one shared vanishing point means the two
 * halves of a spread are seen from the same eye, which is what makes the leaf look like it is rising
 * off a book rather than spinning on its own.
 */
export const flipLayerStyle = (ground: string): CSSProperties => ({
  position: "absolute",
  zIndex: 1001,
  display: "none",
  overflow: "hidden",
  pointerEvents: "none",
  background: ground,
  perspective: "2200px",
  WebkitPerspective: "2200px",
});
