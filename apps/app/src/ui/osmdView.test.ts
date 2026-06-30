import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultZoom, nextFitZoom, renderProgressively } from "./osmdView.ts";

describe("defaultZoom", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("falls back to the desktop zoom when there is no window (SSR/tests)", () => {
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the desktop zoom on wide viewports", () => {
    vi.stubGlobal("window", { innerWidth: 1024 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.5);
  });

  it("uses the smaller phone zoom on narrow viewports", () => {
    vi.stubGlobal("window", { innerWidth: 390 });
    expect(defaultZoom(0.5, 0.35)).toBe(0.35);
    expect(defaultZoom(0.6, 0.45)).toBe(0.45);
  });
});

/** Minimal stand-in for OSMD: records the render() calls and the
 * drawUpToMeasureNumber each setOptions() asked for. */
function fakeOsmd(measures: number) {
  const setOptions: number[] = [];
  let render = 0;
  return {
    Sheet: { SourceMeasures: new Array(measures) },
    render: () => {
      render++;
    },
    setOptions: (o: { drawUpToMeasureNumber?: number }) => {
      if (o.drawUpToMeasureNumber !== undefined) setOptions.push(o.drawUpToMeasureNumber);
    },
    get renderCount() {
      return render;
    },
    windows: setOptions,
  };
}

/** A stand-in scroll container whose SVG grows `pxPerRender` taller per render(),
 * so the fill pass can decide "the viewport is covered" the way it does on-device.
 * Height is read live from the fake OSMD's render count the two share. */
function fakeViewport(renderCount: () => number, clientHeight: number, pxPerRender: number) {
  return {
    clientHeight,
    querySelector: (sel: string) =>
      sel === "svg"
        ? { getBoundingClientRect: () => ({ height: renderCount() * pxPerRender }) }
        : null,
  } as unknown as HTMLElement;
}

describe("nextFitZoom", () => {
  const MIN = 0.25;
  const MAX = 2.0;

  it("enlarges when the sheet leaves slack below the fold", () => {
    // 100px drawn in a 500px section → lots of empty space → zoom up.
    const next = nextFitZoom(0.35, 100, 500, MIN, MAX);
    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThan(0.35);
  });

  it("stops once the sheet fills (to ~96% of) the section", () => {
    // Drawn height already at the section height → no more enlarging.
    expect(nextFitZoom(0.5, 500, 500, MIN, MAX)).toBeNull();
    // 96% of the section counts as filled (FIT_TARGET).
    expect(nextFitZoom(0.5, 485, 500, MIN, MAX)).toBeNull();
  });

  it("never enlarges a long score that already overflows the section", () => {
    // A long piece drawn taller than the section keeps its zoom and scrolls.
    expect(nextFitZoom(0.35, 900, 500, MIN, MAX)).toBeNull();
  });

  it("damps each step by sqrt(ratio) so it doesn't overshoot a near-empty section", () => {
    // ratio = 4 → linear would 4x; sqrt damps to 2x: 0.3 → 0.6, not 1.2.
    expect(nextFitZoom(0.3, 100, 400, MIN, MAX)).toBeCloseTo(0.6, 5);
  });

  it("caps a single step's growth on a nearly empty section", () => {
    // ratio = 100 → sqrt = 10, but FIT_MAX_GROWTH caps the jump at 2.5x.
    expect(nextFitZoom(0.4, 10, 1000, MIN, MAX)).toBeCloseTo(1.0, 5);
  });

  it("never exceeds the max zoom, and stops when already at it", () => {
    expect(nextFitZoom(1.9, 100, 1000, MIN, MAX)).toBe(MAX); // clamps up to the cap
    expect(nextFitZoom(MAX, 100, 1000, MIN, MAX)).toBeNull(); // already at the cap → done
  });

  it("climbs past the manual 2.0 cap when the auto-fit ceiling is higher", () => {
    // The live-stage fit raises the ceiling (FIT_MAX_ZOOM) so a tiny 2-bar score
    // can grow big enough to spread — at the manual cap it would stop at 2.0.
    expect(nextFitZoom(2.0, 100, 1000, MIN, 2.0)).toBeNull(); // manual cap → stuck small
    const next = nextFitZoom(2.0, 100, 1000, MIN, 4.0);
    expect(next).not.toBeNull();
    expect(next!).toBeGreaterThan(2.0); // auto-fit can keep enlarging
  });

  it("treats the section as filled at the ~96% threshold, but still grows just below it", () => {
    expect(nextFitZoom(0.5, 480, 500, MIN, MAX)).toBeNull(); // 96% drawn → filled, stop
    expect(nextFitZoom(0.5, 470, 500, MIN, MAX)).not.toBeNull(); // 94% drawn → keep filling
  });

  it("returns null on a section/sheet that can't be measured", () => {
    expect(nextFitZoom(0.5, 0, 500, MIN, MAX)).toBeNull();
    expect(nextFitZoom(0.5, 500, 0, MIN, MAX)).toBeNull();
  });
});

describe("renderProgressively", () => {
  it("renders a small score in a single pass with no measure windowing", async () => {
    const osmd = fakeOsmd(12); // below the chunking threshold
    await renderProgressively(osmd as never).complete;
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows).toEqual([]); // never clipped to a window
  });

  it("draws the whole score by the time `complete` resolves", async () => {
    const osmd = fakeOsmd(100); // no viewportEl → can't measure fill, runs to the cap
    const chunks: number[] = [];
    await renderProgressively(osmd as never, { onChunk: () => chunks.push(osmd.renderCount) })
      .complete;
    // Phase 1 doubles (8,16,32,64) until it passes the measure count, then phase 2
    // draws the whole score in one pass — five renders, an onChunk after each.
    expect(osmd.renderCount).toBe(5);
    expect(chunks.length).toBe(5);
    expect(osmd.windows.slice(0, 4)).toEqual([8, 16, 32, 64]);
    // The last thing it sets is "draw everything" so a later zoom/resize render
    // isn't clipped to a partial window.
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("content first: drops the spinner once the viewport is filled, before the full draw", async () => {
    const osmd = fakeOsmd(200);
    // clientHeight 100 → fill target 250px; +200px of SVG per render means the
    // second window (height 400) already covers it, so the fill pass stops at two.
    const viewportEl = fakeViewport(() => osmd.renderCount, 100, 200);
    const prog = renderProgressively(osmd as never, { viewportEl });
    await prog.done;
    expect(osmd.renderCount).toBe(2); // only the viewport was drawn when the spinner lifts
    await prog.complete;
    expect(osmd.renderCount).toBe(3); // then one background pass finished the score
    expect(osmd.windows.slice(0, 2)).toEqual([8, 16]);
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });

  it("stops rendering further windows once cancelled and restores draw-all", async () => {
    const osmd = fakeOsmd(100);
    const handle = renderProgressively(osmd as never, { onChunk: () => handle.cancel() });
    await handle.complete;
    // Only the first window drew; cancel during its onChunk halted the rest.
    expect(osmd.renderCount).toBe(1);
    expect(osmd.windows[0]).toBe(8);
    expect(osmd.windows.at(-1)).toBe(Number.MAX_SAFE_INTEGER);
  });
});
