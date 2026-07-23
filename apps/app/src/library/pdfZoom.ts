/**
 * Pure zoom arithmetic for the PDF reader's pinch/pan.
 *
 * WHY A SEPARATE MODULE: the reader is a React component and there is no jsdom in this
 * project (see repo notes), so a component cannot be unit-tested — but the *interesting*
 * part of zoom is arithmetic, not rendering. Keeping every calculation here, DOM-free,
 * lets the gesture code in `PdfReader` stay a thin translator (client coords in, a CSS
 * transform string out) while the parts that can be wrong — focal-point invariance, the
 * scale clamp, the pan bounds — are exercised by `pdfZoom.test.ts`.
 *
 * WHY A CSS TRANSFORM AND NOT A RE-RASTER: each page is already rasterised at
 * fit-width × devicePixelRatio, and the marks over it are vector SVG. Scaling that content
 * with one `transform: translate(tx,ty) scale(scale)` costs nothing, keeps the SVG marks
 * razor-sharp at any zoom, and — crucially — never asks WKWebView for a bigger canvas, so
 * it cannot trip the silent MAX_CANVAS_PX blank-page failure the reader guards against.
 * The tradeoff is that the raster softens past ~2×; that is accepted (a soft page beats a
 * blank one), so this module deliberately knows nothing about pixels or resolution.
 *
 * FRAME OF REFERENCE — read this before touching the maths. Every point here lives in the
 * transformed element's own coordinate space with its *untransformed* top-left at the
 * origin: i.e. a client coordinate minus the element's static layout origin. The transform
 * (origin `0 0`) maps a content point `c` to a view point `v` by
 *
 *     v = scale · c + t          (t = {tx, ty})
 *
 * The caller is responsible for the one conversion this frame needs — subtracting the
 * element's layout origin from a client coordinate — because only it can measure the DOM.
 * Holding to a single frame is what turns focal-point invariance into two lines.
 */

/** Fit (1×) is the floor: the reader's fit-one-page layout IS zoom 1, so we never go below
 *  it — pulling smaller would letterbox a page that is already sized to the screen. */
export const MIN_ZOOM = 1;
/**
 * Ceiling, lowered 4 → 3.
 *
 * The old reasoning still holds and now cuts deeper: the raster is fit-width×DPR, so it is
 * acceptable to ~2× and visibly soft beyond — at 4× you are magnifying blur, not revealing
 * detail. Nothing legible was lost by giving up the top of that range.
 *
 * What it BUYS is memory. Anything WebKit rasterises at the transformed scale costs the square
 * of it, so the worst case a parked zoom can present drops from 16× the viewport's pixels to
 * 9× — a 44% cut in the term that is the prime suspect for the reported out-of-memory crash.
 * Paired with the reader dropping the compositor hint while parked zoomed (see `syncPromotion`),
 * this bounds a worst case the reader previously left open-ended.
 *
 * Keep this ABOVE `DOUBLE_TAP_ZOOM` — a double-tap that landed on the clamp would make the
 * gesture feel broken.
 */
export const MAX_ZOOM = 3;
/** Where a double-tap lands from fit — enough to read small print or place a fingering
 *  precisely, without jumping to the soft end of the range. */
export const DOUBLE_TAP_ZOOM = 2.5;

export interface ZoomState {
  /** Uniform scale, always within [MIN_ZOOM, MAX_ZOOM]. */
  scale: number;
  /** Translation in view space (px), applied AFTER the scale (origin `0 0`). */
  tx: number;
  ty: number;
}

export interface Vec {
  x: number;
  y: number;
}

export interface Size {
  w: number;
  h: number;
}

/** Fit: no scale, no offset. The reader resets to exactly this per document. */
export const IDENTITY: ZoomState = { scale: MIN_ZOOM, tx: 0, ty: 0 };

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** Whether the reader is zoomed past fit — the one bit the component needs to decide
 *  whether a one-finger drag pans (true) or turns the page via scroll-snap (false). A tiny
 *  epsilon absorbs float drift so a pinch that lands "on" 1.0 counts as fit. */
export const isZoomed = (s: ZoomState): boolean => s.scale > MIN_ZOOM + 1e-4;

/** Clamp a raw scale into the allowed range. */
export const clampScale = (scale: number): number => clamp(scale, MIN_ZOOM, MAX_ZOOM);

// --- two-touch geometry -------------------------------------------------------------

/** Distance between two touch points. Returns 0 for coincident points (a degenerate pinch),
 *  which callers must treat as "no scale change" rather than dividing by it. */
export const touchDistance = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);

/** Midpoint of two touch points — the natural focal point of a pinch, and, tracked over a
 *  gesture, the two-finger pan. For identical points this is just the point itself. */
export const touchMidpoint = (a: Vec, b: Vec): Vec => ({
  x: (a.x + b.x) / 2,
  y: (a.y + b.y) / 2,
});

// --- the transform, forwards and back -----------------------------------------------

/** Content point → view point: v = scale·c + t. */
export const contentToView = (s: ZoomState, c: Vec): Vec => ({
  x: s.scale * c.x + s.tx,
  y: s.scale * c.y + s.ty,
});

