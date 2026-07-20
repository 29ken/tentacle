import { describe, expect, it } from "vitest";
import {
  clampScale,
  clampTranslation,
  contentToView,
  doubleTapZoom,
  DOUBLE_TAP_ZOOM,
  drag,
  IDENTITY,
  isZoomed,
  MAX_ZOOM,
  MIN_ZOOM,
  pinch,
  touchDistance,
  touchMidpoint,
  viewToContent,
  zoomAround,
  zoomTo,
  type Size,
  type Vec,
  type ZoomState,
} from "./pdfZoom.ts";

const VP: Size = { w: 1000, h: 800 };
const near = (a: number, b: number, eps = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(eps);
const nearPt = (a: Vec, b: Vec, eps = 1e-9) => {
  near(a.x, b.x, eps);
  near(a.y, b.y, eps);
};

describe("two-touch geometry", () => {
  it("distance and midpoint of two points", () => {
    expect(touchDistance({ x: 0, y: 0 }, { x: 3, y: 4 })).toBe(5);
    nearPt(touchMidpoint({ x: 0, y: 0 }, { x: 10, y: 20 }), { x: 5, y: 10 });
  });

  it("degenerate identical touches: zero distance, midpoint is the point", () => {
    const p = { x: 7, y: 9 };
    expect(touchDistance(p, p)).toBe(0);
    nearPt(touchMidpoint(p, p), p);
  });
});

describe("clampScale", () => {
  it("holds the [MIN, MAX] range", () => {
    expect(clampScale(0.2)).toBe(MIN_ZOOM);
    expect(clampScale(2)).toBe(2);
    expect(clampScale(99)).toBe(MAX_ZOOM);
  });
});

describe("zoomAround — focal-point invariance", () => {
  it("the focal maps to the SAME content point before and after a zoom step", () => {
    const s: ZoomState = { scale: 1, tx: 0, ty: 0 };
    const focal: Vec = { x: 300, y: 220 };
    const cBefore = viewToContent(s, focal);
    const next = zoomAround(s, focal, 2);
    expect(next.scale).toBe(2);
    // The content that was under the focal is still under the focal.
    nearPt(viewToContent(next, focal), cBefore);
    // Equivalently: that content point still renders exactly at the focal on screen.
    nearPt(contentToView(next, cBefore), focal);
  });

  it("stays pinned even when the scale saturates at MAX", () => {
    const s: ZoomState = { scale: 3, tx: -120, ty: -60 };
    const focal: Vec = { x: 450, y: 400 };
    const cBefore = viewToContent(s, focal);
    const next = zoomAround(s, focal, 10); // 3 × 10 → clamps to MAX_ZOOM
    expect(next.scale).toBe(MAX_ZOOM);
    nearPt(viewToContent(next, focal), cBefore);
  });

  it("stays pinned when the scale saturates at MIN", () => {
    const s: ZoomState = { scale: 2, tx: -50, ty: -30 };
    const focal: Vec = { x: 200, y: 150 };
    const cBefore = viewToContent(s, focal);
    const next = zoomAround(s, focal, 0.1); // 2 × 0.1 → clamps to MIN_ZOOM
    expect(next.scale).toBe(MIN_ZOOM);
    nearPt(viewToContent(next, focal), cBefore);
  });

  it("a scaleDelta of 1 is a no-op on the transform", () => {
    const s: ZoomState = { scale: 1.5, tx: -40, ty: -20 };
    const next = zoomAround(s, { x: 100, y: 100 }, 1);
    expect(next.scale).toBe(1.5);
    near(next.tx, -40);
    near(next.ty, -20);
  });
});

describe("zoomTo", () => {
  it("reaches an absolute scale while pinning the focal", () => {
    const s: ZoomState = { scale: 1, tx: 0, ty: 0 };
    const focal: Vec = { x: 500, y: 400 };
    const next = zoomTo(s, focal, 2.5);
    expect(next.scale).toBe(2.5);
    nearPt(contentToView(next, viewToContent(s, focal)), focal);
  });
});

describe("clampTranslation — page can't be dragged off-screen", () => {
  it("at fit (scale 1) forces the offset back to 0, re-centring the page", () => {
    const clamped = clampTranslation({ scale: 1, tx: 123, ty: -77 }, VP);
    expect(clamped).toEqual({ scale: 1, tx: 0, ty: 0 });
  });

  it("at 2× the offset is bounded to [viewport·(1−scale), 0]", () => {
    // scale 2, w 1000 → tx must sit in [-1000, 0]; h 800 → ty in [-800, 0].
    expect(clampTranslation({ scale: 2, tx: 50, ty: 20 }, VP)).toEqual({ scale: 2, tx: 0, ty: 0 });
    expect(clampTranslation({ scale: 2, tx: -5000, ty: -5000 }, VP)).toEqual({
      scale: 2,
      tx: -1000,
      ty: -800,
    });
    expect(clampTranslation({ scale: 2, tx: -400, ty: -300 }, VP)).toEqual({
      scale: 2,
      tx: -400,
      ty: -300,
    });
  });

  it("tighter bounds at higher scale", () => {
    // scale 4 → tx in [-3000, 0].
    expect(clampTranslation({ scale: 4, tx: -9999, ty: 0 }, VP).tx).toBe(-3000);
  });
});

describe("pinch", () => {
  it("pure spread about a fixed midpoint scales and keeps that midpoint's content pinned", () => {
    const s: ZoomState = { scale: 1, tx: 0, ty: 0 };
    const mid: Vec = { x: 400, y: 300 };
    // Two fingers 100px apart horizontally, spreading to 200px about the same midpoint.
    const prevA = { x: 350, y: 300 };
    const prevB = { x: 450, y: 300 };
    const currA = { x: 300, y: 300 };
    const currB = { x: 500, y: 300 };
    const cBefore = viewToContent(s, mid);
    const next = pinch(s, prevA, prevB, currA, currB, VP);
    near(next.scale, 2);
    nearPt(viewToContent(next, mid), cBefore);
  });

  it("two-finger slide with no distance change pans by the midpoint delta", () => {
    const s: ZoomState = { scale: 2, tx: -200, ty: -150 };
    // Same separation, whole pair shifted by (-30, -20).
    const prevA = { x: 350, y: 300 };
    const prevB = { x: 450, y: 300 };
    const currA = { x: 320, y: 280 };
    const currB = { x: 420, y: 280 };
    const next = pinch(s, prevA, prevB, currA, currB, VP);
    near(next.scale, 2); // distance unchanged
    near(next.tx, -230);
    near(next.ty, -170);
  });

  it("coincident fingers don't change the scale (no divide-by-zero)", () => {
    const s: ZoomState = { scale: 1.5, tx: -50, ty: -40 };
    const p = { x: 400, y: 300 };
    const next = pinch(s, p, p, p, p, VP);
    near(next.scale, 1.5);
  });
});

describe("drag", () => {
  it("moves by the pointer delta, bounded", () => {
    const s: ZoomState = { scale: 2, tx: -100, ty: -100 };
    const next = drag(s, { x: 500, y: 400 }, { x: 480, y: 370 }, VP);
    near(next.tx, -120);
    near(next.ty, -130);
  });

  it("cannot pan past the bound", () => {
    const s: ZoomState = { scale: 2, tx: -20, ty: 0 };
    // A big positive drag would push tx above 0; it clamps at 0.
    const next = drag(s, { x: 0, y: 0 }, { x: 500, y: 0 }, VP);
    expect(next.tx).toBe(0);
  });
});

describe("doubleTapZoom", () => {
  it("from fit, zooms to DOUBLE_TAP_ZOOM anchored at the tap", () => {
    const s: ZoomState = { ...IDENTITY };
    const focal: Vec = { x: 250, y: 600 };
    const next = doubleTapZoom(s, focal, VP);
    expect(next.scale).toBe(DOUBLE_TAP_ZOOM);
    // The tapped content point is still under the tap after zooming (within the pan bounds).
    nearPt(contentToView(next, viewToContent(s, focal)), focal);
  });

  it("from zoomed, returns to fit and re-centres", () => {
    const s: ZoomState = { scale: 3, tx: -800, ty: -600 };
    const next = doubleTapZoom(s, { x: 400, y: 300 }, VP);
    expect(next).toEqual({ scale: MIN_ZOOM, tx: 0, ty: 0 });
  });
});

describe("isZoomed", () => {
  it("is false at (and imperceptibly above) fit, true once clearly zoomed", () => {
    expect(isZoomed(IDENTITY)).toBe(false);
    expect(isZoomed({ scale: 1.00001, tx: 0, ty: 0 })).toBe(false);
    expect(isZoomed({ scale: 1.5, tx: 0, ty: 0 })).toBe(true);
  });
});