/** View point → content point: the inverse, c = (v − t) / scale. Used to find WHICH point
 *  on the page sits under a focal, so the zoom can pin it in place. */
export const viewToContent = (s: ZoomState, v: Vec): Vec => ({
  x: (v.x - s.tx) / s.scale,
  y: (v.y - s.ty) / s.scale,
});

// --- the core operations ------------------------------------------------------------

/**
 * Scale by `scaleDelta` while keeping the content under `focal` stationary.
 *
 * This is the whole trick of a natural pinch: find the content point currently under the
 * fingers' midpoint, apply the new (clamped) scale, then choose the translation that puts
 * that SAME content point back under the same focal. Because the clamp is applied to the
 * scale BEFORE the translation is solved, the focal stays pinned even at the min/max stops
 * — the zoom just stops growing, it does not drift.
 *
 * Does NOT clamp translation: at a fresh pinch the focal pin is what we want exactly, and
 * bounding the pan is a separate decision the caller layers on with `clampTranslation`.
 */
export const zoomAround = (s: ZoomState, focal: Vec, scaleDelta: number): ZoomState => {
  const scale = clampScale(s.scale * scaleDelta);
  const c = viewToContent(s, focal); // content point under the focal, before the zoom
  // Solve t' so that scale·c + t' === focal  (the focal maps back to the same content).
  return { scale, tx: focal.x - scale * c.x, ty: focal.y - scale * c.y };
};

/** Zoom to an ABSOLUTE scale about a focal (for double-tap), reusing the same pin. */
export const zoomTo = (s: ZoomState, focal: Vec, targetScale: number): ZoomState =>
  zoomAround(s, focal, clampScale(targetScale) / s.scale);

/** Move the page by a view-space delta. Bounds are applied separately. */
export const panBy = (s: ZoomState, delta: Vec): ZoomState => ({
  scale: s.scale,
  tx: s.tx + delta.x,
  ty: s.ty + delta.y,
});

/**
 * Clamp the translation so the (viewport-sized) element can never be dragged off the
 * viewport, leaving a gap of background.
 *
 * The element is the size of the viewport, so once scaled it spans `viewport·scale`. To keep
 * it covering `[0, viewport]`, the offset must sit in `[viewport·(1 − scale), 0]` — a range
 * that collapses to `{0}` at fit (scale 1), which is exactly why returning to 1× re-centres
 * the page and hands scrolling back to the snap container with no residual offset.
 */
export const clampTranslation = (s: ZoomState, viewport: Size): ZoomState => {
  // spanX/Y are ≤ 0 for scale ≥ 1 (the only scales we allow); clamp(lo, 0) then holds.
  const spanX = viewport.w * (1 - s.scale);
  const spanY = viewport.h * (1 - s.scale);
  return {
    scale: s.scale,
    tx: clamp(s.tx, Math.min(spanX, 0), 0),
    ty: clamp(s.ty, Math.min(spanY, 0), 0),
  };
};

// --- gesture-level composites (what the component actually calls) --------------------

/**
 * One pinch step, from both fingers' previous and current positions.
 *
 * Scales by the distance ratio, pinned at the fingers' midpoint, then translates by the
 * midpoint's own movement so a two-finger drag pans at the same time. The net effect is the
 * one users expect: whatever was under the midpoint of the two fingers stays under it,
 * whether they spread, pinch, or slide. Falls back to no scale change if either pair is
 * coincident (distance 0), so a clumsy grab can't divide by zero or fling the zoom.
 */
export const pinch = (
  s: ZoomState,
  prevA: Vec,
  prevB: Vec,
  currA: Vec,
  currB: Vec,
  viewport: Size,
): ZoomState => {
  const dPrev = touchDistance(prevA, prevB);
  const dCurr = touchDistance(currA, currB);
  const scaleDelta = dPrev > 0 ? dCurr / dPrev : 1;
  const midPrev = touchMidpoint(prevA, prevB);
  const midCurr = touchMidpoint(currA, currB);
  // Pin the scale change at where the fingers WERE, then slide by how far their midpoint
  // moved — so the pinned content point ends up under where the fingers ARE.
  const scaled = zoomAround(s, midPrev, scaleDelta);
  const panned = panBy(scaled, { x: midCurr.x - midPrev.x, y: midCurr.y - midPrev.y });
  return clampTranslation(panned, viewport);
};

/** One-finger pan step (only meaningful when zoomed in), bounded to the viewport. */
export const drag = (s: ZoomState, prev: Vec, curr: Vec, viewport: Size): ZoomState =>
  clampTranslation(panBy(s, { x: curr.x - prev.x, y: curr.y - prev.y }), viewport);

/**
 * Double-tap toggle: fit → a moderate zoom anchored at the tap, or, if already zoomed,
 * straight back to fit (whereupon the clamp re-centres and scrolling resumes).
 */
export const doubleTapZoom = (s: ZoomState, focal: Vec, viewport: Size): ZoomState => {
  const target = isZoomed(s) ? MIN_ZOOM : DOUBLE_TAP_ZOOM;
  return clampTranslation(zoomTo(s, focal, target), viewport);
};
